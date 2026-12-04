import { UNIT_BY_TIER, UNIT_DEFINITIONS, type Faction, type GameState } from "./model";
import { cityCapacity, cityOccupancy, progressToNextRank, xpToPromote } from "./rules";
import { savedGameSchema } from "./save";
import { stateHash } from "./testing/hash";

const FACTIONS: Faction[] = ["lorgoshki", "robots"];

export type InvariantOptions = {
  /** Also check the save → load round trip (slower). Only meaningful on the player's turn of a running game. */
  roundTrip?: boolean;
};

/** Returns a list of violated state invariants (empty when the state is consistent). */
export function checkInvariants(state: GameState, options: InvariantOptions = {}): string[] {
  const issues: string[] = [];
  const fail = (message: string) => issues.push(`turn ${state.turn}: ${message}`);
  const tileAt = (x: number, y: number) => state.tiles[y * state.size + x];

  if (state.tiles.length !== state.size * state.size) fail("tile count does not match map size");
  if (state.playerFaction === state.botFaction) fail("player and bot share a faction");

  for (const faction of FACTIONS) {
    const tokens = state.tokens[faction];
    if (!Number.isInteger(tokens) || tokens < 0) fail(`${faction} tokens are ${tokens}`);
  }

  const unitIds = new Set<string>();
  const positions = new Set<string>();
  for (const unit of state.units) {
    const definition = UNIT_DEFINITIONS[unit.kind];
    if (unitIds.has(unit.id)) fail(`duplicate unit id ${unit.id}`);
    unitIds.add(unit.id);
    if (!UNIT_BY_TIER[unit.faction].includes(unit.kind)) fail(`${unit.id} has a kind of the other faction`);
    if (!Number.isInteger(unit.hp) || unit.hp < 1 || unit.hp > definition.maxHp) fail(`${unit.id} hp ${unit.hp} outside [1, ${definition.maxHp}]`);
    const needed = xpToPromote(unit);
    if (!Number.isInteger(unit.xp) || unit.xp < 0) fail(`${unit.id} xp ${unit.xp} is not a non-negative integer`);
    else if (needed === null && unit.xp !== 0) fail(`${unit.id} is on its top grade but has ${unit.xp} xp`);
    const key = `${unit.x},${unit.y}`;
    if (positions.has(key)) fail(`two units on tile ${key}`);
    positions.add(key);
    const tile = tileAt(unit.x, unit.y);
    if (!tile) fail(`${unit.id} is off the map at ${key}`);
    else if (tile.terrain === "water" && !tile.bridge) fail(`${unit.id} stands on water at ${key}`);
    if (unit.homeBaseId !== null && !state.bases.some((base) => base.id === unit.homeBaseId && base.owner === unit.faction)) {
      fail(`${unit.id} is bound to ${unit.homeBaseId}, which its faction does not own`);
    }
  }

  const baseIds = new Set<string>();
  for (const base of state.bases) {
    if (baseIds.has(base.id)) fail(`duplicate base id ${base.id}`);
    baseIds.add(base.id);
    if (!Number.isInteger(base.rank) || base.rank < 1 || base.rank > 4) fail(`${base.id} rank ${base.rank}`);
    if (base.progress < 0 || (base.rank < 4 && base.progress >= progressToNextRank(base.rank))) fail(`${base.id} progress ${base.progress} at rank ${base.rank}`);
    if (base.owner && cityOccupancy(state, base) > cityCapacity(base)) fail(`${base.id} has ${cityOccupancy(state, base)} units bound, capacity ${cityCapacity(base)}`);
    if (base.capture) {
      const capturer = state.units.find((unit) => unit.id === base.capture?.unitId);
      if (!capturer || capturer.faction !== base.capture.faction || capturer.x !== base.x || capturer.y !== base.y) fail(`${base.id} capture refers to an absent unit`);
      if (base.capture.faction === base.owner) fail(`${base.id} is being captured by its owner`);
    }
  }

  for (const [label, visits] of [["coffee", state.coffeeBreaks], ["coins", state.coinVisits]] as const) {
    for (const visit of visits) {
      const unit = state.units.find((candidate) => candidate.id === visit.unitId);
      if (!unit || unit.x !== visit.x || unit.y !== visit.y) fail(`${label} visit at ${visit.x},${visit.y} refers to an absent unit`);
    }
  }

  for (const tile of state.tiles) {
    if (tile.bridge && tile.terrain !== "water") fail(`bridge on land at ${tile.x},${tile.y}`);
    if (tile.territoryBaseId) {
      const base = state.bases.find((entry) => entry.id === tile.territoryBaseId);
      if (!base || base.owner === null || Math.max(Math.abs(base.x - tile.x), Math.abs(base.y - tile.y)) > Math.floor(base.resourceRange / 2)) {
        fail(`tile ${tile.x},${tile.y} territory ${tile.territoryBaseId} is invalid`);
      }
    }
  }

  if (state.status === "running") {
    for (const faction of FACTIONS) {
      if (!state.bases.some((base) => base.owner === faction)) fail(`${faction} has no company but the game is running`);
    }
  }

  if (options.roundTrip && state.status === "running" && state.activeFaction === state.playerFaction) {
    const parsed = savedGameSchema.safeParse(JSON.parse(JSON.stringify(state)));
    if (!parsed.success) fail(`save schema rejects the state: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`);
    else if (stateHash(parsed.data) !== stateHash(state)) fail("save → load round trip changes the state");
  }
  return issues;
}

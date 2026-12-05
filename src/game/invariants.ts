import { AI_STRATEGIES, CITY_EFFECT_TURNS, UNIT_BY_TIER, UNIT_DEFINITIONS, type Faction, type GameState } from "./model";
import { buildCables, cityCapacity, isDeliveryUnlocked, cityOccupancy, gridDistance, progressToNextRank, xpToPromote } from "./rules";
import { savedGameSchema } from "./save";
import { stateHash } from "./testing/hash";

const FACTIONS: Faction[] = ["lorgoshki", "robots"];

export type InvariantOptions = {
  /** Also check the save → load round trip (slower). Only meaningful on the player's turn of a running game. */
  roundTrip?: boolean;
  /** Rebuild the cable network and compare (slower; default true). The simulator runs it once per END_TURN. */
  cableSync?: boolean;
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
    if (unit.revealed && unit.kind !== "virus") fail(`${unit.id} is marked revealed but is not a virus`);
    if (unit.item && unit.faction !== "lorgoshki") fail(`${unit.id} holds a courier item but is not a Lorgoshki unit`);
    if (unit.stun && unit.faction !== "lorgoshki") fail(`${unit.id} is stunned but only the Robots' chatbot stuns`);
    if (unit.stun === "stunned" && (!unit.moved || !unit.attacked)) fail(`${unit.id} is stunned but can still act`);
    if (unit.kind === "virus" && state.bases.some((base) => base.x === unit.x && base.y === unit.y && base.owner !== unit.faction)) {
      fail(`virus ${unit.id} stands on a company it does not own at ${key}`);
    }
    if (unit.homeBaseId !== null && !state.bases.some((base) => base.id === unit.homeBaseId && base.owner === unit.faction)) {
      fail(`${unit.id} is bound to ${unit.homeBaseId}, which its faction does not own`);
    }
  }

  const baseIds = new Set<string>();
  for (const side of ["lorgoshki", "robots"] as const) {
    const memory = state.ai?.[side];
    if (memory && !(AI_STRATEGIES[side] as readonly string[]).includes(memory.strategy)) fail(`AI ${side} has a foreign strategy ${memory.strategy}`);
  }
  for (const base of state.bases) {
    if (baseIds.has(base.id)) fail(`duplicate base id ${base.id}`);
    baseIds.add(base.id);
    if (!Number.isInteger(base.rank) || base.rank < 1 || base.rank > 4) fail(`${base.id} rank ${base.rank}`);
    if (base.progress < 0 || (base.rank < 4 && base.progress >= progressToNextRank(base.rank))) fail(`${base.id} progress ${base.progress} at rank ${base.rank}`);
    // A capacity cut may leave a company over its reduced capacity (units stay, hiring stops), never over level + 1.
    if (base.owner && cityOccupancy(state, base) > base.rank + 1) fail(`${base.id} has ${cityOccupancy(state, base)} units bound, level capacity ${base.rank + 1}`);
    if (cityCapacity(base) !== Math.max(0, base.rank + 1 - (base.capacityCut ? 1 : 0))) fail(`${base.id} capacity ${cityCapacity(base)} ignores its capacity cut`);
    for (const [key, effect] of [["usb", base.usb], ["capacityCut", base.capacityCut]] as const) {
      if (!effect) continue;
      if (!base.owner) fail(`${key} on neutral company ${base.id}`);
      else if (effect.faction === base.owner) fail(`${key} on ${base.id} thrown by its own side`);
      if (!Number.isInteger(effect.turnsLeft) || effect.turnsLeft < 1 || effect.turnsLeft > CITY_EFFECT_TURNS) fail(`${key} on ${base.id} has ${effect.turnsLeft} turns left`);
    }
    if (base.capture) {
      const capturer = state.units.find((unit) => unit.id === base.capture?.unitId);
      if (!capturer || capturer.faction !== base.capture.faction || capturer.x !== base.x || capturer.y !== base.y) fail(`${base.id} capture refers to an absent unit`);
      if (base.capture.faction === base.owner) fail(`${base.id} is being captured by its owner`);
      const attempts = base.capture.attempts;
      if (attempts !== undefined && (!Number.isInteger(attempts) || attempts < 0)) fail(`${base.id} capture attempts ${attempts}`);
    }
  }

  for (const [label, visits] of [["coffee", state.coffeeBreaks], ["coins", state.coinVisits]] as const) {
    for (const visit of visits) {
      const unit = state.units.find((candidate) => candidate.id === visit.unitId);
      if (!unit || unit.x !== visit.x || unit.y !== visit.y) fail(`${label} visit at ${visit.x},${visit.y} refers to an absent unit`);
    }
  }

  // Courier deliveries: one per live Lorgoshki unit, for an unlocked item, arriving within a turn.
  const recipients = new Set<string>();
  for (const entry of state.deliveries) {
    const unit = state.units.find((candidate) => candidate.id === entry.unitId);
    if (!unit || unit.faction !== "lorgoshki") fail(`delivery ${entry.id} goes to an absent or non-Lorgoshki unit ${entry.unitId}`);
    if (recipients.has(entry.unitId)) fail(`two deliveries on the way to ${entry.unitId}`);
    recipients.add(entry.unitId);
    if (!isDeliveryUnlocked(state, entry.item)) fail(`delivery ${entry.id} of a locked item ${entry.item}`);
    if (entry.id >= state.nextDeliveryId) fail(`delivery id ${entry.id} not below nextDeliveryId ${state.nextDeliveryId}`);
    if (entry.arriveTurn > state.turn + 1) fail(`delivery ${entry.id} arrives on turn ${entry.arriveTurn}, too late`);
  }

  // Cables: a spanning forest per side over land paths, always in sync with the map and city owners.
  for (const faction of FACTIONS) {
    const owned = state.bases.filter((base) => base.owner === faction).length;
    const count = state.cables.filter((cable) => cable.faction === faction).length;
    if (count > Math.max(0, owned - 1)) fail(`${faction} has ${count} cables for ${owned} companies`);
  }
  for (const cable of state.cables) {
    const ends = cable.baseIds.map((id) => state.bases.find((base) => base.id === id));
    if (ends.some((base) => !base || base.owner !== cable.faction)) { fail(`cable ${cable.id} links a company its side does not own`); continue; }
    if (cable.infected?.faction === cable.faction) fail(`cable ${cable.id} is infected by its own side`);
    const route = [ends[0]!, ...cable.cells, ends[1]!];
    for (let i = 1; i < route.length; i++) {
      if (gridDistance(route[i - 1], route[i]) !== 1) { fail(`cable ${cable.id} is not continuous`); break; }
    }
    if (cable.cells.some((cell) => { const tile = tileAt(cell.x, cell.y); return !tile || (tile.terrain === "water" && !tile.bridge); })) {
      fail(`cable ${cable.id} crosses water`);
    }
    if (cable.cells.some((cell) => tileAt(cell.x, cell.y)?.terrain === "mountain")) fail(`cable ${cable.id} crosses a mountain`);
  }
  if (options.cableSync !== false) {
    // buildCables only replaces `cables` (read-only on everything else), so a shallow copy is enough.
    const rebuilt: GameState = { ...state };
    buildCables(rebuilt);
    const shape = (cables: GameState["cables"]) => JSON.stringify(cables.map(({ infected: _infected, ...rest }) => rest));
    if (shape(rebuilt.cables) !== shape(state.cables)) fail("cables are out of sync with the map and company owners");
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

import { z } from "zod";
import { AI_STRATEGIES, UNIT_BY_TIER, UNIT_DEFINITIONS, type GameState } from "./model";
import { revealForBot } from "./rules";
import { claimCityTerritory } from "./territory";

/** v4: courier deliveries and rovers (stage 4). Older saves are dropped, not migrated. */
export const SAVE_KEY = "lorgoshock-save-v4";
export const LEGACY_SAVE_KEYS = ["lorgoshock-save-v1", "lorgoshock-save-v2", "lorgoshock-save-v3"] as const;
const faction = z.enum(["lorgoshki", "robots"]);
const name = z.object({ en: z.string().min(1), ru: z.string().min(1) });
const position = { x: z.number().int().nonnegative(), y: z.number().int().nonnegative() };
const unit = z.object({
  id: z.string().min(1), name, gender: z.enum(["male", "female"]), ...position, faction,
  kind: z.enum(["junior", "middle", "senior", "workerBot", "workerBotV2", "workerBotV3", "virus", "rover", "chatbot", "framework"]),
  homeBaseId: z.string().nullable(), hp: z.number().positive(), xp: z.number().int().nonnegative(), moved: z.boolean(), attacked: z.boolean(),
  coffeeBoostTurn: z.number().int().positive().optional(),
  coffeeMovementBoost: z.boolean().optional(),
  revealed: z.literal(true).optional(),
  item: z.enum(["icedCoffee", "usb", "capacityCut"]).optional(),
  stun: z.enum(["stunned", "recovering"]).optional(),
});
const cityEffect = z.object({ faction, turnsLeft: z.number().int().min(1).max(3) });
const delivery = z.object({
  id: z.number().int().positive(), unitId: z.string().min(1), item: z.enum(["icedCoffee", "usb", "capacityCut", "medkit"]),
  cost: z.number().int().nonnegative(), arriveTurn: z.number().int().positive(),
});
const visit = z.object({ ...position, unitId: z.string(), readyTurn: z.number().int().positive() });
const cable = z.object({
  id: z.string().min(1), faction, baseIds: z.tuple([z.string().min(1), z.string().min(1)]),
  cells: z.array(z.object(position)),
  infected: z.object({ faction, turn: z.number().int().positive() }).optional(),
});
const base = z.object({
  id: z.string().min(1), name, ...position, owner: faction.nullable(), rank: z.number().int().min(1).max(4),
  progress: z.number().int().nonnegative(), resourceRange: z.union([z.literal(3), z.literal(5)]),
  capture: z.object({ unitId: z.string(), faction, readyTurn: z.number().int().positive(), attempts: z.number().int().min(0).optional() }).optional(),
  captureResult: z.object({ faction, turn: z.number().int().positive() }).optional(),
  usb: cityEffect.optional(),
  capacityCut: cityEffect.optional(),
});
const tile = z.object({
  ...position, terrain: z.enum(["plain", "forest", "mountain", "water"]), geese: z.boolean(),
  poi: z.enum(["coffee", "treasury"]).nullable(), poiClaimed: z.boolean(), explored: z.boolean(), visible: z.boolean(),
  harvestedBy: faction.optional(),
  territoryBaseId: z.string().min(1).optional(),
  bridge: z.object({ axis: z.enum(["x", "y"]), faction }).optional(),
});
const tech = z.tuple([z.number().int().min(0).max(3), z.number().int().min(0).max(3), z.number().int().min(0).max(3)]);
const tokenPair = z.object({ lorgoshki: z.number().nonnegative(), robots: z.number().nonnegative() });

/** AI memory of one faction: its strategy must be one of that faction's. */
const aiMemory = (side: keyof typeof AI_STRATEGIES) => z.object({
  strategy: z.enum(AI_STRATEGIES[side]),
  since: z.number().int().min(0),
  threatTurns: z.number().int().min(0),
  calmTurns: z.number().int().min(0),
  switches: z.number().int().min(0),
});

export const savedGameSchema: z.ZodType<GameState> = z.object({
  seed: z.string(), size: z.union([z.literal(8), z.literal(16), z.literal(24), z.literal(32)]),
  playerFaction: faction, botFaction: faction, turn: z.number().int().positive(), activeFaction: faction,
  territoryVersion: z.literal(1).optional(),
  tokens: tokenPair, tiles: z.array(tile), bases: z.array(base).min(1), units: z.array(unit),
  tech: z.object({ lorgoshki: tech, robots: tech }),
  logs: z.array(z.object({ id: z.number().int().positive(), en: z.string(), ru: z.string() })),
  nextEventId: z.number().int().positive(),
  coffeeBreaks: z.array(z.object({ ...position, unitId: z.string(), readyTurn: z.number().int().positive() })),
  coinVisits: z.array(visit),
  cables: z.array(cable),
  deliveries: z.array(delivery),
  nextDeliveryId: z.number().int().positive(),
  pendingProgress: z.array(z.object({ id: z.number().int().positive(), ...position, baseId: z.string(), faction, cost: z.number().int().nonnegative(), progress: z.number().int().positive() })).optional(),
  botExplored: z.string().regex(/^[01]*$/).optional(),
  ai: z.object({ lorgoshki: aiMemory("lorgoshki").optional(), robots: aiMemory("robots").optional() }).optional(),
  tutorial: z.object({ faction, step: z.number().int().nonnegative() }).optional(),
  debugScenario: z.string().optional(),
  status: z.literal("running"),
}).superRefine((state, ctx) => {
  const valid = state.tiles.length === state.size * state.size
    && state.tiles.every((tile, index) => tile.x === index % state.size && tile.y === Math.floor(index / state.size))
    && state.playerFaction !== state.botFaction && state.activeFaction === state.playerFaction
    && state.bases.every((base) => base.x < state.size && base.y < state.size)
    && state.units.every((unit) => unit.x < state.size && unit.y < state.size
      && UNIT_BY_TIER[unit.faction].includes(unit.kind) && unit.hp <= UNIT_DEFINITIONS[unit.kind].maxHp
      && (unit.homeBaseId === null || state.bases.some((base) => base.id === unit.homeBaseId && base.owner === unit.faction)))
    && state.coffeeBreaks.every((coffee) => coffee.x < state.size && coffee.y < state.size)
    && state.coinVisits.every((visit) => visit.x < state.size && visit.y < state.size)
    && state.cables.every((cable) => cable.baseIds.every((id) => state.bases.some((base) => base.id === id && base.owner === cable.faction))
      && cable.cells.every((cell) => cell.x < state.size && cell.y < state.size))
    && (state.pendingProgress ?? []).every((entry) => entry.x < state.size && entry.y < state.size
      && entry.id < state.nextEventId && state.bases.some((base) => base.id === entry.baseId))
    && new Set((state.pendingProgress ?? []).map((entry) => entry.id)).size === (state.pendingProgress ?? []).length
    && state.tiles.every((tile) => !tile.bridge || tile.terrain === "water")
    && (state.territoryVersion !== 1 || state.tiles.every((tile) => !tile.territoryBaseId
      || state.bases.some((base) => base.id === tile.territoryBaseId && base.owner !== null
        && Math.max(Math.abs(base.x - tile.x), Math.abs(base.y - tile.y)) <= Math.floor(base.resourceRange / 2))))
    && state.bases.every((base) => !base.capture || state.units.some((unit) => unit.id === base.capture?.unitId
      && unit.faction === base.capture.faction && unit.x === base.x && unit.y === base.y))
    && new Set(state.units.map((unit) => unit.id)).size === state.units.length
    && new Set(state.bases.map((base) => base.id)).size === state.bases.length
    && state.logs.every((event) => event.id < state.nextEventId)
    && state.deliveries.every((entry) => entry.id < state.nextDeliveryId
      && state.units.some((unit) => unit.id === entry.unitId && unit.faction === "lorgoshki"))
    && state.units.every((unit) => !unit.item || unit.faction === "lorgoshki")
    // Only the Robots' chatbot stuns, so only Lorgoshki units can be stunned.
    && state.units.every((unit) => !unit.stun || unit.faction === "lorgoshki")
    && state.bases.every((base) => [base.usb, base.capacityCut].every((effect) => !effect || (base.owner !== null && effect.faction !== base.owner)))
    && (state.botExplored === undefined || state.botExplored.length === state.size * state.size);
  if (!valid) ctx.addIssue({ code: "custom", message: "Invalid saved game state" });
}).transform((state): GameState => {
  if (state.territoryVersion === undefined) {
    for (const tile of state.tiles) delete tile.territoryBaseId;
    for (const base of state.bases) if (base.owner !== null) claimCityTerritory(state, base);
  }
  // Saves from before per-faction fog: the bot starts from what it currently sees.
  if (state.botExplored === undefined) revealForBot(state);
  return { ...state, territoryVersion: 1 };
});

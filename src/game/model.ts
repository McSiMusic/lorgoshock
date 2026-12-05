export type Faction = "lorgoshki" | "robots";
export type Terrain = "plain" | "forest" | "mountain" | "water";
export type UnitKind = "junior" | "middle" | "senior" | "workerBot" | "workerBotV2" | "workerBotV3" | "virus";
export const MAP_SIZES = [8, 16, 24] as const;
export const DEFAULT_MAP_SIZE = 8;
export type Base = {
  id: string;
  name: LocalizedName;
  x: number;
  y: number;
  owner: Faction | null;
  rank: number;
  progress: number;
  resourceRange: 3 | 5;
  capture?: { unitId: string; faction: Faction; readyTurn: number };
  captureResult?: { faction: Faction; turn: number };
};

export type Unit = Identity & {
  id: string;
  x: number;
  y: number;
  faction: Faction;
  kind: UnitKind;
  homeBaseId: string | null;
  hp: number;
  /** Experience toward the next grade (0 on the last grade). */
  xp: number;
  moved: boolean;
  attacked: boolean;
  coffeeBoostTurn?: number;
  coffeeMovementBoost?: boolean;
  /** A virus spotted by the enemy stays visible until it leaves its tile. */
  revealed?: true;
};

/**
 * A cable between two cities of one side (a minimum spanning tree over land paths).
 * `cells` is the land path between the two cities, without the city tiles themselves.
 */
export type Cable = {
  id: string;
  faction: Faction;
  baseIds: [string, string];
  cells: Array<{ x: number; y: number }>;
  infected?: { faction: Faction; turn: number };
};

export type CombatEvent = {
  id: number;
  attacker: Unit;
  defender: Unit;
  counterattack: boolean;
  lethal: boolean;
  advance: boolean;
};

export type Tile = {
  x: number;
  y: number;
  terrain: Terrain;
  geese: boolean;
  poi: "coffee" | "treasury" | null;
  poiClaimed: boolean;
  explored: boolean;
  visible: boolean;
  territoryBaseId?: string;
  harvestedBy?: Faction;
  bridge?: { axis: "x" | "y"; faction: Faction };
};

export type ResourceEvent = { id: number; x: number; y: number; baseId: string; cost: number; progress: number };
export type PendingProgress = ResourceEvent & { faction: Faction };
export type IncomeEvent = { id: number; x: number; y: number; amount: number };
export type MovementEvent = { id: number; unitId: string; from: { x: number; y: number }; to: { x: number; y: number }; path: Array<{ x: number; y: number }> };
export type BotAction = {
  position: { x: number; y: number };
  before: GameState;
  after: GameState;
  combatEvents: CombatEvent[];
  resourceEvents: ResourceEvent[];
  movementEvents: MovementEvent[];
  events: GameEvent[];
};
export type PoiVisit = { x: number; y: number; unitId: string; readyTurn: number };

export type GameState = {
  seed: string;
  size: number;
  playerFaction: Faction;
  botFaction: Faction;
  turn: number;
  activeFaction: Faction;
  territoryVersion: 1;
  tokens: Record<Faction, number>;
  tiles: Tile[];
  bases: Base[];
  units: Unit[];
  tech: Record<Faction, [number, number, number]>;
  logs: GameEvent[];
  nextEventId: number;
  coffeeBreaks: PoiVisit[];
  coinVisits: PoiVisit[];
  cables: Cable[];
  pendingProgress?: PendingProgress[];
  /** The bot's own exploration map, one "0"/"1" per tile (row-major). The player's map is `tile.explored`. */
  botExplored?: string;
  status: "running" | "won" | "lost";
};

export type GameEvent = { id: number; en: string; ru: string };

export type UnitDefinition = {
  name: string;
  emoji: string;
  cost: number;
  maxHp: number;
  attack: number;
  defense: number;
  move: number;
  range: number;
  /** Technology that unlocks hiring this unit (branch index 0–2, level 1–3); null = always available. */
  unlockTech: { branch: number; level: number } | null;
};

export const UNIT_DEFINITIONS: Record<UnitKind, UnitDefinition> = {
  junior: { name: "Джуниор", emoji: "🧑‍💻", cost: 2, maxHp: 5, attack: 2, defense: 1, move: 1, range: 1, unlockTech: null },
  middle: { name: "Мидл", emoji: "🧑‍🔧", cost: 5, maxHp: 10, attack: 3.5, defense: 2, move: 1, range: 1, unlockTech: { branch: 0, level: 2 } },
  senior: { name: "Сеньор", emoji: "🧔‍♂️", cost: 8, maxHp: 15, attack: 4.5, defense: 3, move: 1, range: 1, unlockTech: { branch: 0, level: 3 } },
  workerBot: { name: "Рабочий робот v1", emoji: "🤖", cost: 3, maxHp: 8, attack: 2.5, defense: 2, move: 1, range: 1, unlockTech: null },
  workerBotV2: { name: "Рабочий робот v2", emoji: "🤖", cost: 5, maxHp: 11, attack: 3.5, defense: 2.5, move: 1, range: 1, unlockTech: { branch: 0, level: 2 } },
  workerBotV3: { name: "Рабочий робот v3", emoji: "🤖", cost: 8, maxHp: 14, attack: 4.5, defense: 3, move: 1, range: 1, unlockTech: { branch: 0, level: 3 } },
  virus: { name: "Вирус", emoji: "🦠", cost: 6, maxHp: 1, attack: 0, defense: 0, move: 2, range: 1, unlockTech: { branch: 1, level: 1 } },
};

/** Units each faction can have, in hiring-menu order. */
export const UNIT_BY_TIER: Record<Faction, UnitKind[]> = {
  lorgoshki: ["junior", "middle", "senior"],
  robots: ["workerBot", "workerBotV2", "workerBotV3", "virus"],
};

/** English unit names for the log (UNIT_DEFINITIONS keeps the Russian names). */
export const UNIT_NAMES_EN: Record<UnitKind, string> = {
  junior: "Junior",
  middle: "Mid-level",
  senior: "Senior",
  workerBot: "Worker bot v1",
  workerBotV2: "Worker bot v2",
  workerBotV3: "Worker bot v3",
  virus: "Virus",
};

/** Grade lines: a unit with enough experience is promoted to the next kind in its line. */
export const GRADE_LINE: Record<Faction, UnitKind[]> = {
  lorgoshki: ["junior", "middle", "senior"],
  robots: ["workerBot", "workerBotV2", "workerBotV3"],
};

/** Experience needed to leave grade index 0 and 1 of a line. */
export const XP_TO_PROMOTE = [2, 3] as const;

export const FACTION_NAMES: Record<Faction, string> = {
  lorgoshki: "Лоргошки",
  robots: "Роботы",
};

export type GameCommand =
  | { type: "START"; seed: string; size: number; faction: Faction }
  | { type: "RESUME"; state: GameState }
  | { type: "MOVE"; x: number; y: number; unitId: string }
  | { type: "ATTACK"; x: number; y: number; unitId: string }
  | { type: "HEAL"; unitId: string }
  | { type: "CAPTURE"; baseId: string; unitId: string }
  | { type: "HARVEST"; x: number; y: number; baseId: string; reward?: "progress" | "tokens" }
  | { type: "BUILD_BRIDGE"; x: number; y: number; baseId: string }
  | { type: "RESOURCE_ARRIVED"; id: number }
  | { type: "HIRE"; baseId: string; kind: UnitKind }
  | { type: "EXPAND_HARVEST_RANGE"; baseId: string }
  | { type: "RESEARCH"; branch: number }
  | { type: "COFFEE"; unitId: string; reward: "tokens" | "vision" | "movement" | "experience" }
  | { type: "PROMOTE"; unitId: string }
  | { type: "COLLECT_COINS"; unitId: string }
  | { type: "INFECT"; unitId: string }
  | { type: "REBOOT"; unitId: string }
  | { type: "SECURITY_CHECK"; unitId: string }
  | { type: "END_TURN" };
import type { Identity, LocalizedName } from "./names";

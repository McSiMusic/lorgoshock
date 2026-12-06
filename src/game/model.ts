export type Faction = "lorgoshki" | "robots";
export type Terrain = "plain" | "forest" | "mountain" | "water";
export type UnitKind = "junior" | "middle" | "senior" | "workerBot" | "workerBotV2" | "workerBotV3" | "virus" | "rover" | "chatbot" | "framework";
export const MAP_SIZES = [8, 16, 24] as const;
/** AI strategies per faction (see the lorgoshock-enemy-ai skill). Defense is never picked at the start. */
export const AI_STRATEGIES = {
  robots: ["sabotage", "onslaught", "expansion", "defense"],
  lorgoshki: ["networking", "onslaught", "counterintel", "defense"],
} as const;
export type StrategyId = (typeof AI_STRATEGIES)[Faction][number];
/** `since`: turn of the last switch; `threatTurns` / `calmTurns`: consecutive turns with / without a company under threat. */
export type AiMemory = { strategy: StrategyId; since: number; threatTurns: number; calmTurns: number; switches: number };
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
  /** A takeover in progress; `attempts` counts failed attempts of the "Sell yourself" minigame (each widens the zone). */
  capture?: { unitId: string; faction: Faction; readyTurn: number; attempts?: number };
  captureResult?: { faction: Faction; turn: number };
  /** Infected USB stick (Delivery 1): income −50% for `turnsLeft` more turns of the owner. */
  usb?: CityEffect;
  /** Capacity cut (Delivery 2): capacity −1 for `turnsLeft` more turns of the owner. */
  capacityCut?: CityEffect;
};

/** A thrown delivery effect on a company: who threw it and how many of the owner's turns it still lasts. */
export type CityEffect = { faction: Faction; turnsLeft: number };

/** Items a courier brings (Lorgoshki orders). The medkit is used on arrival; the others are thrown. */
export type DeliveryItem = "icedCoffee" | "usb" | "capacityCut" | "medkit";
export type ThrowableItem = Exclude<DeliveryItem, "medkit">;

/** A courier order on its way: it arrives at the start of the orderer's turn `arriveTurn`. */
export type Delivery = { id: number; unitId: string; item: DeliveryItem; cost: number; arriveTurn: number };

export const DELIVERY_ITEMS: Record<DeliveryItem, { cost: number; unlockTech: { branch: number; level: number } | null }> = {
  icedCoffee: { cost: 3, unlockTech: null },
  usb: { cost: 5, unlockTech: { branch: 1, level: 1 } },
  capacityCut: { cost: 5, unlockTech: { branch: 1, level: 2 } },
  medkit: { cost: 4, unlockTech: { branch: 1, level: 3 } },
};
export const DELIVERY_ORDER: DeliveryItem[] = ["icedCoffee", "usb", "capacityCut", "medkit"];
/** Turns a thrown USB stick or capacity cut lasts (draft). */
export const CITY_EFFECT_TURNS = 3;
/** Throw range and iced-coffee damage (draft). */
export const THROW_RANGE = 3;
export const COFFEE_THROW_DAMAGE = 4;
/** A rover within this distance of the recipient ruins the delivery. */
export const ROVER_RADIUS = 2;
/** Chatbot stun range and the Framework strike area radius (1 = a 3×3 zone). */
export const STUN_RANGE = 2;
export const FRAMEWORK_AREA = 1;
/** "Sell yourself" takeover minigame: green zone width by company level (1–4), bonus per failed attempt, cap. */
export const CAPTURE_ZONE_BY_RANK = [0.3, 0.22, 0.16, 0.12] as const;
export const CAPTURE_ZONE_STEP = 0.06;
export const CAPTURE_ZONE_MAX = 0.6;
/** A narrow strip at one edge of the green zone: a stop there pays a bonus on top of the takeover. */
export const CAPTURE_BONUS_WIDTH = 0.04;
export const CAPTURE_BONUS_TOKENS = 2;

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
  /** A delivered item to throw (Lorgoshki): iced coffee, USB stick or capacity cut. */
  item?: ThrowableItem;
  /** Chatbot stun: "stunned" skips the unit's next turn; "recovering" (its following turn) cannot be stunned again. */
  stun?: "stunned" | "recovering";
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
  /** A ranged effect instead of a melee strike (no lunge, a projectile flies to the target): iced coffee, chatbot stun, framework strike. */
  item?: "icedCoffee" | "stun" | "framework";
};

/** A courier visit for the UI: it shows up at `from` next to the recipient, hands over the item (or fails) and leaves. */
export type CourierEvent = { id: number; unitId: string; from: { x: number; y: number }; to: { x: number; y: number }; item: DeliveryItem; failed: boolean };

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
/**
 * A scan wave for the map (UI only): a security audit sweeping its radius ("security"),
 * or a hidden virus being spotted on its tile ("spotted"). `found` lists the units it exposed.
 */
/**
 * A flash on the map: a security audit's wave, bumping into a hidden virus, a framework strike (a shot from `from`
 * lands on x/y, then the wave), or a short circuit on an infected cable (`amount` HP lost at the start of `turnOf`'s turn).
 */
export type PulseEvent = {
  id: number; x: number; y: number; radius: number; kind: "security" | "spotted" | "strike" | "shock" | "reboot"; found: string[];
  from?: { x: number; y: number }; amount?: number; turnOf?: Faction;
  /** "reboot": the cleared cables' routes (company to company, in order) or the rebooted company's tile; x/y is the rebooter. */
  cells?: Array<{ x: number; y: number }>;
};
export type MovementEvent = { id: number; unitId: string; from: { x: number; y: number }; to: { x: number; y: number }; path: Array<{ x: number; y: number }> };
export type BotAction = {
  position: { x: number; y: number };
  before: GameState;
  after: GameState;
  combatEvents: CombatEvent[];
  resourceEvents: ResourceEvent[];
  movementEvents: MovementEvent[];
  pulseEvents: PulseEvent[];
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
  deliveries: Delivery[];
  nextDeliveryId: number;
  pendingProgress?: PendingProgress[];
  /** The bot's own exploration map, one "0"/"1" per tile (row-major). The player's map is `tile.explored`. */
  botExplored?: string;
  /** AI memory per faction: the current strategy and its counters (written only by the AI, through AI_MEMORY). */
  ai?: Partial<Record<Faction, AiMemory>>;
  /** A scripted tutorial game (`src/game/tutorial.ts`): only the current step's command is accepted. */
  tutorial?: { faction: Faction; step: number };
  /** A debug scenario (`src/game/scenarios.ts`): a ready-made position; never written to the real save. */
  debugScenario?: string;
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

/** Combat stats on the Polytopia scale: attack and defense split a blow worth `stat × 4.5` (see `damage` in rules.ts). */
export const UNIT_DEFINITIONS: Record<UnitKind, UnitDefinition> = {
  junior: { name: "Джуниор", emoji: "🧑‍💻", cost: 2, maxHp: 10, attack: 2, defense: 2, move: 1, range: 1, unlockTech: null },
  middle: { name: "Мидл", emoji: "🧑‍🔧", cost: 5, maxHp: 12, attack: 3, defense: 2, move: 1, range: 1, unlockTech: { branch: 0, level: 2 } },
  senior: { name: "Сеньор", emoji: "🧔‍♂️", cost: 8, maxHp: 15, attack: 4, defense: 3, move: 1, range: 1, unlockTech: { branch: 0, level: 3 } },
  workerBot: { name: "Рабочий робот v1", emoji: "🤖", cost: 3, maxHp: 10, attack: 2, defense: 2, move: 1, range: 1, unlockTech: null },
  workerBotV2: { name: "Рабочий робот v2", emoji: "🤖", cost: 5, maxHp: 12, attack: 3, defense: 2, move: 1, range: 1, unlockTech: { branch: 0, level: 2 } },
  workerBotV3: { name: "Рабочий робот v3", emoji: "🤖", cost: 8, maxHp: 15, attack: 4, defense: 3, move: 1, range: 1, unlockTech: { branch: 0, level: 3 } },
  virus: { name: "Вирус", emoji: "🦠", cost: 6, maxHp: 1, attack: 0, defense: 0, move: 2, range: 1, unlockTech: { branch: 1, level: 1 } },
  rover: { name: "Ровер", emoji: "🛞", cost: 5, maxHp: 14, attack: 1, defense: 3, move: 1, range: 1, unlockTech: null },
  chatbot: { name: "Чат-бот поддержки", emoji: "💬", cost: 6, maxHp: 9, attack: 1, defense: 1, move: 2, range: 2, unlockTech: { branch: 2, level: 1 } },
  framework: { name: "Фреймворк", emoji: "🧩", cost: 8, maxHp: 9, attack: 2.5, defense: 1, move: 1, range: 3, unlockTech: { branch: 2, level: 2 } },
};

/** Units each faction can have, in hiring-menu order. */
export const UNIT_BY_TIER: Record<Faction, UnitKind[]> = {
  lorgoshki: ["junior", "middle", "senior"],
  robots: ["workerBot", "workerBotV2", "workerBotV3", "rover", "chatbot", "framework", "virus"],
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
  rover: "Rover",
  chatbot: "Support chatbot",
  framework: "Framework",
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
  /** Start the scripted tutorial game for a faction. */
  | { type: "START_TUTORIAL"; faction: Faction }
  /** Tutorial: go past an info step (one without an expected command). */
  | { type: "TUTORIAL_NEXT" }
  | { type: "MOVE"; x: number; y: number; unitId: string }
  | { type: "ATTACK"; x: number; y: number; unitId: string }
  | { type: "HEAL"; unitId: string }
  /** `stop` (0..1): where the player stopped the minigame pointer. Without it the outcome is a seeded roll (AI, simulator). */
  | { type: "CAPTURE"; baseId: string; unitId: string; stop?: number }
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
  | { type: "ORDER"; unitId: string; item: DeliveryItem }
  | { type: "THROW"; unitId: string; x: number; y: number }
  /** The AI records its strategy memory (no other effect). */
  | { type: "AI_MEMORY"; memory: AiMemory }
  | { type: "END_TURN" };
import type { Identity, LocalizedName } from "./names";

import { AI_STRATEGIES, UNIT_DEFINITIONS, type AiMemory, type DeliveryItem, type Faction, type GameState, type StrategyId, type Unit, type UnitKind } from "./model";
import { effectiveDefense, gridDistance, incomeForRank, isExplored, isUnitVisibleTo, seededRandom, virusWarning } from "./rules";

/**
 * AI strategies (the lorgoshock-enemy-ai skill): a profile is data that tunes the shared priority ladder in `ai.ts`.
 * Everything is decided from what the faction knows (fog of war) and is deterministic.
 */
export type StrategyProfile = {
  /** Research targets in order: [branch, level]. When all are reached, the lowest level of any branch goes next. */
  research: Array<[number, number]>;
  /** Special units wanted at most (also capped by the situation in ai.ts). */
  specials: Partial<Record<UnitKind, number>>;
  /** Hire the best unlocked grade (true) or the cheapest line unit for numbers (false). */
  bestGrade: boolean;
  /** Tokens kept after research. */
  reserve: number;
  /** Movement weights: free startup, enemy company, approaching enemy units, exploring, points of interest, staying near own companies. */
  weights: { startup: number; enemyCity: number; enemyUnit: number; explore: number; poi: number; guard: number };
  /** Lorgoshki courier orders in order of preference. */
  orders: DeliveryItem[];
};

const DEFAULT_ORDERS: DeliveryItem[] = ["medkit", "capacityCut", "usb", "icedCoffee"];

export const STRATEGY_PROFILES: Record<StrategyId, StrategyProfile> = {
  // Robots
  sabotage: {
    research: [[1, 1], [1, 2], [0, 1], [2, 1], [0, 2], [1, 3]],
    specials: { virus: 3, rover: 1, chatbot: 1, framework: 1 },
    bestGrade: true, reserve: 2,
    weights: { startup: 12, enemyCity: 16, enemyUnit: 0.5, explore: 7, poi: 5, guard: 0 },
    orders: DEFAULT_ORDERS,
  },
  onslaught: {
    research: [[0, 1], [0, 2], [2, 1], [0, 3], [2, 2], [1, 1]],
    specials: { virus: 1, rover: 1, chatbot: 2, framework: 2 },
    bestGrade: true, reserve: 2,
    weights: { startup: 10, enemyCity: 22, enemyUnit: 3, explore: 3, poi: 4, guard: 0 },
    orders: ["icedCoffee", "medkit", "capacityCut", "usb"],
  },
  expansion: {
    research: [[0, 1], [2, 1], [1, 1], [0, 2], [2, 2], [0, 3]],
    specials: { virus: 1, rover: 1, chatbot: 1, framework: 0 },
    bestGrade: false, reserve: 3,
    weights: { startup: 26, enemyCity: 12, enemyUnit: 0, explore: 8, poi: 8, guard: 0 },
    orders: ["medkit", "usb", "capacityCut", "icedCoffee"],
  },
  defense: {
    research: [[0, 1], [2, 1], [0, 2], [2, 2], [0, 3]],
    specials: { virus: 0, rover: 2, chatbot: 2, framework: 1 },
    bestGrade: true, reserve: 1,
    weights: { startup: 6, enemyCity: 6, enemyUnit: 2, explore: 1, poi: 2, guard: 12 },
    orders: ["medkit", "icedCoffee", "capacityCut", "usb"],
  },
  // Lorgoshki
  networking: {
    research: [[0, 1], [0, 2], [0, 3], [1, 1], [2, 1]],
    specials: {},
    bestGrade: true, reserve: 3,
    weights: { startup: 26, enemyCity: 14, enemyUnit: 0.5, explore: 8, poi: 7, guard: 0 },
    orders: ["medkit", "usb", "icedCoffee", "capacityCut"],
  },
  counterintel: {
    research: [[2, 1], [2, 2], [2, 3], [1, 1], [0, 1], [1, 2]],
    specials: {},
    bestGrade: true, reserve: 2,
    weights: { startup: 12, enemyCity: 14, enemyUnit: 1, explore: 5, poi: 5, guard: 4 },
    orders: ["usb", "capacityCut", "medkit", "icedCoffee"],
  },
};

/** Lorgoshki "onslaught": grades through kills, coffee couriers, pressure. Shares the id with the Robots' one. */
const LORGO_ONSLAUGHT: StrategyProfile = {
  research: [[1, 1], [0, 1], [0, 2], [1, 2], [0, 3], [1, 3]],
  specials: {},
  bestGrade: true, reserve: 2,
  weights: { startup: 10, enemyCity: 22, enemyUnit: 3, explore: 3, poi: 4, guard: 0 },
  orders: ["icedCoffee", "medkit", "capacityCut", "usb"],
};

export function strategyProfile(faction: Faction, strategy: StrategyId): StrategyProfile {
  return faction === "lorgoshki" && strategy === "onslaught" ? LORGO_ONSLAUGHT : STRATEGY_PROFILES[strategy];
}

/** Starting weights by map size: small maps favour onslaught, big ones expansion and sabotage. Defense is never a start. */
const START_WEIGHTS: Record<Faction, Record<number, Partial<Record<StrategyId, number>>>> = {
  robots: {
    8: { sabotage: 1, onslaught: 3, expansion: 2 },
    16: { sabotage: 2, onslaught: 2, expansion: 2 },
    24: { sabotage: 3, onslaught: 1, expansion: 3 },
  },
  lorgoshki: {
    8: { networking: 2, onslaught: 3, counterintel: 1 },
    16: { networking: 2, onslaught: 2, counterintel: 1.5 },
    24: { networking: 3, onslaught: 1, counterintel: 2 },
  },
};

export function initialStrategy(state: Pick<GameState, "seed" | "size">, faction: Faction): StrategyId {
  const sizes = Object.keys(START_WEIGHTS[faction]).map(Number);
  const size = sizes.reduce((best, entry) => (Math.abs(entry - state.size) < Math.abs(best - state.size) ? entry : best), sizes[0]);
  const weights = Object.entries(START_WEIGHTS[faction][size]) as Array<[StrategyId, number]>;
  const total = weights.reduce((sum, [, weight]) => sum + weight, 0);
  let roll = seededRandom(`ai-strategy:${state.seed}:${faction}`)() * total;
  for (const [strategy, weight] of weights) {
    roll -= weight;
    if (roll < 0) return strategy;
  }
  return weights[weights.length - 1][0];
}

/** Rough fighting value of a unit: attack plus defense, scaled by health. */
export function unitStrength(state: GameState, unit: Unit): number {
  const definition = UNIT_DEFINITIONS[unit.kind];
  if (unit.kind === "virus") return 0;
  return (definition.attack + effectiveDefense(state, unit)) * unit.hp / definition.maxHp;
}

export type StrategyFeatures = {
  knownStartups: number;
  ownBases: number;
  knownEnemyBases: number;
  /** Own fighting strength / visible enemy strength (2 when no enemy is in sight). */
  armyRatio: number;
  nearestEnemyBase: number;
  ownIncome: number;
  knownEnemyIncome: number;
  knownEnemyCables: number;
  /** Viruses seen, own infected cables and security warnings. */
  infectionSignals: number;
  /** Own companies with an enemy on them or able to step on them next turn. */
  threatened: number;
  /** Visible enemy strength near own companies / own strength there. */
  localPressure: number;
};

/** What the faction knows about the game right now (fog of war applies). */
export function strategyFeatures(state: GameState, faction: Faction): StrategyFeatures {
  const known = (at: { x: number; y: number }) => isExplored(state, faction, at);
  const own = state.units.filter((unit) => unit.faction === faction);
  const enemies = state.units.filter((unit) => unit.faction !== faction && isUnitVisibleTo(state, faction, unit));
  const ownBases = state.bases.filter((base) => base.owner === faction);
  const enemyBases = state.bases.filter((base) => base.owner !== null && base.owner !== faction && known(base));
  const startups = state.bases.filter((base) => base.owner === null && known(base) && base.capture?.faction !== faction);
  const ownStrength = own.reduce((sum, unit) => sum + unitStrength(state, unit), 0);
  const enemyStrength = enemies.reduce((sum, unit) => sum + unitStrength(state, unit), 0);
  const nearOwn = (unit: Unit) => ownBases.some((base) => gridDistance(base, unit) <= 3);
  const pressure = enemies.filter(nearOwn).reduce((sum, unit) => sum + unitStrength(state, unit), 0);
  const guard = own.filter(nearOwn).reduce((sum, unit) => sum + unitStrength(state, unit), 0);
  const threatened = ownBases.filter((base) => enemies.some((enemy) => enemy.kind !== "virus"
    && gridDistance(enemy, base) <= UNIT_DEFINITIONS[enemy.kind].move)).length;
  const signals = enemies.filter((enemy) => enemy.kind === "virus").length
    + state.cables.filter((cable) => cable.faction === faction && cable.infected).length
    + (own.some((unit) => virusWarning(state, unit)) ? 1 : 0);
  return {
    knownStartups: startups.length,
    ownBases: ownBases.length,
    knownEnemyBases: enemyBases.length,
    armyRatio: enemyStrength > 0 ? ownStrength / enemyStrength : 2,
    nearestEnemyBase: enemyBases.length && own.length
      ? Math.min(...enemyBases.flatMap((base) => own.map((unit) => gridDistance(base, unit)))) : 99,
    ownIncome: ownBases.reduce((sum, base) => sum + incomeForRank(base.rank), 0),
    knownEnemyIncome: enemyBases.reduce((sum, base) => sum + incomeForRank(base.rank), 0),
    knownEnemyCables: state.cables.filter((cable) => cable.faction !== faction && !cable.infected && cable.cells.some(known)).length,
    infectionSignals: signals,
    threatened,
    localPressure: pressure > 0 ? pressure / Math.max(1, guard) : 0,
  };
}

/** How well each (non-defense) strategy fits the situation; the current one gets a bonus for staying the course. */
export function scoreStrategies(features: StrategyFeatures, faction: Faction, current?: StrategyId): Array<[StrategyId, number]> {
  const expansion = 3 + Math.min(4, features.knownStartups) * 3 - (features.knownStartups === 0 ? 6 : 0);
  const onslaught = 3 + Math.max(-4, Math.min(6, (features.armyRatio - 1) * 6))
    + (features.nearestEnemyBase <= 6 ? 3 : 0) + (features.knownStartups === 0 ? 2 : 0);
  const sabotage = 2 + Math.min(3, features.knownEnemyCables) * 2 + (features.knownEnemyIncome > features.ownIncome ? 2 : 0);
  const counterintel = 1 + Math.min(3, features.infectionSignals) * 4;
  const scores: Partial<Record<StrategyId, number>> = faction === "robots"
    ? { sabotage, onslaught, expansion }
    : { networking: expansion, onslaught, counterintel };
  return (Object.entries(scores) as Array<[StrategyId, number]>)
    .map(([strategy, score]) => [strategy, score + (strategy === current ? 2 : 0)] as [StrategyId, number])
    .sort((a, b) => b[1] - a[1]);
}

/** Minimum turns between ordinary switches; defense is entered at once and left after this many calm turns. */
export const STRATEGY_HOLD_TURNS = 3;
export const DEFENSE_CALM_TURNS = 2;
export const DEFENSE_THREAT_TURNS = 2;
export const DEFENSE_PRESSURE = 1.5;

/** The strategy for this turn: starts from the seeded pick, re-evaluated with hysteresis (see the skill). */
export function nextStrategyMemory(state: GameState, faction: Faction, previous?: AiMemory): AiMemory {
  const features = strategyFeatures(state, faction);
  const memory: AiMemory = previous
    ? { ...previous }
    : { strategy: initialStrategy(state, faction), since: state.turn, threatTurns: 0, calmTurns: 0, switches: 0 };
  if (previous) {
    memory.threatTurns = features.threatened > 0 ? previous.threatTurns + 1 : 0;
    memory.calmTurns = features.threatened > 0 ? 0 : previous.calmTurns + 1;
  } else if (features.threatened > 0) {
    memory.threatTurns = 1;
  }
  const outmatched = features.localPressure > DEFENSE_PRESSURE;
  const switchTo = (strategy: StrategyId) => {
    if (strategy === memory.strategy) return;
    memory.strategy = strategy;
    memory.since = state.turn;
    memory.switches += 1;
  };
  if (memory.strategy !== "defense") {
    if (memory.threatTurns >= DEFENSE_THREAT_TURNS || outmatched) switchTo("defense");
    else if (state.turn - memory.since >= STRATEGY_HOLD_TURNS) switchTo(scoreStrategies(features, faction, memory.strategy)[0][0]);
  } else if (memory.calmTurns >= DEFENSE_CALM_TURNS && !outmatched) {
    switchTo(scoreStrategies(features, faction)[0][0]);
  }
  return memory;
}

export function isFactionStrategy(faction: Faction, strategy: string): strategy is StrategyId {
  return (AI_STRATEGIES[faction] as readonly string[]).includes(strategy);
}

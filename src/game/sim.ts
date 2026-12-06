import { playAiTurn } from "./ai";
import { createSession, type EngineSession, type PlayCommand } from "./engine";
import { checkInvariants } from "./invariants";
import { UNIT_BY_TIER, type DeliveryItem, type Faction, type GameState, type StrategyId, type UnitKind } from "./model";
import { clearEvents, type Replay } from "./replay";
import { cityIncome, createGame, incomeForRank } from "./rules";

export const SNAPSHOT_TURNS = [10, 20, 40] as const;
export type Snapshot = Record<Faction, { tokens: number; bases: number; units: number }>;

export type GameResult = {
  seed: string;
  size: number;
  playerFaction: Faction;
  /** null = draw (turn limit reached). */
  winner: Faction | null;
  turns: number;
  snapshots: Partial<Record<(typeof SNAPSHOT_TURNS)[number], Snapshot>>;
  hires: Record<Faction, Partial<Record<UnitKind, number>>>;
  /** Promotions, keyed by the grade the unit was promoted to. */
  promotions: Partial<Record<UnitKind, number>>;
  tech: Record<Faction, [number, number, number]>;
  actions: Record<Faction, Partial<Record<PlayCommand["type"], number>>>;
  damageByKind: Partial<Record<UnitKind, number>>;
  killsByKind: Partial<Record<UnitKind, number>>;
  /** Cables and viruses: income lost to infected cables per victim side, and how often viruses were spotted. */
  sabotage: { incomeLost: Record<Faction, number>; income: Record<Faction, number>; virusesRevealed: number };
  /** Courier deliveries: orders per item, and how many arrived or were ruined by a rover. */
  deliveries: { ordered: Partial<Record<DeliveryItem, number>>; delivered: number; failed: number };
  /** Social networks: chatbot stuns, framework strikes, enemies hit, XP knocked off and kills by strikes. */
  social: { stuns: number; strikes: number; hits: number; xpLost: number; kills: number };
  /** "Sell yourself" takeover attempts per faction: tries, successes and the sum of the attempt numbers that succeeded. */
  captures: Record<Faction, { attempts: number; successes: number; attemptSum: number; bonuses: number }>;
  /** AI strategies per side: the opening one, turns spent in each, switches and entries into Defense. */
  strategies: Record<Faction, StrategyTrack>;
  rejected: number;
  violations: string[];
  replay?: Replay;
  ms: number;
};

export type StrategyTrack = { start: StrategyId | null; turns: Partial<Record<StrategyId, number>>; switches: number; defenseEntries: number };

export type GameOptions = {
  seed: string;
  size: number;
  /** Which seat (the side that moves first = "player") the Lorgoshki take. */
  lorgoshkiSeat: "player" | "bot";
  maxTurns?: number;
  /** Check invariants after every command (otherwise after every END_TURN). */
  strict?: boolean;
  /** Keep the full command list (for saving a replay of a failing game). */
  record?: boolean;
};

const FACTIONS: Faction[] = ["lorgoshki", "robots"];

function snapshot(state: GameState): Snapshot {
  const result = {} as Snapshot;
  for (const faction of FACTIONS) {
    result[faction] = {
      tokens: state.tokens[faction],
      bases: state.bases.filter((base) => base.owner === faction).length,
      units: state.units.filter((unit) => unit.faction === faction).length,
    };
  }
  return result;
}

/** Plays one headless AI-vs-AI game. Deterministic: same options → same result (except `ms`). */
export function playGame(options: GameOptions): GameResult {
  const started = performance.now();
  const maxTurns = options.maxTurns ?? 150;
  const playerFaction: Faction = options.lorgoshkiSeat === "player" ? "lorgoshki" : "robots";
  const state = createGame(options.seed, options.size, playerFaction);
  const result: GameResult = {
    seed: options.seed, size: options.size, playerFaction, winner: null, turns: 0, snapshots: {},
    hires: { lorgoshki: {}, robots: {} }, promotions: {}, tech: { lorgoshki: [0, 0, 0], robots: [0, 0, 0] },
    actions: { lorgoshki: {}, robots: {} }, damageByKind: {}, killsByKind: {}, rejected: 0, violations: [], ms: 0,
    sabotage: { incomeLost: { lorgoshki: 0, robots: 0 }, income: { lorgoshki: 0, robots: 0 }, virusesRevealed: 0 },
    deliveries: { ordered: {}, delivered: 0, failed: 0 },
    social: { stuns: 0, strikes: 0, hits: 0, xpLost: 0, kills: 0 },
    captures: { lorgoshki: { attempts: 0, successes: 0, attemptSum: 0, bonuses: 0 }, robots: { attempts: 0, successes: 0, attemptSum: 0, bonuses: 0 } },
    strategies: {
      lorgoshki: { start: null, turns: {}, switches: 0, defenseEntries: 0 },
      robots: { start: null, turns: {}, switches: 0, defenseEntries: 0 },
    },
  };
  const commands: PlayCommand[] = [];
  const base = createSession(state, {
    observer: {
      combat(attacker, _defender, dealt, _counter, lethal) {
        result.damageByKind[attacker.kind] = (result.damageByKind[attacker.kind] ?? 0) + dealt;
        if (lethal) result.killsByKind[attacker.kind] = (result.killsByKind[attacker.kind] ?? 0) + 1;
      },
      capture(unit, _base, success, attempt, bonus) {
        const entry = result.captures[unit.faction];
        entry.attempts += 1;
        if (success) {
          entry.successes += 1;
          entry.attemptSum += attempt;
        }
        if (bonus) entry.bonuses += 1;
      },
      stun() {
        result.social.stuns += 1;
      },
      strike(_attacker, hits, xpLost, kills) {
        result.social.strikes += 1;
        result.social.hits += hits;
        result.social.xpLost += xpLost;
        result.social.kills += kills;
      },
      delivery(_item, delivered) {
        if (delivered) result.deliveries.delivered += 1;
        else result.deliveries.failed += 1;
      },
    },
  });
  const check = (label: string) => {
    for (const issue of checkInvariants(state, { roundTrip: label === "END_TURN" && state.activeFaction === state.playerFaction, cableSync: label === "END_TURN" })) {
      if (result.violations.length < 50) result.violations.push(`${options.seed} ${label}: ${issue}`);
    }
  };
  const session: EngineSession = {
    state, events: base.events,
    exec(command) {
      const actor = state.activeFaction;
      const revealedBefore = new Set(state.units.filter((unit) => unit.revealed).map((unit) => unit.id));
      if (command.type === "END_TURN") {
        for (const city of state.bases.filter((entry) => entry.owner === actor)) {
          result.sabotage.income[actor] += incomeForRank(city.rank);
          result.sabotage.incomeLost[actor] += incomeForRank(city.rank) - cityIncome(state, city);
        }
      }
      const outcome = base.exec(command);
      result.sabotage.virusesRevealed += state.units.filter((unit) => unit.revealed && !revealedBefore.has(unit.id)).length;
      if (outcome.ok) {
        if (options.record) commands.push(command);
        const counts = result.actions[actor];
        counts[command.type] = (counts[command.type] ?? 0) + 1;
        if (command.type === "ORDER") result.deliveries.ordered[command.item] = (result.deliveries.ordered[command.item] ?? 0) + 1;
        if (command.type === "HIRE") result.hires[actor][command.kind] = (result.hires[actor][command.kind] ?? 0) + 1;
        if (command.type === "PROMOTE") {
          const kind = state.units.find((unit) => unit.id === command.unitId)?.kind;
          if (kind) result.promotions[kind] = (result.promotions[kind] ?? 0) + 1;
        }
        if (options.strict) check(command.type);
      }
      return outcome;
    },
  };

  const order: Faction[] = [state.playerFaction, state.botFaction];
  const lastStrategy = new Map<Faction, StrategyId>();
  outer: while (state.status === "running" && state.turn <= maxTurns) {
    const turn = state.turn as (typeof SNAPSHOT_TURNS)[number];
    if (SNAPSHOT_TURNS.includes(turn)) result.snapshots[turn] = snapshot(state);
    for (const faction of order) {
      const ai = playAiTurn(session, faction, { autoAcknowledgeProgress: true });
      result.rejected += ai.rejected.length;
      const memory = state.ai?.[faction];
      if (memory) {
        const track = result.strategies[faction];
        const previous = track.start === null ? null : lastStrategy.get(faction);
        if (track.start === null) track.start = memory.strategy;
        if (memory.strategy === "defense" && previous !== "defense") track.defenseEntries += 1;
        track.turns[memory.strategy] = (track.turns[memory.strategy] ?? 0) + 1;
        track.switches = memory.switches;
        lastStrategy.set(faction, memory.strategy);
      }
      if (state.status !== "running") break outer;
      const ended = session.exec({ type: "END_TURN" });
      if (!ended.ok) {
        result.violations.push(`${options.seed}: END_TURN rejected for ${faction}: ${ended.error.en}`);
        break outer;
      }
      if (!options.strict) check("END_TURN");
      clearEvents(base.events);
    }
  }

  result.turns = state.turn;
  result.winner = state.status === "won" ? state.playerFaction : state.status === "lost" ? state.botFaction : null;
  result.tech = { lorgoshki: [...state.tech.lorgoshki], robots: [...state.tech.robots] };
  if (options.record) result.replay = { seed: options.seed, size: options.size, faction: playerFaction, commands };
  result.ms = performance.now() - started;
  return result;
}

export function factionUnits(faction: Faction): UnitKind[] {
  return UNIT_BY_TIER[faction];
}

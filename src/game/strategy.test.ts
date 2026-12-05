import { describe, expect, it } from "vitest";
import { runAiTurn } from "./ai";
import { applyCommand, type PlayCommand } from "./engine";
import { checkInvariants } from "./invariants";
import { UNIT_DEFINITIONS, type AiMemory, type Base, type Faction, type GameState, type StrategyId, type Unit, type UnitKind } from "./model";
import { buildCables, createGame, revealAround, revealForBot } from "./rules";
import { savedGameSchema } from "./save";
import { playGame } from "./sim";
import { initialStrategy, nextStrategyMemory, scoreStrategies, STRATEGY_HOLD_TURNS, strategyFeatures } from "./strategy";
import { claimCityTerritory } from "./territory";

/**
 * A flat, fully explored 16×16 board without units. Lorgoshki companies: home (2,2), l2 (2,9).
 * Robot companies: home (13,13), r2 (9,4). A startup at (6,12). The bot is `bot`; it moves now.
 */
function board(bot: Faction = "robots"): GameState {
  const game = createGame("strategy", 16, bot === "robots" ? "lorgoshki" : "robots");
  for (const tile of game.tiles) {
    Object.assign(tile, { terrain: "plain", poi: null, poiClaimed: false, geese: false, explored: true });
    delete tile.bridge;
    delete tile.territoryBaseId;
  }
  const template = game.bases[0];
  const city = (id: string, x: number, y: number, owner: Faction | null): Base => ({ ...template, id, x, y, owner, rank: 1, progress: 0, resourceRange: 3, name: { ...template.name } });
  const home = (faction: Faction) => (faction === game.playerFaction ? "home-player" : "home-bot");
  game.bases = [city(home("lorgoshki"), 2, 2, "lorgoshki"), city("l2", 2, 9, "lorgoshki"), city(home("robots"), 13, 13, "robots"), city("r2", 9, 4, "robots"), city("startup", 6, 12, null)];
  for (const base of game.bases) delete base.capture;
  for (const base of game.bases) if (base.owner) claimCityTerritory(game, base);
  game.units = [];
  game.activeFaction = bot;
  game.tokens = { lorgoshki: 30, robots: 30 };
  game.botExplored = "1".repeat(game.size * game.size);
  buildCables(game);
  revealAround(game);
  revealForBot(game);
  return game;
}

function addUnit(game: GameState, faction: Faction, kind: UnitKind, x: number, y: number, extra: Partial<Unit> = {}): Unit {
  const unit: Unit = {
    id: `${faction}-${kind}-${game.units.length}`, name: { ru: "Тест", en: "Test" }, gender: "female", x, y, faction, kind,
    homeBaseId: null, hp: UNIT_DEFINITIONS[kind].maxHp, xp: 0, moved: false, attacked: false, ...extra,
  };
  game.units.push(unit);
  revealAround(game);
  revealForBot(game);
  return unit;
}

function withStrategy(game: GameState, faction: Faction, strategy: StrategyId): GameState {
  game.ai = { ...game.ai, [faction]: { strategy, since: game.turn, threatTurns: 0, calmTurns: 0, switches: 0 } };
  return game;
}

function play(game: GameState, faction: Faction): PlayCommand[] {
  const { commands, rejected } = runAiTurn(game, faction, { autoAcknowledgeProgress: true });
  expect(rejected).toEqual([]);
  return commands;
}

const indexOf = (commands: PlayCommand[], match: (command: PlayCommand) => boolean) => commands.findIndex(match);

describe("AI strategies: choice and switching", () => {
  it("picks the opening strategy deterministically from the seed, never Defense, with weights by map size", () => {
    const share = (size: number, faction: Faction, strategy: StrategyId) =>
      Array.from({ length: 400 }, (_, index) => initialStrategy({ seed: `open-${index}`, size }, faction)).filter((entry) => entry === strategy).length;
    expect(initialStrategy({ seed: "same", size: 16 }, "robots")).toBe(initialStrategy({ seed: "same", size: 16 }, "robots"));
    for (const faction of ["lorgoshki", "robots"] as const) {
      expect(share(8, faction, "defense") + share(16, faction, "defense") + share(24, faction, "defense")).toBe(0);
      expect(share(8, faction, "onslaught")).toBeGreaterThan(share(24, faction, "onslaught"));
    }
    expect(share(24, "robots", "expansion")).toBeGreaterThan(share(8, "robots", "expansion"));
    expect(share(24, "robots", "sabotage")).toBeGreaterThan(share(8, "robots", "sabotage"));
    expect(share(24, "lorgoshki", "networking")).toBeGreaterThan(share(8, "lorgoshki", "networking"));
  });

  it("goes into Defense after 2 threatened turns and leaves after 2 calm ones", () => {
    const game = board();
    // Enough own force near the company that the pressure stays below 1.5×: only the threat counter decides.
    addUnit(game, "robots", "workerBotV3", 10, 5);
    addUnit(game, "robots", "workerBotV3", 8, 5);
    const enemy = addUnit(game, "lorgoshki", "junior", 9, 2);
    expect(strategyFeatures(game, "robots").threatened).toBe(0);
    enemy.y = 3; // one step from r2
    revealForBot(game);
    let memory: AiMemory = { strategy: "expansion", since: 1, threatTurns: 0, calmTurns: 0, switches: 0 };
    memory = nextStrategyMemory(game, "robots", memory);
    expect(memory).toMatchObject({ strategy: "expansion", threatTurns: 1 });
    game.turn += 1;
    memory = nextStrategyMemory(game, "robots", memory);
    expect(memory).toMatchObject({ strategy: "defense", threatTurns: 2, switches: 1, since: game.turn });

    game.units = game.units.filter((unit) => unit.id !== enemy.id);
    game.turn += 1;
    memory = nextStrategyMemory(game, "robots", memory);
    expect(memory).toMatchObject({ strategy: "defense", calmTurns: 1 });
    game.turn += 1;
    memory = nextStrategyMemory(game, "robots", memory);
    expect(memory.strategy).not.toBe("defense");
    expect(memory.switches).toBe(2);
  });

  it("goes into Defense at once when the enemy near our companies is 1.5× stronger", () => {
    const game = board();
    addUnit(game, "robots", "workerBot", 13, 12);
    addUnit(game, "lorgoshki", "senior", 11, 11);
    addUnit(game, "lorgoshki", "senior", 12, 10);
    const memory = nextStrategyMemory(game, "robots", { strategy: "onslaught", since: game.turn, threatTurns: 0, calmTurns: 0, switches: 0 });
    expect(memory.strategy).toBe("defense");
  });

  it("holds an ordinary strategy for 3 turns before switching to a better one", () => {
    const game = board();
    addUnit(game, "robots", "workerBot", 12, 12);
    const scores = scoreStrategies(strategyFeatures(game, "robots"), "robots");
    const [best, top] = scores[0];
    const worse = scores.find(([, score]) => score + 2 < top)?.[0];
    expect(worse).toBeDefined();
    const start: AiMemory = { strategy: worse!, since: game.turn, threatTurns: 0, calmTurns: 0, switches: 0 };
    game.turn += STRATEGY_HOLD_TURNS - 1;
    expect(nextStrategyMemory(game, "robots", start).strategy).toBe(worse);
    game.turn += 1;
    expect(nextStrategyMemory(game, "robots", start)).toMatchObject({ strategy: best, switches: 1 });
  });

  it("stores its memory with an AI_MEMORY command once per change, and the save keeps it", () => {
    const game = withStrategy(board(), "robots", "sabotage");
    addUnit(game, "robots", "workerBot", 12, 12);
    const { state, commands } = runAiTurn(game, "robots", { autoAcknowledgeProgress: true });
    expect(commands.filter((command) => command.type === "AI_MEMORY")).toHaveLength(1);
    expect(state.ai?.robots?.strategy).toBe("sabotage");
    state.activeFaction = state.playerFaction; // games are saved on the player's turn
    const parsed = savedGameSchema.parse(JSON.parse(JSON.stringify(state)));
    expect(parsed.ai).toEqual(state.ai);
    expect(checkInvariants(state)).toEqual([]);
  });

  it("rejects a strategy of the other faction or broken counters, and the invariants catch a bad one", () => {
    const game = board();
    for (const memory of [
      { strategy: "networking", since: 1, threatTurns: 0, calmTurns: 0, switches: 0 },
      { strategy: "onslaught", since: 1, threatTurns: -1, calmTurns: 0, switches: 0 },
      { strategy: "onslaught", since: 1.5, threatTurns: 0, calmTurns: 0, switches: 0 },
    ]) {
      expect(applyCommand(game, { type: "AI_MEMORY", memory: memory as AiMemory }).ok).toBe(false);
    }
    expect(applyCommand(game, { type: "AI_MEMORY", memory: { strategy: "onslaught", since: 1, threatTurns: 0, calmTurns: 0, switches: 0 } }).ok).toBe(true);
    game.ai = { robots: { strategy: "counterintel", since: 1, threatTurns: 0, calmTurns: 0, switches: 0 } };
    expect(checkInvariants(game).some((issue) => issue.includes("strategy"))).toBe(true);
  });
});

describe("AI priority ladder", () => {
  it("1. defends a company: the nearest unit attacks the enemy taking it over", () => {
    const game = board();
    const raider = addUnit(game, "lorgoshki", "junior", 9, 4);
    game.bases.find((base) => base.id === "r2")!.capture = { unitId: raider.id, faction: "lorgoshki", readyTurn: game.turn + 1 };
    const guard = addUnit(game, "robots", "workerBotV2", 11, 5);
    addUnit(game, "robots", "workerBot", 12, 12);
    // A juicier target elsewhere must not distract the guard.
    addUnit(game, "lorgoshki", "junior", 12, 6, { hp: 1 });
    const commands = play(game, "robots");
    const strike = indexOf(commands, (command) => command.type === "ATTACK" && command.x === raider.x && command.y === raider.y);
    expect(strike).toBeGreaterThanOrEqual(0);
    const attacker = (commands[strike] as Extract<PlayCommand, { type: "ATTACK" }>).unitId;
    expect(attacker).toBe(guard.id);
  });

  it("2. takes a safe kill before walking onto a startup", () => {
    const game = board();
    const robot = addUnit(game, "robots", "workerBot", 7, 11);
    const victim = addUnit(game, "lorgoshki", "junior", 8, 10, { hp: 3 });
    const commands = play(game, "robots");
    const kill = indexOf(commands, (command) => command.type === "ATTACK" && command.unitId === robot.id && command.x === victim.x && command.y === victim.y);
    const capture = indexOf(commands, (command) => command.type === "MOVE" && command.unitId === robot.id && command.x === 6 && command.y === 12);
    expect(kill).toBeGreaterThanOrEqual(0);
    expect(capture === -1 || capture > kill).toBe(true);
  });

  it("3. steps onto the last enemy company rather than a startup", () => {
    const game = board();
    game.bases = game.bases.filter((base) => base.id !== "l2");
    const lastHome = game.bases.find((base) => base.owner === "lorgoshki")!;
    game.bases.find((base) => base.id === "startup")!.x = 4;
    game.bases.find((base) => base.id === "startup")!.y = 4;
    const robot = addUnit(game, "robots", "workerBot", 3, 3);
    addUnit(game, "robots", "workerBot", 12, 12);
    const commands = play(game, "robots");
    expect(commands).toContainEqual({ type: "MOVE", unitId: robot.id, x: lastHome.x, y: lastHome.y });
    expect(commands.find((command) => command.type === "MOVE" && command.unitId === robot.id && command.x === 4 && command.y === 4)).toBeUndefined();
  });

  it("does not strike from a company that can hire: MOVE → ATTACK → HIRE", () => {
    const game = board();
    const home = game.bases.find((base) => base.owner === "robots" && base.x === 13)!;
    const robot = addUnit(game, "robots", "workerBotV2", home.x, home.y);
    const enemy = addUnit(game, "lorgoshki", "junior", 13, 11);
    // The enemy is two tiles away: the robot has to step off and strike, then the company hires.
    enemy.y = 12;
    const commands = play(game, "robots");
    const move = indexOf(commands, (command) => command.type === "MOVE" && command.unitId === robot.id);
    const attack = indexOf(commands, (command) => command.type === "ATTACK" && command.unitId === robot.id && command.x === enemy.x && command.y === enemy.y);
    const hire = indexOf(commands, (command) => command.type === "HIRE" && command.baseId === home.id);
    expect(move).toBeGreaterThanOrEqual(0);
    expect(attack).toBeGreaterThan(move);
    expect(hire).toBeGreaterThan(attack);
  });

  it("a wounded unit with no enemy near heals or walks home", () => {
    const game = board();
    const robot = addUnit(game, "robots", "workerBot", 11, 9, { hp: 3 });
    addUnit(game, "lorgoshki", "junior", 2, 3);
    const commands = play(game, "robots");
    const action = commands.find((command) => (command.type === "HEAL" || command.type === "MOVE") && command.unitId === robot.id);
    expect(action).toBeDefined();
    if (action?.type === "MOVE") {
      const before = Math.min(...game.bases.filter((base) => base.owner === "robots").map((base) => Math.max(Math.abs(base.x - 11), Math.abs(base.y - 9))));
      const after = Math.min(...game.bases.filter((base) => base.owner === "robots").map((base) => Math.max(Math.abs(base.x - action.x), Math.abs(base.y - action.y))));
      expect(after).toBeLessThan(before);
    }
  });

  it("the only defender of a company with an enemy close by stays on it", () => {
    const game = board();
    const r2 = game.bases.find((base) => base.id === "r2")!;
    const guard = addUnit(game, "robots", "workerBot", r2.x, r2.y);
    addUnit(game, "lorgoshki", "senior", r2.x - 2, r2.y - 2);
    addUnit(game, "robots", "workerBot", 12, 12);
    const commands = play(game, "robots");
    expect(commands.find((command) => command.type === "MOVE" && command.unitId === guard.id)).toBeUndefined();
  });
});

describe("AI strategy profiles", () => {
  it("Sabotage researches StarLinkedIn first and hires a virus for a known enemy cable", () => {
    const game = withStrategy(board(), "robots", "sabotage");
    addUnit(game, "robots", "workerBot", 12, 12);
    expect(play(game, "robots").find((command) => command.type === "RESEARCH")).toEqual({ type: "RESEARCH", branch: 1 });

    const second = withStrategy(board(), "robots", "sabotage");
    second.tech.robots[1] = 1;
    addUnit(second, "robots", "workerBot", 12, 12);
    expect(second.cables.some((cable) => cable.faction === "lorgoshki")).toBe(true);
    expect(play(second, "robots").some((command) => command.type === "HIRE" && command.kind === "virus")).toBe(true);
  });

  it("Counterintel researches the security service, Networking the Networking branch", () => {
    for (const [strategy, branch] of [["counterintel", 2], ["networking", 0]] as const) {
      const game = withStrategy(board("lorgoshki"), "lorgoshki", strategy);
      addUnit(game, "lorgoshki", "junior", 3, 3);
      expect(play(game, "lorgoshki").find((command) => command.type === "RESEARCH")).toEqual({ type: "RESEARCH", branch });
    }
  });

  it("Expansion heads for the startup, Onslaught for the enemy company", () => {
    const target = (strategy: StrategyId) => {
      const game = withStrategy(board(), "robots", strategy);
      game.bases.find((base) => base.id === "startup")!.x = 10;
      game.bases.find((base) => base.id === "startup")!.y = 12;
      const robot = addUnit(game, "robots", "workerBot", 6, 8);
      addUnit(game, "robots", "workerBot", 13, 12);
      const move = play(game, "robots").find((command) => command.type === "MOVE" && command.unitId === robot.id);
      expect(move?.type).toBe("MOVE");
      return move as Extract<PlayCommand, { type: "MOVE" }>;
    };
    const towardsStartup = target("expansion");
    expect(Math.max(Math.abs(towardsStartup.x - 10), Math.abs(towardsStartup.y - 12))).toBeLessThan(4);
    const towardsEnemy = target("onslaught");
    expect(Math.max(Math.abs(towardsEnemy.x - 2), Math.abs(towardsEnemy.y - 9))).toBeLessThan(4);
  });

  it("builds a bridge when water cuts every unit off from every goal", () => {
    const game = board();
    for (const tile of game.tiles) if (tile.x === 11) tile.terrain = "water";
    // Everything to win sits west of the river; the robots are east of it.
    game.bases = game.bases.filter((base) => base.owner !== "robots" || base.x > 11);
    game.bases.find((base) => base.id === "startup")!.x = 6;
    addUnit(game, "robots", "workerBot", 13, 12);
    const commands = play(game, "robots");
    expect(commands.some((command) => command.type === "BUILD_BRIDGE" && command.x === 11)).toBe(true);
  });
});

describe("AI strategies in whole games", () => {
  it("both factions play with strategies and switches, without rejected commands or violations", () => {
    let switches = 0;
    for (const [index, seat] of (["player", "bot", "player", "bot"] as const).entries()) {
      const result = playGame({ seed: `strategy-${index}`, size: 8, lorgoshkiSeat: seat, maxTurns: 40, strict: true });
      expect(result.rejected).toBe(0);
      expect(result.violations).toEqual([]);
      expect(result.strategies.lorgoshki.start).not.toBeNull();
      expect(result.strategies.robots.start).not.toBeNull();
      switches += result.strategies.lorgoshki.switches + result.strategies.robots.switches;
    }
    expect(switches).toBeGreaterThan(0);
  });
});

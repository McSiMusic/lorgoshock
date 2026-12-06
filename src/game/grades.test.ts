import { describe, expect, it } from "vitest";
import { centreStop } from "./testing/capture";
import { runAiTurn } from "./ai";
import { applyCommand } from "./engine";
import { playGame } from "./sim";
import { checkInvariants } from "./invariants";
import { UNIT_DEFINITIONS, XP_TO_PROMOTE, type Faction, type GameState, type Unit } from "./model";
import { canPromote, createGame, nextGrade, revealAround, revealForBot, xpToPromote } from "./rules";

/** Two units on open, explored ground away from companies: [player unit, bot unit]. */
function duel(faction: Faction = "lorgoshki", seed = "grades"): { game: GameState; mine: Unit; theirs: Unit } {
  const game = createGame(seed, 16, faction);
  for (const tile of game.tiles) Object.assign(tile, { terrain: "plain", poi: null, geese: false, explored: true });
  const [mine, theirs] = game.units;
  Object.assign(mine, { x: 6, y: 6 });
  Object.assign(theirs, { x: 7, y: 6 });
  revealAround(game);
  revealForBot(game);
  return { game, mine, theirs };
}

function ok(game: GameState, command: Parameters<typeof applyCommand>[1]): GameState {
  const result = applyCommand(game, command);
  if (!result.ok) throw new Error(result.error.en);
  return result.state;
}

describe("experience", () => {
  it("gives +1 XP for a kill", () => {
    const { game, mine, theirs } = duel();
    theirs.hp = 1;
    const after = ok(game, { type: "ATTACK", unitId: mine.id, x: theirs.x, y: theirs.y });
    expect(after.units.find((unit) => unit.id === mine.id)?.xp).toBe(1);
  });

  it("gives +1 XP to a defender whose counterattack kills the attacker", () => {
    const { game, mine, theirs } = duel();
    Object.assign(theirs, { kind: "workerBotV2", hp: 11 });
    mine.hp = 1;
    const after = ok(game, { type: "ATTACK", unitId: mine.id, x: theirs.x, y: theirs.y });
    expect(after.units.some((unit) => unit.id === mine.id)).toBe(false);
    expect(after.units.find((unit) => unit.id === theirs.id)?.xp).toBe(1);
  });

  it("gives no XP for damage that does not kill", () => {
    const { game, mine, theirs } = duel();
    const after = ok(game, { type: "ATTACK", unitId: mine.id, x: theirs.x, y: theirs.y });
    expect(after.units.every((unit) => unit.xp === 0)).toBe(true);
  });

  it("gives +1 XP for a completed takeover", () => {
    const { game, mine } = duel();
    const base = game.bases.find((entry) => entry.owner === null)!;
    Object.assign(mine, { x: base.x, y: base.y });
    base.capture = { unitId: mine.id, faction: mine.faction, readyTurn: game.turn };
    const after = ok(game, { type: "CAPTURE", baseId: base.id, unitId: mine.id, stop: centreStop(game, base) });
    expect(after.units.find((unit) => unit.id === mine.id)?.xp).toBe(1);
  });

  it("offers +1 XP as a coffee reward, except on the top grade", () => {
    const { game, mine } = duel();
    game.tiles[mine.y * game.size + mine.x].poi = "coffee";
    game.coffeeBreaks.push({ x: mine.x, y: mine.y, unitId: mine.id, readyTurn: game.turn });
    const after = ok(game, { type: "COFFEE", unitId: mine.id, reward: "experience" });
    const unit = after.units.find((entry) => entry.id === mine.id)!;
    expect(unit.xp).toBe(1);
    expect(unit.moved && unit.attacked).toBe(true);
    expect(after.tokens.lorgoshki).toBe(game.tokens.lorgoshki);

    mine.kind = "senior";
    mine.hp = UNIT_DEFINITIONS.senior.maxHp;
    expect(applyCommand(game, { type: "COFFEE", unitId: mine.id, reward: "experience" }).ok).toBe(false);
  });

  it("does not collect XP on the top grade", () => {
    const { game, mine, theirs } = duel();
    Object.assign(mine, { kind: "senior", hp: 15 });
    theirs.hp = 1;
    const after = ok(game, { type: "ATTACK", unitId: mine.id, x: theirs.x, y: theirs.y });
    expect(after.units.find((unit) => unit.id === mine.id)?.xp).toBe(0);
  });
});

describe("promotion", () => {
  it.each([
    ["lorgoshki", "junior", "middle", "senior"],
    ["robots", "workerBot", "workerBotV2", "workerBotV3"],
  ] as const)("promotes %s along the grade line with thresholds 2 and 3", (faction, first, second, third) => {
    const { game, mine } = duel(faction);
    expect(mine.kind).toBe(first);
    expect(XP_TO_PROMOTE).toEqual([2, 3]);
    expect(xpToPromote(mine)).toBe(2);
    expect(nextGrade(mine)).toBe(second);
    mine.xp = 1;
    expect(canPromote(game, mine)).toBe(false);
    expect(applyCommand(game, { type: "PROMOTE", unitId: mine.id }).ok).toBe(false);

    Object.assign(mine, { xp: 3, hp: 1 });
    let state = ok(game, { type: "PROMOTE", unitId: mine.id });
    let unit = state.units.find((entry) => entry.id === mine.id)!;
    expect(unit.kind).toBe(second);
    expect(unit.hp).toBe(UNIT_DEFINITIONS[second].maxHp);
    expect(unit.xp).toBe(1); // excess carries over
    expect(xpToPromote(unit)).toBe(3);

    unit.xp = 4;
    state = ok(state, { type: "PROMOTE", unitId: mine.id });
    unit = state.units.find((entry) => entry.id === mine.id)!;
    expect(unit.kind).toBe(third);
    expect(unit.hp).toBe(UNIT_DEFINITIONS[third].maxHp);
    expect(unit.xp).toBe(0); // the top grade keeps no XP
    expect(xpToPromote(unit)).toBeNull();
    const rejected = applyCommand(state, { type: "PROMOTE", unitId: mine.id });
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.error.en).toContain("top grade");
    expect(checkInvariants(state)).toEqual([]);
  });

  it("does not spend the unit's action and works right after an attack", () => {
    const { game, mine, theirs } = duel();
    mine.xp = 2;
    const promoted = ok(game, { type: "PROMOTE", unitId: mine.id });
    const fresh = promoted.units.find((unit) => unit.id === mine.id)!;
    expect(fresh.moved || fresh.attacked).toBe(false);

    const attacked = ok(game, { type: "ATTACK", unitId: mine.id, x: theirs.x, y: theirs.y });
    const afterAttack = ok(attacked, { type: "PROMOTE", unitId: mine.id });
    const unit = afterAttack.units.find((entry) => entry.id === mine.id)!;
    expect(unit.kind).toBe("middle");
    expect(unit.hp).toBe(UNIT_DEFINITIONS.middle.maxHp);
    expect(unit.attacked).toBe(true);
  });

  it("only the active side may promote its own units, and the log is bilingual", () => {
    const { game, mine, theirs } = duel();
    theirs.xp = 2;
    expect(applyCommand(game, { type: "PROMOTE", unitId: theirs.id }).ok).toBe(false);
    mine.xp = 2;
    const after = ok(game, { type: "PROMOTE", unitId: mine.id });
    expect(after.logs[0].ru).toContain("Мидл");
    expect(after.logs[0].en).toContain("Mid-level");
  });
});

describe("AI and grades", () => {
  /** Puts the bot side to move with one unit next to a player unit. */
  function botDuel() {
    const { game, mine, theirs } = duel("lorgoshki", "ai-grades");
    game.bases = game.bases.filter((base) => base.owner !== null);
    game.activeFaction = game.botFaction;
    game.tokens.robots = 0;
    return { game, player: mine, bot: theirs };
  }

  it("promotes a healthy unit before attacking", () => {
    const { game, bot } = botDuel();
    bot.xp = 2;
    const { commands, rejected } = runAiTurn(game, "robots");
    expect(rejected).toEqual([]);
    const promote = commands.findIndex((command) => command.type === "PROMOTE");
    const attack = commands.findIndex((command) => command.type === "ATTACK");
    expect(promote).toBeGreaterThanOrEqual(0);
    expect(attack).toBeGreaterThan(promote);
  });

  it("attacks first with a wounded unit, then promotes (the promotion heals)", () => {
    const { game, bot, player } = botDuel();
    Object.assign(bot, { xp: 2, hp: 5 });
    // A wounded target: attacking a healthy junior at 5 HP would be suicide (its counterattack is 5), and the AI knows it.
    player.hp = 4;
    const { commands, rejected, state } = runAiTurn(game, "robots");
    expect(rejected).toEqual([]);
    const promote = commands.findIndex((command) => command.type === "PROMOTE");
    const attack = commands.findIndex((command) => command.type === "ATTACK");
    expect(attack).toBeGreaterThanOrEqual(0);
    expect(promote).toBeGreaterThan(attack);
    const unit = state.units.find((entry) => entry.id === bot.id);
    if (unit) expect(unit.hp).toBe(UNIT_DEFINITIONS.workerBotV2.maxHp);
  });

  it.each(["lorgoshki", "robots"] as const)("%s AI researches its grade branch and hires the unlocked grade (not a virus without enemy cables)", (botFaction) => {
    const playerFaction = botFaction === "robots" ? "lorgoshki" : "robots";
    const game = createGame("ai-research", 16, playerFaction);
    game.activeFaction = botFaction;
    game.tokens[botFaction] = 40;
    // Onslaught hires the best grade (Expansion would take cheap v1 for captures).
    game.ai = { [botFaction]: { strategy: "onslaught", since: game.turn, threatTurns: 0, calmTurns: 0, switches: 0 } };
    game.tech[botFaction][0] = 1;
    // The research ladder takes the lowest level first: level the other branches (delivery, security / StarLinkedIn, social) too.
    game.tech[botFaction][1] = 1;
    game.tech[botFaction][2] = 1;
    const home = game.bases.find((base) => base.owner === botFaction)!;
    home.rank = 3;
    const unit = game.units.find((entry) => entry.faction === botFaction)!;
    unit.x = home.x === 0 ? 1 : home.x - 1;
    const first = runAiTurn(game, botFaction, { autoAcknowledgeProgress: true });
    expect(first.rejected).toEqual([]);
    expect(first.commands).toContainEqual({ type: "RESEARCH", branch: 0 });
    expect(first.state.tech[botFaction][0]).toBe(2);
    // Next turn: the unlocked grade is hired (the AI hires before it researches).
    const next = first.state;
    next.units = next.units.filter((entry) => entry.faction !== botFaction || entry.x !== home.x || entry.y !== home.y);
    next.tokens[botFaction] = 6;
    next.bases.find((base) => base.id === home.id)!.rank = 4; // no harvesting at the top level
    const second = runAiTurn(next, botFaction, { autoAcknowledgeProgress: true });
    expect(second.rejected).toEqual([]);
    const grade = botFaction === "robots" ? "workerBotV2" : "middle";
    expect(second.commands).toContainEqual({ type: "HIRE", baseId: home.id, kind: grade });
  });

  it("takes the XP coffee reward when it makes the visitor promotable", () => {
    const { game, bot, player } = botDuel();
    Object.assign(player, { x: 0, y: 0 });
    bot.xp = 1;
    game.tiles[bot.y * game.size + bot.x].poi = "coffee";
    game.coffeeBreaks.push({ x: bot.x, y: bot.y, unitId: bot.id, readyTurn: game.turn });
    const { commands, rejected } = runAiTurn(game, "robots");
    expect(rejected).toEqual([]);
    expect(commands).toContainEqual({ type: "COFFEE", unitId: bot.id, reward: "experience" });
    expect(commands).toContainEqual({ type: "PROMOTE", unitId: bot.id });
  });

  it("AI-vs-AI games use promotions and research without rejected commands", () => {
    let promotions = 0;
    let research = 0;
    for (const seed of ["grades-sim-a", "grades-sim-b", "grades-sim-c"]) {
      for (const lorgoshkiSeat of ["player", "bot"] as const) {
        const result = playGame({ seed, size: 8, lorgoshkiSeat, strict: true, maxTurns: 80 });
        expect(result.violations).toEqual([]);
        expect(result.rejected).toBe(0);
        promotions += Object.values(result.promotions).reduce((sum, count) => sum + (count ?? 0), 0);
        research += (result.actions.lorgoshki.RESEARCH ?? 0) + (result.actions.robots.RESEARCH ?? 0);
      }
    }
    expect(promotions).toBeGreaterThan(0);
    expect(research).toBeGreaterThan(0);
  });
});

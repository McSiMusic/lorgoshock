import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runAiTurn } from "./ai";
import { applyCommand } from "./engine";
import { checkInvariants } from "./invariants";
import type { GameState } from "./model";
import { playReplay } from "./replay";
import { renderMarkdown, summarize } from "./report";
import { createGame, healingAmount, isExplored } from "./rules";
import { savedGameSchema } from "./save";
import { playGame } from "./sim";
import { stateHash } from "./testing/hash";

function playerTurnEnded(seed: string, size = 16): GameState {
  const result = applyCommand(createGame(seed, size, "lorgoshki"), { type: "END_TURN" });
  if (!result.ok) throw new Error(result.error.en);
  return result.state;
}

describe("determinism guard", () => {
  it("uses no Math.random or Date.now in game logic", () => {
    const dir = join(process.cwd(), "src", "game");
    const files = [...readdirSync(dir), ...readdirSync(join(dir, "testing")).map((file) => `testing/${file}`)]
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"));
    for (const file of files) {
      const source = readFileSync(join(dir, file), "utf8");
      expect(source, file).not.toMatch(/Math\.random|Date\.now/);
    }
  });

  it("hashes states independently of key order", () => {
    expect(stateHash({ a: 1, b: [1, { c: 2, d: 3 }] })).toBe(stateHash({ b: [1, { d: 3, c: 2 }], a: 1 }));
    expect(stateHash({ a: 1 })).not.toBe(stateHash({ a: 2 }));
  });
});

describe("applyCommand", () => {
  it("returns a new state and leaves the input untouched", () => {
    const state = createGame("apply-pure", 8, "lorgoshki");
    const before = stateHash(state);
    const result = applyCommand(state, { type: "RESEARCH", branch: 0 });
    expect(result.ok).toBe(true);
    expect(stateHash(state)).toBe(before);
    if (result.ok) expect(result.state.tech.lorgoshki[0]).toBe(1);
  });

  it("rejects an invalid command with a bilingual reason and no partial change", () => {
    const state = createGame("apply-reject", 8, "lorgoshki");
    const before = stateHash(state);
    const result = applyCommand(state, { type: "MOVE", unitId: state.units[0].id, x: 7, y: 7 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.ru).toMatch(/переместиться/);
      expect(result.error.en).toMatch(/move/i);
    }
    expect(stateHash(state)).toBe(before);
  });

  it("acts for the active side and ends each side's turn in order", () => {
    const start = createGame("turn-order", 8, "robots");
    const playerUnit = start.units.find((unit) => unit.faction === "robots")!;
    const afterPlayer = applyCommand(start, { type: "END_TURN" });
    expect(afterPlayer.ok).toBe(true);
    if (!afterPlayer.ok) return;
    expect(afterPlayer.state.activeFaction).toBe("lorgoshki");
    expect(afterPlayer.state.turn).toBe(1);
    expect(afterPlayer.state.tokens.robots).toBe(start.tokens.robots + 2);
    // The bot is active now: the player's unit cannot be commanded.
    expect(applyCommand(afterPlayer.state, { type: "HEAL", unitId: playerUnit.id }).ok).toBe(false);
    const afterBot = applyCommand(afterPlayer.state, { type: "END_TURN" });
    expect(afterBot.ok).toBe(true);
    if (!afterBot.ok) return;
    expect(afterBot.state.activeFaction).toBe("robots");
    expect(afterBot.state.turn).toBe(2);
    expect(afterBot.state.tokens.lorgoshki).toBe(start.tokens.lorgoshki + 2);
    expect(afterBot.state.units.every((unit) => !unit.moved && !unit.attacked)).toBe(true);
  });

  it("heals a wounded unit that rested the whole turn, but not one that moved or is stunned", () => {
    const start = createGame("auto-rest", 8, "lorgoshki");
    const resting = start.units.find((unit) => unit.faction === "lorgoshki")!;
    resting.hp = 4;
    const expected = 4 + healingAmount(start, resting);
    const moved = structuredClone(resting);
    Object.assign(moved, { id: "moved-twin", x: resting.x === 0 ? 1 : resting.x - 1, hp: 4, moved: true });
    const stunned = { ...structuredClone(resting), id: "stunned-twin", x: resting.x === 7 ? 6 : resting.x + 1, hp: 4, moved: true, attacked: true, stun: "stunned" as const };
    start.units.push(moved, stunned);
    const result = applyCommand(start, { type: "END_TURN" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const after = (id: string) => result.state.units.find((unit) => unit.id === id)!.hp;
    expect(after(resting.id)).toBe(expected);
    expect(after("moved-twin")).toBe(4);
    expect(after("stunned-twin")).toBe(4);
    expect(result.state.logs.some((entry) => /rested/.test(entry.en))).toBe(true);
  });

  it("rejects commands after the game is over", () => {
    const state = createGame("finished", 8, "lorgoshki");
    state.status = "won";
    expect(applyCommand(state, { type: "END_TURN" }).ok).toBe(false);
  });
});

describe("invariants", () => {
  it("accept a fresh game and flag broken states", () => {
    const state = createGame("invariants", 16, "lorgoshki");
    expect(checkInvariants(state, { roundTrip: true })).toEqual([]);
    state.units[0].hp = 0;
    state.tokens.robots = -1;
    state.units[1].x = state.units[0].x;
    state.units[1].y = state.units[0].y;
    const issues = checkInvariants(state).join("\n");
    expect(issues).toMatch(/hp 0/);
    expect(issues).toMatch(/robots tokens/);
    expect(issues).toMatch(/two units/);
  });
});

describe("fog of war for the AI", () => {
  it("initializes and migrates the bot's own exploration map", () => {
    const state = createGame("bot-fog", 16, "lorgoshki");
    expect(state.botExplored).toHaveLength(256);
    const botHome = state.bases.find((base) => base.owner === state.botFaction)!;
    expect(isExplored(state, state.botFaction, botHome)).toBe(true);
    const playerHome = state.bases.find((base) => base.owner === state.playerFaction)!;
    expect(isExplored(state, state.botFaction, playerHome)).toBe(false);
    const { botExplored: _omitted, ...legacy } = JSON.parse(JSON.stringify(state)) as GameState;
    expect(savedGameSchema.parse(legacy).botExplored).toBe(state.botExplored);
  });

  it("does not let enemy units on tiles the bot has not explored influence its decisions", () => {
    const state = playerTurnEnded("fog-leak");
    const enemy = state.units.find((unit) => unit.faction === state.playerFaction)!;
    expect(isExplored(state, state.botFaction, enemy)).toBe(false);
    const hidden = state.tiles.find((tile) => tile.terrain !== "water" && !isExplored(state, state.botFaction, tile)
      && !state.units.some((unit) => unit.x === tile.x && unit.y === tile.y)
      && !state.bases.some((base) => base.x === tile.x && base.y === tile.y) && (tile.x !== enemy.x || tile.y !== enemy.y))!;
    const moved = structuredClone(state);
    Object.assign(moved.units.find((unit) => unit.id === enemy.id)!, { x: hidden.x, y: hidden.y });
    const original = runAiTurn(state, state.botFaction);
    const shifted = runAiTurn(moved, moved.botFaction);
    expect(original.commands.length).toBeGreaterThan(0);
    expect(shifted.commands).toEqual(original.commands);
  });

  it("only moves the AI onto tiles its faction has explored", () => {
    const state = playerTurnEnded("fog-moves");
    const { commands } = runAiTurn(state, state.botFaction);
    for (const command of commands) {
      if (command.type === "MOVE") expect(isExplored(state, state.botFaction, command)).toBe(true);
    }
  });
});

describe("replays and simulation", () => {
  it.each([
    { seed: "sim-a", size: 8, lorgoshkiSeat: "player" as const },
    { seed: "sim-b", size: 8, lorgoshkiSeat: "bot" as const },
    { seed: "sim-c", size: 16, lorgoshkiSeat: "player" as const },
    { seed: "sim-d", size: 16, lorgoshkiSeat: "bot" as const },
  ])("plays $seed ($size, Lorgoshki as $lorgoshkiSeat) AI vs AI with no invariant violations or rejected AI commands", (options) => {
    const first = playGame({ ...options, strict: true, record: true });
    expect(first.violations).toEqual([]);
    expect(first.rejected).toBe(0);
    expect(first.turns).toBeGreaterThan(1);
    const second = playGame({ ...options, strict: true });
    expect({ ...second, ms: 0 }).toEqual({ ...first, ms: 0, replay: undefined });

    const replayed = playReplay(first.replay!, { invariants: true });
    expect(replayed.errors).toEqual([]);
    expect(replayed.violations).toEqual([]);
    expect(replayed.state.status).not.toBe("running");
    expect(playReplay(first.replay!).hashes).toEqual(replayed.hashes);
  }, 60_000);
});

describe("balance report", () => {
  it("summarizes games, checks thresholds and compares with a previous report", () => {
    const results = ["r-1", "r-2"].flatMap((seed) => (["player", "bot"] as const).map((lorgoshkiSeat) => playGame({ seed, size: 8, lorgoshkiSeat })));
    const summary = summarize(results, { games: 4 });
    expect(summary.games).toBe(4);
    const size = summary.sizes["8"];
    expect(size.wins.lorgoshki + size.wins.robots + size.draws).toBe(4);
    expect(summary.thresholds.some((check) => check.check.includes("winrate"))).toBe(true);
    const markdown = renderMarkdown(summary, summary);
    for (const heading of ["## Win rates", "## Compared with the previous report", "## Units", "## Thresholds", "## Invariant violations"]) {
      expect(markdown).toContain(heading);
    }
    expect(JSON.parse(JSON.stringify(summary))).toEqual(summary);
  }, 60_000);
});

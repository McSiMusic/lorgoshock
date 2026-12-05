import { describe, expect, it } from "vitest";
import { centreStop } from "./testing/capture";
import { runAiTurn } from "./ai";
import { applyCommand } from "./engine";
import { checkInvariants } from "./invariants";
import { UNIT_DEFINITIONS, type Base, type Faction, type GameState, type Unit, type UnitKind } from "./model";
import { buildCables, createGame, damage, isUnitUnlocked, revealAround, revealForBot, strikeHits, strikePreview } from "./rules";
import { savedGameSchema } from "./save";
import { claimCityTerritory } from "./territory";

/**
 * A flat, fully explored 16×16 board. Lorgoshki cities: home (2,2), l2 (2,9). Robot cities: home (13,13), r2 (9,4).
 * The Lorgoshki unit stands at (6,4), the robot unit at (13,9). Robots have Social networks 2.
 */
function board(playerFaction: Faction = "lorgoshki"): { game: GameState; lorgo: Unit; robot: Unit } {
  const game = createGame("social", 16, playerFaction);
  for (const tile of game.tiles) {
    Object.assign(tile, { terrain: "plain", poi: null, poiClaimed: false, geese: false, explored: true });
    delete tile.bridge;
  }
  const template = game.bases[0];
  const city = (id: string, x: number, y: number, owner: Faction | null): Base => ({ ...template, id, x, y, owner, rank: 1, progress: 0, resourceRange: 3, name: { ...template.name } });
  const lorgoHome = playerFaction === "lorgoshki" ? "home-player" : "home-bot";
  const robotHome = playerFaction === "lorgoshki" ? "home-bot" : "home-player";
  game.bases = [city(lorgoHome, 2, 2, "lorgoshki"), city("l2", 2, 9, "lorgoshki"), city(robotHome, 13, 13, "robots"), city("r2", 9, 4, "robots")];
  for (const tile of game.tiles) delete tile.territoryBaseId;
  for (const base of game.bases) claimCityTerritory(game, base);
  const lorgo = game.units.find((unit) => unit.faction === "lorgoshki")!;
  const robot = game.units.find((unit) => unit.faction === "robots")!;
  Object.assign(lorgo, { x: 6, y: 4, homeBaseId: lorgoHome });
  Object.assign(robot, { x: 13, y: 9, homeBaseId: robotHome });
  game.activeFaction = "robots";
  game.tokens = { lorgoshki: 30, robots: 30 };
  game.tech.robots = [0, 0, 2];
  game.botExplored = "1".repeat(game.size * game.size);
  buildCables(game);
  revealAround(game);
  revealForBot(game);
  return { game, lorgo, robot };
}

function addUnit(game: GameState, faction: Faction, kind: UnitKind, x: number, y: number): Unit {
  const unit: Unit = {
    id: `${faction}-${kind}-test-${game.units.length}`, name: { ru: "Тест", en: "Test" }, gender: "female", x, y, faction, kind,
    homeBaseId: null, hp: UNIT_DEFINITIONS[kind].maxHp, xp: 0, moved: false, attacked: false,
  };
  game.units.push(unit);
  return unit;
}

function ok(game: GameState, command: Parameters<typeof applyCommand>[1]): GameState {
  const result = applyCommand(game, command);
  if (!result.ok) throw new Error(result.error.en);
  return result.state;
}

const rejected = (game: GameState, command: Parameters<typeof applyCommand>[1]) => !applyCommand(game, command).ok;
const unit = (game: GameState, id: string) => game.units.find((entry) => entry.id === id)!;

describe("Social networks", () => {
  it("unlock the chatbot at level 1 and the framework at level 2; neither has grades", () => {
    const { game } = board();
    game.tech.robots = [0, 0, 0];
    expect(isUnitUnlocked(game, "robots", "chatbot")).toBe(false);
    game.tech.robots = [0, 0, 1];
    expect(isUnitUnlocked(game, "robots", "chatbot")).toBe(true);
    expect(isUnitUnlocked(game, "robots", "framework")).toBe(false);
    game.tech.robots = [0, 0, 2];
    expect(isUnitUnlocked(game, "robots", "framework")).toBe(true);
    expect(isUnitUnlocked(game, "lorgoshki", "chatbot")).toBe(false);
    const hired = ok(game, { type: "HIRE", baseId: "r2", kind: "framework" });
    expect(hired.units.find((entry) => entry.kind === "framework")).toMatchObject({ xp: 0, faction: "robots" });
  });
});

describe("chatbot stun", () => {
  it("deals no damage, makes the target skip its next turn, and the target can't be stunned again the turn after", () => {
    const { game, lorgo } = board();
    const chatbot = addUnit(game, "robots", "chatbot", lorgo.x + 2, lorgo.y);
    const hp = lorgo.hp;
    let state = ok(game, { type: "ATTACK", unitId: chatbot.id, x: lorgo.x, y: lorgo.y });
    expect(unit(state, lorgo.id)).toMatchObject({ hp, stun: "stunned" });
    expect(unit(state, chatbot.id)).toMatchObject({ attacked: true });
    expect(checkInvariants(state)).toEqual([]);

    // The Lorgoshki turn: the stunned unit can't act.
    state = ok(state, { type: "END_TURN" });
    expect(state.activeFaction).toBe("lorgoshki");
    expect(unit(state, lorgo.id)).toMatchObject({ moved: true, attacked: true, stun: "stunned" });
    expect(rejected(state, { type: "MOVE", unitId: lorgo.id, x: lorgo.x - 1, y: lorgo.y })).toBe(true);
    expect(rejected(state, { type: "HEAL", unitId: lorgo.id })).toBe(true);
    expect(checkInvariants(state)).toEqual([]);

    // Its turn is over: it recovers and is immune for a turn.
    state = ok(state, { type: "END_TURN" });
    expect(unit(state, lorgo.id).stun).toBe("recovering");
    expect(rejected(state, { type: "ATTACK", unitId: chatbot.id, x: lorgo.x, y: lorgo.y })).toBe(true);

    state = ok(state, { type: "END_TURN" });
    expect(unit(state, lorgo.id)).toMatchObject({ moved: false, attacked: false });
    state = ok(state, { type: "MOVE", unitId: lorgo.id, x: lorgo.x + 1, y: lorgo.y });
    state = ok(state, { type: "END_TURN" });
    expect(unit(state, lorgo.id).stun).toBeUndefined();
    expect(applyCommand(state, { type: "ATTACK", unitId: chatbot.id, x: lorgo.x + 1, y: lorgo.y }).ok).toBe(true);
  });

  it("reaches 2 tiles, not 3", () => {
    const { game, lorgo } = board();
    const chatbot = addUnit(game, "robots", "chatbot", lorgo.x + 3, lorgo.y);
    expect(rejected(game, { type: "ATTACK", unitId: chatbot.id, x: lorgo.x, y: lorgo.y })).toBe(true);
  });

  it("a stunned unit does not counterattack, and neither does a chatbot", () => {
    const { game, lorgo } = board();
    const chatbot = addUnit(game, "robots", "chatbot", lorgo.x + 1, lorgo.y);
    const bot = addUnit(game, "robots", "workerBot", lorgo.x, lorgo.y + 1);
    let state = ok(game, { type: "ATTACK", unitId: chatbot.id, x: lorgo.x, y: lorgo.y });
    state = ok(state, { type: "ATTACK", unitId: bot.id, x: lorgo.x, y: lorgo.y });
    expect(unit(state, bot.id).hp).toBe(UNIT_DEFINITIONS.workerBot.maxHp);

    const { game: second, lorgo: attacker } = board();
    second.activeFaction = "lorgoshki";
    const target = addUnit(second, "robots", "chatbot", attacker.x + 1, attacker.y);
    const after = ok(second, { type: "ATTACK", unitId: attacker.id, x: target.x, y: target.y });
    expect(unit(after, attacker.id).hp).toBe(attacker.hp);
  });

  it("keeps a takeover in progress: it can be confirmed a turn later", () => {
    const { game, lorgo } = board();
    const r2 = game.bases.find((entry) => entry.id === "r2")!;
    Object.assign(lorgo, { x: r2.x, y: r2.y });
    r2.capture = { unitId: lorgo.id, faction: "lorgoshki", readyTurn: game.turn + 1 };
    const chatbot = addUnit(game, "robots", "chatbot", r2.x + 2, r2.y);
    let state = ok(game, { type: "ATTACK", unitId: chatbot.id, x: r2.x, y: r2.y });
    state = ok(state, { type: "END_TURN" });
    expect(rejected(state, { type: "CAPTURE", baseId: "r2", unitId: lorgo.id })).toBe(true);
    expect(state.bases.find((entry) => entry.id === "r2")!.capture?.unitId).toBe(lorgo.id);
    state = ok(state, { type: "END_TURN" });
    state = ok(state, { type: "END_TURN" });
    state = ok(state, { type: "CAPTURE", baseId: "r2", unitId: lorgo.id, stop: centreStop(state, "r2") });
    expect(state.bases.find((entry) => entry.id === "r2")!.owner).toBe("lorgoshki");
  });

  it("when the Robots are the player, the stunned AI unit skips the bot's turn without rejected commands", () => {
    const { game, lorgo } = board("robots");
    const chatbot = addUnit(game, "robots", "chatbot", lorgo.x + 2, lorgo.y);
    addUnit(game, "robots", "workerBot", lorgo.x + 1, lorgo.y);
    let state = ok(game, { type: "ATTACK", unitId: chatbot.id, x: lorgo.x, y: lorgo.y });
    state = ok(state, { type: "END_TURN" });
    expect(state.activeFaction).toBe("lorgoshki");
    const { commands, rejected: refused } = runAiTurn(state, "lorgoshki", { autoAcknowledgeProgress: true });
    expect(refused).toEqual([]);
    expect(commands.some((command) => "unitId" in command && command.unitId === lorgo.id
      && ["MOVE", "ATTACK", "HEAL", "THROW"].includes(command.type))).toBe(false);
    state = ok(state, { type: "END_TURN" });
    expect(unit(state, lorgo.id)).toMatchObject({ stun: "recovering", moved: false, attacked: false });
  });
});

describe("framework strike", () => {
  it("hits every enemy in 3×3: full damage in the centre, half (at least 1) on the ring, −1 XP; own units are safe; no counterattack", () => {
    const { game, lorgo, robot } = board();
    lorgo.xp = 1;
    const ring = addUnit(game, "lorgoshki", "middle", lorgo.x, lorgo.y + 1);
    Object.assign(robot, { x: lorgo.x - 1, y: lorgo.y });
    const framework = addUnit(game, "robots", "framework", lorgo.x + 3, lorgo.y);
    const center = damage(framework, lorgo, game);
    const edge = Math.max(1, Math.floor(damage(framework, ring, game) / 2));
    const state = ok(game, { type: "ATTACK", unitId: framework.id, x: lorgo.x, y: lorgo.y });
    const hitLorgo = state.units.find((entry) => entry.id === lorgo.id);
    if (hitLorgo) expect(hitLorgo).toMatchObject({ hp: lorgo.hp - center, xp: 0 });
    else expect(center).toBeGreaterThanOrEqual(lorgo.hp);
    expect(unit(state, ring.id)).toMatchObject({ hp: ring.hp - edge, xp: 0, kind: "middle" });
    expect(edge).toBeLessThan(damage(framework, ring, game) + 1);
    expect(unit(state, robot.id).hp).toBe(robot.hp);
    expect(unit(state, framework.id)).toMatchObject({ hp: UNIT_DEFINITIONS.framework.maxHp, attacked: true, moved: true });
    expect(checkInvariants(state)).toEqual([]);
  });

  it("can hit an empty tile or the fog (and whoever hides there), but nothing beyond 3 tiles or its own tile", () => {
    const { game, lorgo } = board();
    const framework = addUnit(game, "robots", "framework", lorgo.x + 3, lorgo.y);
    expect(rejected(game, { type: "ATTACK", unitId: framework.id, x: lorgo.x - 1, y: lorgo.y })).toBe(true);
    expect(rejected(game, { type: "ATTACK", unitId: framework.id, x: framework.x, y: framework.y })).toBe(true);
    expect(applyCommand(game, { type: "ATTACK", unitId: framework.id, x: framework.x, y: framework.y + 2 }).ok).toBe(true);

    // The robots have not explored the target area: the preview shows nobody, the strike still lands.
    const explored = game.botExplored!.split("");
    for (let y = 0; y < game.size; y++) for (let x = 0; x < 8; x++) explored[y * game.size + x] = "0";
    game.botExplored = explored.join("");
    expect(strikePreview(game, framework, lorgo)).toEqual([]);
    expect(strikeHits(game, framework, lorgo).map((hit) => hit.unit.id)).toEqual([lorgo.id]);
    const state = ok(game, { type: "ATTACK", unitId: framework.id, x: lorgo.x, y: lorgo.y });
    expect(state.units.find((entry) => entry.id === lorgo.id)?.hp ?? 0).toBeLessThan(lorgo.hp);
  });

  it("counts as fogged only the enemies the player cannot see", () => {
    const { game, lorgo } = board("robots");
    const hidden = addUnit(game, "lorgoshki", "junior", lorgo.x - 1, lorgo.y);
    const framework = addUnit(game, "robots", "framework", lorgo.x + 3, lorgo.y);
    const strikeLine = (state: GameState) => state.logs.find((entry) => entry.en.includes("ships a new version"))!.en;
    expect(strikeLine(ok(game, { type: "ATTACK", unitId: framework.id, x: lorgo.x, y: lorgo.y }))).toMatch(/2 hit\. /);
    game.tiles[hidden.y * game.size + hidden.x].explored = false;
    expect(strikeLine(ok(game, { type: "ATTACK", unitId: framework.id, x: lorgo.x, y: lorgo.y }))).toContain("2 hit (1 in the fog)");
  });
});

describe("saving and the AI", () => {
  it("round-trips the new units and the stun state", () => {
    const { game, lorgo } = board();
    addUnit(game, "robots", "chatbot", 10, 10);
    addUnit(game, "robots", "framework", 11, 10);
    lorgo.stun = "recovering";
    // Saves are taken on the player's turn.
    game.activeFaction = game.playerFaction;
    const restored = savedGameSchema.parse(JSON.parse(JSON.stringify(game)));
    expect(restored.units.find((entry) => entry.id === lorgo.id)?.stun).toBe("recovering");
    expect(restored.units.filter((entry) => entry.kind === "chatbot" || entry.kind === "framework")).toHaveLength(2);
  });

  it("Robots hire a framework and a chatbot once enemies are in sight, then stun and strike with them", () => {
    const { game, lorgo } = board();
    Object.assign(lorgo, { x: 10, y: 7 });
    addUnit(game, "lorgoshki", "junior", 9, 8);
    // Rovers come first; with one already out the next hires are the framework and the chatbot.
    addUnit(game, "robots", "rover", 14, 2);
    revealForBot(game);
    const hires = runAiTurn(game, "robots", { autoAcknowledgeProgress: true }).commands.filter((command) => command.type === "HIRE");
    expect(hires.map((command) => command.type === "HIRE" && command.kind)).toEqual(expect.arrayContaining(["framework", "chatbot"]));

    const { game: second, lorgo: target } = board();
    const chatbot = addUnit(second, "robots", "chatbot", target.x + 2, target.y);
    const framework = addUnit(second, "robots", "framework", target.x, target.y + 3);
    const { commands, rejected: refused } = runAiTurn(second, "robots", { autoAcknowledgeProgress: true });
    expect(refused).toEqual([]);
    expect(commands).toContainEqual({ type: "ATTACK", unitId: chatbot.id, x: target.x, y: target.y });
    expect(commands.some((command) => command.type === "ATTACK" && command.unitId === framework.id)).toBe(true);
  });
});

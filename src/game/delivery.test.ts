import { describe, expect, it } from "vitest";
import { centreStop } from "./testing/capture";
import { runAiTurn } from "./ai";
import { applyCommand } from "./engine";
import { checkInvariants } from "./invariants";
import { COFFEE_THROW_DAMAGE, UNIT_DEFINITIONS, type Base, type Faction, type GameState, type Unit, type UnitKind } from "./model";
import { buildCables, cityCapacity, cityIncome, createGame, isUnitUnlocked, revealAround, revealForBot, throwTargets } from "./rules";
import { savedGameSchema } from "./save";
import { claimCityTerritory } from "./territory";

/**
 * A flat, fully explored 16×16 board. Lorgoshki cities: home (2,2), l2 (2,9). Robot cities: home (13,13), r2 (9,4).
 * The Lorgoshki unit stands at (6,4), the robot unit at (13,9).
 */
function board(playerFaction: Faction = "lorgoshki"): { game: GameState; lorgo: Unit; robot: Unit } {
  const game = createGame("delivery", 16, playerFaction);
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
  game.activeFaction = "lorgoshki";
  game.tokens = { lorgoshki: 30, robots: 30 };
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

/** Ends the Lorgoshki turn and the robots' turn (the order arrives at the start of the next Lorgoshki turn). */
function nextLorgoshkiTurn(game: GameState): GameState {
  let state = ok(game, { type: "END_TURN" });
  if (state.activeFaction !== "lorgoshki") state = ok(state, { type: "END_TURN" });
  return state;
}

const unit = (game: GameState, id: string) => game.units.find((entry) => entry.id === id)!;
const base = (game: GameState, id: string) => game.bases.find((entry) => entry.id === id)!;

describe("ordering a courier", () => {
  it("costs tokens but not the unit's action; items are locked behind Delivery; one order at a time", () => {
    const { game, lorgo } = board();
    expect(applyCommand(game, { type: "ORDER", unitId: lorgo.id, item: "usb" }).ok).toBe(false);
    const ordered = ok(game, { type: "ORDER", unitId: lorgo.id, item: "icedCoffee" });
    expect(ordered.tokens.lorgoshki).toBe(27);
    expect(unit(ordered, lorgo.id)).toMatchObject({ moved: false, attacked: false });
    expect(ordered.deliveries).toEqual([{ id: 1, unitId: lorgo.id, item: "icedCoffee", cost: 3, arriveTurn: game.turn + 1 }]);
    expect(applyCommand(ordered, { type: "ORDER", unitId: lorgo.id, item: "icedCoffee" }).ok).toBe(false);
    expect(checkInvariants(ordered)).toEqual([]);

    game.tech.lorgoshki[1] = 3;
    for (const item of ["usb", "capacityCut", "medkit"] as const) expect(applyCommand(game, { type: "ORDER", unitId: lorgo.id, item }).ok).toBe(true);
    game.tokens.lorgoshki = 2;
    expect(applyCommand(game, { type: "ORDER", unitId: lorgo.id, item: "icedCoffee" }).ok).toBe(false);
  });

  it("is a Lorgoshki thing: robots cannot order, and a unit with an item in hand can only order a med kit", () => {
    const { game, lorgo, robot } = board("robots");
    game.activeFaction = "robots";
    expect(applyCommand(game, { type: "ORDER", unitId: robot.id, item: "icedCoffee" }).ok).toBe(false);
    game.activeFaction = "lorgoshki";
    game.tech.lorgoshki[1] = 3;
    lorgo.item = "icedCoffee";
    expect(applyCommand(game, { type: "ORDER", unitId: lorgo.id, item: "usb" }).ok).toBe(false);
    expect(applyCommand(game, { type: "ORDER", unitId: lorgo.id, item: "medkit" }).ok).toBe(true);
  });
});

describe("delivery arrival", () => {
  it("arrives at the start of the next turn; a med kit heals half the health without spending the action", () => {
    const { game, lorgo } = board();
    game.tech.lorgoshki[1] = 3;
    lorgo.hp = 1;
    const ordered = ok(game, { type: "ORDER", unitId: lorgo.id, item: "medkit" });
    // The unit acted this turn, so it does not also rest-heal at the end of it: only the med kit heals.
    unit(ordered, lorgo.id).moved = true;
    const arrived = nextLorgoshkiTurn(ordered);
    expect(arrived.deliveries).toEqual([]);
    expect(unit(arrived, lorgo.id)).toMatchObject({ hp: 1 + Math.ceil(UNIT_DEFINITIONS.junior.maxHp / 2), moved: false, attacked: false });
    expect(checkInvariants(arrived)).toEqual([]);
  });

  it("is ruined by an enemy rover within 2 tiles (tokens are lost), but not by one 3 tiles away", () => {
    const { game, lorgo } = board();
    const rover = addUnit(game, "robots", "rover", lorgo.x + 3, lorgo.y);
    const safe = nextLorgoshkiTurn(ok(game, { type: "ORDER", unitId: lorgo.id, item: "icedCoffee" }));
    expect(unit(safe, lorgo.id).item).toBe("icedCoffee");

    rover.x = lorgo.x + 2;
    const ordered = ok(game, { type: "ORDER", unitId: lorgo.id, item: "icedCoffee" });
    const ruined = nextLorgoshkiTurn(ordered);
    expect(unit(ruined, lorgo.id).item).toBeUndefined();
    expect(ruined.deliveries).toEqual([]);
    expect(ruined.logs.some((log) => log.en.startsWith("Delivery failed"))).toBe(true);
  });

  it("is cancelled when the recipient is gone", () => {
    const { game, lorgo } = board();
    const ordered = ok(game, { type: "ORDER", unitId: lorgo.id, item: "icedCoffee" });
    ordered.units = ordered.units.filter((entry) => entry.id !== lorgo.id);
    ordered.deliveries = [];
    expect(nextLorgoshkiTurn(ordered).deliveries).toEqual([]);
  });
});

describe("throwing", () => {
  it("iced coffee: 4 damage to a visible enemy within 3, no counterattack, spends the attack", () => {
    const { game, lorgo } = board();
    lorgo.item = "icedCoffee";
    const target = addUnit(game, "robots", "workerBot", lorgo.x + 3, lorgo.y + 1);
    addUnit(game, "robots", "workerBot", lorgo.x + 4, lorgo.y);
    expect(throwTargets(game, lorgo)).toEqual([{ x: target.x, y: target.y }]);
    const thrown = ok(game, { type: "THROW", unitId: lorgo.id, x: target.x, y: target.y });
    expect(unit(thrown, target.id).hp).toBe(UNIT_DEFINITIONS.workerBot.maxHp - COFFEE_THROW_DAMAGE);
    expect(unit(thrown, lorgo.id)).toMatchObject({ hp: UNIT_DEFINITIONS.junior.maxHp, attacked: true, moved: true });
    expect(unit(thrown, lorgo.id).item).toBeUndefined();
    expect(applyCommand(thrown, { type: "THROW", unitId: lorgo.id, x: target.x, y: target.y }).ok).toBe(false);
  });

  it("iced coffee can be thrown after moving, and a kill gives experience", () => {
    const { game, lorgo } = board();
    lorgo.item = "icedCoffee";
    const target = addUnit(game, "robots", "workerBot", lorgo.x + 4, lorgo.y);
    target.hp = 2;
    const moved = ok(game, { type: "MOVE", unitId: lorgo.id, x: lorgo.x + 1, y: lorgo.y });
    const thrown = ok(moved, { type: "THROW", unitId: lorgo.id, x: target.x, y: target.y });
    expect(thrown.units.some((entry) => entry.id === target.id)).toBe(false);
    expect(unit(thrown, lorgo.id).xp).toBe(1);
  });

  it("a USB stick halves a company's income for 3 of its turns (not stacking with a cable) and REBOOT clears it early", () => {
    const { game, lorgo } = board();
    lorgo.item = "usb";
    const r2 = base(game, "r2");
    expect(throwTargets(game, lorgo)).toEqual([{ x: r2.x, y: r2.y }]);
    const thrown = ok(game, { type: "THROW", unitId: lorgo.id, x: r2.x, y: r2.y });
    expect(base(thrown, "r2").usb).toEqual({ faction: "lorgoshki", turnsLeft: 3 });
    expect(cityIncome(thrown, base(thrown, "r2"))).toBe(1);
    // A cable cut on top does not add up.
    for (const cable of thrown.cables) if (cable.faction === "robots") cable.infected = { faction: "lorgoshki", turn: 1 };
    expect(cityIncome(thrown, base(thrown, "r2"))).toBe(1);
    for (const cable of thrown.cables) delete cable.infected;

    // Three robot turns of income are cut, then it wears off.
    let state = thrown;
    const before = state.tokens.robots;
    for (let turn = 0; turn < 3; turn++) state = nextLorgoshkiTurn(state);
    expect(base(state, "r2").usb).toBeUndefined();
    expect(state.tokens.robots - before).toBe(3 * (1 + 2));
    expect(checkInvariants(state)).toEqual([]);

    // Early removal: a robot on the company tile reboots it.
    const robotTurn = ok(thrown, { type: "END_TURN" });
    const fixer = addUnit(robotTurn, "robots", "workerBot", r2.x, r2.y);
    const rebooted = ok(robotTurn, { type: "REBOOT", unitId: fixer.id });
    expect(base(rebooted, "r2").usb).toBeUndefined();
    expect(unit(rebooted, fixer.id).attacked).toBe(true);
  });

  it("a capacity cut lowers capacity by 1, blocks hiring in a full company, is renewed by a second throw and dropped on capture", () => {
    const { game, lorgo } = board();
    const r2 = base(game, "r2");
    addUnit(game, "robots", "workerBot", 12, 4).homeBaseId = "r2";
    lorgo.item = "capacityCut";
    const thrown = ok(game, { type: "THROW", unitId: lorgo.id, x: r2.x, y: r2.y });
    expect(cityCapacity(base(thrown, "r2"))).toBe(1);
    const robotTurn = ok(thrown, { type: "END_TURN" });
    robotTurn.tokens.robots = 10;
    expect(applyCommand(robotTurn, { type: "HIRE", baseId: "r2", kind: "workerBot" }).ok).toBe(false);
    expect(checkInvariants(robotTurn)).toEqual([]);

    const next = nextLorgoshkiTurn(thrown);
    expect(base(next, "r2").capacityCut?.turnsLeft).toBe(2);
    unit(next, lorgo.id).item = "capacityCut";
    Object.assign(unit(next, lorgo.id), { moved: false, attacked: false });
    expect(base(ok(next, { type: "THROW", unitId: lorgo.id, x: r2.x, y: r2.y }), "r2").capacityCut?.turnsLeft).toBe(3);

    // Capture: the company changes hands without the effect.
    const capturing = structuredClone(thrown);
    const taker = unit(capturing, lorgo.id);
    Object.assign(taker, { x: r2.x, y: r2.y });
    base(capturing, "r2").capture = { unitId: taker.id, faction: "lorgoshki", readyTurn: capturing.turn };
    Object.assign(taker, { moved: false, attacked: false });
    capturing.units = capturing.units.filter((entry) => entry.homeBaseId !== "r2");
    const captured = ok(capturing, { type: "CAPTURE", baseId: "r2", unitId: taker.id, stop: centreStop(capturing, "r2") });
    expect(base(captured, "r2").owner).toBe("lorgoshki");
    expect(base(captured, "r2").capacityCut).toBeUndefined();
  });

  it("only targets enemy companies on explored tiles within 3", () => {
    const { game, lorgo } = board();
    lorgo.item = "usb";
    Object.assign(lorgo, { x: 5, y: 4 });
    expect(throwTargets(game, lorgo)).toEqual([]);
    expect(applyCommand(game, { type: "THROW", unitId: lorgo.id, x: 9, y: 4 }).ok).toBe(false);
  });
});

describe("rover", () => {
  it("is hired right away, with no technology or company level, and has no grades", () => {
    const { game } = board("robots");
    expect(isUnitUnlocked(game, "robots", "rover")).toBe(true);
    game.activeFaction = "robots";
    const hired = ok(game, { type: "HIRE", baseId: "r2", kind: "rover" });
    const rover = hired.units.find((entry) => entry.kind === "rover")!;
    expect(rover).toMatchObject({ hp: 14, xp: 0, faction: "robots" });
    expect(checkInvariants(hired)).toEqual([]);
  });
});

describe("the Robots hear about orders", () => {
  it("logs a Lorgoshki order for the Robots player without naming the item; a hidden recipient stays anonymous", () => {
    const { game, lorgo } = board("robots");
    lorgo.name = { ru: "Аня", en: "Anya" };
    lorgo.gender = "female";
    const seen = ok(game, { type: "ORDER", unitId: lorgo.id, item: "icedCoffee" });
    expect(seen.logs[0].ru).toContain("Аня что-то заказала");
    expect(seen.logs[0].en).toContain("Anya ordered something");
    expect(seen.logs[0].en).not.toMatch(/coffee|latte/i);

    const { game: fog, lorgo: hidden } = board("robots");
    hidden.name = { ru: "Аня", en: "Anya" };
    for (const tile of fog.tiles) Object.assign(tile, { visible: false, explored: false });
    const unseen = ok(fog, { type: "ORDER", unitId: hidden.id, item: "icedCoffee" });
    expect(unseen.logs[0].en).toContain("The Lorgoshki ordered something");
    expect(unseen.logs[0].en).not.toContain("Anya");
    expect(checkInvariants(unseen)).toEqual([]);
  });

  it("a robot rover heads for a seen enemy who is waiting for a courier", () => {
    const { game, lorgo, robot } = board("lorgoshki");
    game.activeFaction = "robots";
    game.tokens.robots = 0;
    robot.hp = 1; // keep the worker out of the way: it only retreats
    const rover = addUnit(game, "robots", "rover", 11, 8);
    const waiting = addUnit(game, "lorgoshki", "junior", 14, 8);
    Object.assign(lorgo, { x: 8, y: 8 });
    game.deliveries.push({ id: 1, unitId: waiting.id, item: "icedCoffee", cost: 3, arriveTurn: game.turn + 1 });
    revealForBot(game);
    const move = runAiTurn(game, "robots", { autoAcknowledgeProgress: true }).commands.find((command) => command.type === "MOVE" && command.unitId === rover.id);
    expect(move).toMatchObject({ x: 12 });
  });
});

describe("save", () => {
  it("round-trips deliveries, held items and company effects", () => {
    const { game, lorgo } = board();
    game.tech.lorgoshki[1] = 3;
    const ordered = ok(game, { type: "ORDER", unitId: lorgo.id, item: "medkit" });
    unit(ordered, lorgo.id).item = "usb";
    base(ordered, "r2").capacityCut = { faction: "lorgoshki", turnsLeft: 2 };
    const parsed = savedGameSchema.parse(JSON.parse(JSON.stringify(ordered)));
    expect(parsed.deliveries).toEqual(ordered.deliveries);
    expect(parsed.units.find((entry) => entry.id === lorgo.id)?.item).toBe("usb");
    expect(parsed.bases.find((entry) => entry.id === "r2")?.capacityCut).toEqual({ faction: "lorgoshki", turnsLeft: 2 });
  });
});

describe("AI", () => {
  it("Lorgoshki order near enemies (not inside a known rover zone) and throw what they hold", () => {
    const { game, lorgo } = board("robots");
    addUnit(game, "robots", "workerBot", lorgo.x + 3, lorgo.y);
    const { commands } = runAiTurn(game, "lorgoshki", { autoAcknowledgeProgress: true });
    expect(commands).toContainEqual({ type: "ORDER", unitId: lorgo.id, item: "icedCoffee" });

    addUnit(game, "robots", "rover", lorgo.x - 2, lorgo.y);
    expect(runAiTurn(game, "lorgoshki", { autoAcknowledgeProgress: true }).commands.some((command) => command.type === "ORDER")).toBe(false);

    const { game: second, lorgo: thrower } = board("robots");
    thrower.item = "usb";
    const r2 = base(second, "r2");
    expect(runAiTurn(second, "lorgoshki", { autoAcknowledgeProgress: true }).commands).toContainEqual({ type: "THROW", unitId: thrower.id, x: r2.x, y: r2.y });
  });

  it("Robots hire a rover once enemies are in sight and reboot a sabotaged company they stand on", () => {
    const { game, lorgo, robot } = board("lorgoshki");
    game.activeFaction = "robots";
    Object.assign(lorgo, { x: 10, y: 6 });
    revealForBot(game);
    expect(runAiTurn(game, "robots", { autoAcknowledgeProgress: true }).commands).toContainEqual({ type: "HIRE", baseId: expect.any(String), kind: "rover" });

    const r2 = base(game, "r2");
    r2.usb = { faction: "lorgoshki", turnsLeft: 3 };
    Object.assign(robot, { x: r2.x, y: r2.y });
    expect(runAiTurn(game, "robots", { autoAcknowledgeProgress: true }).commands).toContainEqual({ type: "REBOOT", unitId: robot.id });
  });
});

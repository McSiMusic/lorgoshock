import { describe, expect, it } from "vitest";
import { centreStop } from "./testing/capture";
import { runAiTurn } from "./ai";
import { applyCommand } from "./engine";
import { checkInvariants } from "./invariants";
import { UNIT_DEFINITIONS, type Base, type Faction, type GameState, type Unit } from "./model";
import {
  buildCables, canAttack, canMoveTo, cityIncome, createGame, incomeCut, isUnitVisibleTo, nearestVirusDistance,
  revealAround, revealForBot, virusWarning,
} from "./rules";
import { claimCityTerritory } from "./territory";

/**
 * A flat, fully explored 16×16 board.
 * Player cities: home-player (2,2), p2 (2,9), p3 (9,2). Bot cities: home-bot (13,13), b2 (13,6). Neutral: n1 (8,8).
 * Units: [player unit at (5,12), bot unit at (12,2)].
 */
function board(faction: Faction = "lorgoshki"): { game: GameState; mine: Unit; theirs: Unit } {
  const game = createGame("cables", 16, faction);
  for (const tile of game.tiles) {
    Object.assign(tile, { terrain: "plain", poi: null, poiClaimed: false, geese: false, explored: true });
    delete tile.bridge;
  }
  const template = game.bases[0];
  const city = (id: string, x: number, y: number, owner: Faction | null): Base => ({ ...template, id, x, y, owner, rank: 1, progress: 0, resourceRange: 3, name: { ...template.name } });
  game.bases = [
    city("home-player", 2, 2, game.playerFaction), city("p2", 2, 9, game.playerFaction), city("p3", 9, 2, game.playerFaction),
    city("home-bot", 13, 13, game.botFaction), city("b2", 13, 6, game.botFaction), city("n1", 8, 8, null),
  ];
  for (const tile of game.tiles) delete tile.territoryBaseId;
  for (const base of game.bases) if (base.owner) claimCityTerritory(game, base);
  const [mine, theirs] = game.units;
  Object.assign(mine, { x: 5, y: 12 });
  Object.assign(theirs, { x: 12, y: 2 });
  game.botExplored = "1".repeat(game.size * game.size);
  buildCables(game);
  revealAround(game);
  revealForBot(game);
  return { game, mine, theirs };
}

/** Adds a virus of `faction` at (x, y), bound to that side's home city. */
function addVirus(game: GameState, faction: Faction, x: number, y: number): Unit {
  const virus: Unit = {
    id: `${faction}-virus-test-${game.units.length}`, name: { ru: "Троян", en: "Trojan" }, gender: "male",
    x, y, faction, kind: "virus", homeBaseId: faction === game.playerFaction ? "home-player" : "home-bot",
    hp: 1, xp: 0, moved: false, attacked: false,
  };
  game.units.push(virus);
  return virus;
}

function ok(game: GameState, command: Parameters<typeof applyCommand>[1]): GameState {
  const result = applyCommand(game, command);
  if (!result.ok) throw new Error(result.error.en);
  return result.state;
}

const cablesOf = (game: GameState, faction: Faction) => game.cables.filter((cable) => cable.faction === faction);
const unit = (game: GameState, id: string) => game.units.find((entry) => entry.id === id)!;

describe("cables", () => {
  it("start with no cables (one city per side) and link N cities with N−1 cables", () => {
    const fresh = createGame("cables-start", 16, "lorgoshki");
    expect(fresh.cables).toEqual([]);
    const { game } = board();
    expect(cablesOf(game, game.playerFaction)).toHaveLength(2);
    expect(cablesOf(game, game.botFaction)).toHaveLength(1);
    // Ties go by city ids: home-player–p2 and home-player–p3 (all three pairs are 7 tiles long).
    expect(cablesOf(game, game.playerFaction).map((cable) => cable.baseIds)).toEqual([["home-player", "p2"], ["home-player", "p3"]]);
    expect(checkInvariants(game)).toEqual([]);
  });

  it("are deterministic and do not include the city tiles", () => {
    const { game } = board();
    const again = structuredClone(game);
    buildCables(again);
    expect(again.cables).toEqual(game.cables);
    for (const cable of game.cables) {
      for (const id of cable.baseIds) {
        const base = game.bases.find((entry) => entry.id === id)!;
        expect(cable.cells.some((cell) => cell.x === base.x && cell.y === base.y)).toBe(false);
      }
    }
  });

  it("are not laid without a land path, and appear (keeping infection) once a bridge connects the cities", () => {
    const { game } = board();
    for (const tile of game.tiles) if (tile.x === 8) tile.terrain = "water";
    buildCables(game);
    expect(cablesOf(game, game.playerFaction).map((cable) => cable.id)).toEqual([`${game.playerFaction}:home-player:p2`]);
    cablesOf(game, game.playerFaction)[0].infected = { faction: game.botFaction, turn: 1 };
    game.tokens[game.playerFaction] = 10;
    const after = ok(game, { type: "BUILD_BRIDGE", x: 8, y: 2, baseId: "p3" });
    expect(cablesOf(after, after.playerFaction).map((cable) => cable.id)).toEqual([`${after.playerFaction}:home-player:p2`, `${after.playerFaction}:home-player:p3`]);
    expect(cablesOf(after, after.playerFaction)[0].infected).toBeDefined();
    expect(checkInvariants(after)).toEqual([]);
  });

  it("are rebuilt on a takeover, and the captured city's income cut is lifted", () => {
    const { game, theirs } = board("lorgoshki");
    const cable = game.cables.find((entry) => entry.id === "lorgoshki:home-player:p3")!;
    cable.infected = { faction: "robots", turn: 1 };
    const p3 = game.bases.find((base) => base.id === "p3")!;
    const home = game.bases.find((base) => base.id === "home-player")!;
    expect(incomeCut(game, home)).toBe(0.5);
    game.activeFaction = "robots";
    Object.assign(theirs, { x: p3.x, y: p3.y });
    p3.capture = { unitId: theirs.id, faction: "robots", readyTurn: game.turn };
    const after = ok(game, { type: "CAPTURE", baseId: "p3", unitId: theirs.id, stop: centreStop(game, p3) });
    expect(cablesOf(after, "lorgoshki").map((entry) => entry.id)).toEqual(["lorgoshki:home-player:p2"]);
    expect(cablesOf(after, "robots")).toHaveLength(2);
    expect(incomeCut(after, after.bases.find((base) => base.id === "home-player")!)).toBe(0);
    expect(incomeCut(after, after.bases.find((base) => base.id === "p3")!)).toBe(0);
  });
});

describe("virus", () => {
  it("is hidden from the enemy outside its own city and cannot be attacked while hidden", () => {
    const { game, mine } = board("lorgoshki");
    const virus = addVirus(game, "robots", 5, 11);
    expect(isUnitVisibleTo(game, "lorgoshki", virus)).toBe(false);
    expect(isUnitVisibleTo(game, "robots", virus)).toBe(true);
    expect(canAttack(game, mine, virus)).toBe(false);
    expect(applyCommand(game, { type: "ATTACK", unitId: mine.id, x: 5, y: 11 }).ok).toBe(false);
    const home = game.bases.find((base) => base.id === "home-bot")!;
    Object.assign(virus, { x: home.x, y: home.y });
    expect(isUnitVisibleTo(game, "lorgoshki", virus)).toBe(true);
  });

  it("stops a unit that steps onto it — or through it — and gets revealed until it moves", () => {
    const { game, mine } = board("lorgoshki");
    const virus = addVirus(game, "robots", 5, 11);
    // Straight onto the virus: the order is not rejected (that would give it away), the unit stays and spends its move.
    const bumped = ok(game, { type: "MOVE", unitId: mine.id, x: 5, y: 11 });
    expect(unit(bumped, mine.id)).toMatchObject({ x: 5, y: 12, moved: true });
    expect(unit(bumped, virus.id).revealed).toBe(true);
    expect(canAttack(bumped, { ...unit(bumped, mine.id), attacked: false }, unit(bumped, virus.id))).toBe(true);

    // Passing through: movement 2 straight north goes over the virus tile.
    mine.coffeeMovementBoost = true;
    const through = ok(game, { type: "MOVE", unitId: mine.id, x: 5, y: 10 });
    expect(unit(through, mine.id)).toMatchObject({ x: 5, y: 12 });
    expect(unit(through, virus.id).revealed).toBe(true);

    // Still visible after the turn changes hands; hidden again once it moves.
    const botTurn = ok(bumped, { type: "END_TURN" });
    expect(unit(botTurn, virus.id).revealed).toBe(true);
    const moved = ok(botTurn, { type: "MOVE", unitId: virus.id, x: 7, y: 11 });
    expect(unit(moved, virus.id).revealed).toBeUndefined();
    expect(isUnitVisibleTo(moved, "lorgoshki", unit(moved, virus.id))).toBe(false);
  });

  it("cannot enter a rival or neutral company, takes blet-coins and coffee (but not experience)", () => {
    const { game } = board("robots");
    const virus = addVirus(game, "robots", 7, 8);
    expect(canMoveTo(game, virus, { x: 8, y: 8 })).toBe(false);
    expect(applyCommand(game, { type: "MOVE", unitId: virus.id, x: 8, y: 8 }).ok).toBe(false);

    game.tiles[10 * game.size + 7].poi = "treasury";
    const coins = ok(game, { type: "MOVE", unitId: virus.id, x: 7, y: 10 });
    expect(coins.coinVisits.some((visit) => visit.unitId === virus.id)).toBe(true);

    game.tiles[virus.y * game.size + virus.x].poi = "coffee";
    game.coffeeBreaks.push({ x: virus.x, y: virus.y, unitId: virus.id, readyTurn: game.turn });
    expect(applyCommand(game, { type: "COFFEE", unitId: virus.id, reward: "experience" }).ok).toBe(false);
    expect(applyCommand(game, { type: "COFFEE", unitId: virus.id, reward: "tokens" }).ok).toBe(true);
  });
});

describe("infection and reboot", () => {
  /** Robots play; the virus stands on the Lorgoshki cable home-bot–b2. */
  function infection() {
    const setup = board("robots");
    const cable = cablesOf(setup.game, "lorgoshki")[0];
    const cell = cable.cells[2];
    const virus = addVirus(setup.game, "robots", cell.x, cell.y + 1);
    setup.game.tech.robots[1] = 1;
    return { ...setup, cable, cell, virus };
  }

  it("needs a turn of waiting on the enemy cable, then cuts both cities' income by 50% (75% with StarLinkedIn 2)", () => {
    const { game, cable, cell, virus } = infection();
    const arrived = ok(game, { type: "MOVE", unitId: virus.id, x: cell.x, y: cell.y });
    expect(applyCommand(arrived, { type: "INFECT", unitId: virus.id }).ok).toBe(false);

    const nextTurn = ok(ok(arrived, { type: "END_TURN" }), { type: "END_TURN" });
    const infected = ok(nextTurn, { type: "INFECT", unitId: virus.id });
    const after = infected.cables.find((entry) => entry.id === cable.id)!;
    expect(after.infected).toEqual({ faction: "robots", turn: nextTurn.turn });
    expect(unit(infected, virus.id)).toMatchObject({ moved: true, attacked: true });
    for (const id of cable.baseIds) {
      const base = infected.bases.find((entry) => entry.id === id)!;
      expect(cityIncome(infected, base)).toBe(1);
    }
    infected.tech.robots[1] = 2;
    expect(cityIncome(infected, infected.bases.find((base) => base.id === "home-bot")!)).toBe(0);

    // The bot's END_TURN pays the cut income.
    const playerDone = ok(infected, { type: "END_TURN" });
    const before = playerDone.tokens.lorgoshki;
    const botDone = ok(playerDone, { type: "END_TURN" });
    expect(botDone.tokens.lorgoshki - before).toBe(0);
    expect(checkInvariants(botDone)).toEqual([]);
  });

  it("does not stack: two infected cables of one city cut it once", () => {
    const { game } = board("lorgoshki");
    for (const cable of cablesOf(game, "lorgoshki")) cable.infected = { faction: "robots", turn: 1 };
    const home = game.bases.find((base) => base.id === "home-player")!;
    expect(incomeCut(game, home)).toBe(0.5);
    expect(cityIncome(game, home)).toBe(1);
  });

  it("is cleared by a reboot from any tile of the cable (not by a virus, not after acting)", () => {
    const { game, mine } = board("lorgoshki");
    const cable = cablesOf(game, "lorgoshki")[0];
    cable.infected = { faction: "robots", turn: 1 };
    const cell = cable.cells.at(-1)!;
    Object.assign(mine, { x: cell.x, y: cell.y });
    const result = applyCommand(game, { type: "REBOOT", unitId: mine.id });
    if (!result.ok) throw new Error(result.error.en);
    const rebooted = result.state;
    expect(rebooted.cables.find((entry) => entry.id === cable.id)?.infected).toBeUndefined();
    expect(unit(rebooted, mine.id)).toMatchObject({ moved: true, attacked: true });
    // The map lights the cleared cable: a green wave from the rebooter along its whole route, company to company.
    const [a, b] = cable.baseIds.map((id) => game.bases.find((base) => base.id === id)!);
    expect(result.events.pulseEvents).toEqual([expect.objectContaining({ kind: "reboot", x: cell.x, y: cell.y,
      cells: [{ x: a.x, y: a.y }, ...cable.cells.map(({ x, y }) => ({ x, y })), { x: b.x, y: b.y }] })]);

    mine.attacked = true;
    expect(applyCommand(game, { type: "REBOOT", unitId: mine.id }).ok).toBe(false);
  });

  it("a virus still on a rebooted cable can infect it again on its next turn, and its side is told about the reboot", () => {
    const { game, cable, cell, virus } = infection();
    Object.assign(virus, { x: cell.x, y: cell.y });
    const infected = ok(game, { type: "INFECT", unitId: virus.id });
    const fixer = unit(infected, infected.units.find((entry) => entry.faction === "lorgoshki")!.id);
    const other = cable.cells.find((entry) => entry.x !== cell.x || entry.y !== cell.y)!;
    Object.assign(fixer, { x: other.x, y: other.y, moved: false, attacked: false });
    const lorgoshkiTurn = ok(infected, { type: "END_TURN" });
    const logsBefore = lorgoshkiTurn.logs.length;
    const rebooted = ok(lorgoshkiTurn, { type: "REBOOT", unitId: fixer.id });
    expect(rebooted.cables.find((entry) => entry.id === cable.id)?.infected).toBeUndefined();
    expect(rebooted.logs.slice(0, rebooted.logs.length - logsBefore).some((log) => log.en.includes("The enemy rebooted"))).toBe(true);

    const robotsTurn = ok(rebooted, { type: "END_TURN" });
    expect(unit(robotsTurn, virus.id)).toMatchObject({ x: cell.x, y: cell.y, moved: false });
    const again = ok(robotsTurn, { type: "INFECT", unitId: virus.id });
    expect(again.cables.find((entry) => entry.id === cable.id)?.infected?.faction).toBe("robots");
  });

  it("StarLinkedIn 3: enemy units on infected cable tiles take 5 damage when the robots' turn starts", () => {
    const { game, mine } = board("lorgoshki");
    const cable = cablesOf(game, "lorgoshki")[0];
    cable.infected = { faction: "robots", turn: 1 };
    Object.assign(mine, { x: cable.cells[0].x, y: cable.cells[0].y });
    game.tech.robots[1] = 2;
    expect(unit(ok(game, { type: "END_TURN" }), mine.id).hp).toBe(UNIT_DEFINITIONS.junior.maxHp);
    game.tech.robots[1] = 3;
    expect(unit(ok(game, { type: "END_TURN" }), mine.id).hp).toBe(UNIT_DEFINITIONS.junior.maxHp - 5);
  });
});

describe("cable routing", () => {
  it("goes around mountains and has no cable when mountains cut the cities off", () => {
    const { game } = board("lorgoshki");
    // A mountain wall between home-player (2,2) and p2 (2,9), with a gap at x = 6.
    for (const tile of game.tiles) if (tile.y === 5 && tile.x <= 5) tile.terrain = "mountain";
    buildCables(game);
    for (const cable of game.cables) {
      expect(cable.cells.some((cell) => game.tiles[cell.y * game.size + cell.x].terrain === "mountain")).toBe(false);
    }
    expect(checkInvariants(game, { cableSync: true })).toEqual([]);
    for (const tile of game.tiles) if (tile.y === 5) tile.terrain = "mountain";
    buildCables(game);
    expect(cablesOf(game, "lorgoshki").some((cable) => cable.baseIds.includes("p2"))).toBe(false);
  });
});

describe("security team", () => {
  it("warns within 3 tiles (level 1), shows the exact distance (level 2), audits and reveals (level 3)", () => {
    const { game, mine } = board("lorgoshki");
    const near = addVirus(game, "robots", mine.x + 3, mine.y);
    const far = addVirus(game, "robots", mine.x, mine.y - 4);
    expect(virusWarning(game, mine)).toBe(false);
    game.tech.lorgoshki[2] = 1;
    expect(virusWarning(game, mine)).toBe(true);
    expect(nearestVirusDistance(game, mine)).toBeNull();
    game.tech.lorgoshki[2] = 2;
    expect(nearestVirusDistance(game, mine)).toBe(3);
    expect(applyCommand(game, { type: "SECURITY_CHECK", unitId: mine.id }).ok).toBe(false);

    game.tech.lorgoshki[2] = 3;
    const audited = ok(game, { type: "SECURITY_CHECK", unitId: mine.id });
    expect(unit(audited, near.id).revealed).toBe(true);
    expect(unit(audited, far.id).revealed).toBeUndefined();
    expect(unit(audited, mine.id)).toMatchObject({ moved: true, attacked: true });
  });

  it("audits instead of moving: a unit that has walked this turn cannot audit", () => {
    const { game, mine } = board("lorgoshki");
    game.tech.lorgoshki[2] = 3;
    mine.moved = true;
    const result = applyCommand(game, { type: "SECURITY_CHECK", unitId: mine.id });
    expect(result.ok).toBe(false);
    expect(result.ok ? null : result.error.en).toContain("must not have moved");
  });
});

describe("AI", () => {
  it("Robots hire a virus once StarLinkedIn is researched and an enemy cable is known, and infect when ready", () => {
    const { game } = board("lorgoshki");
    game.activeFaction = "robots";
    game.tech.robots[1] = 1;
    game.tokens.robots = 20;
    const { commands } = runAiTurn(game, "robots", { autoAcknowledgeProgress: true });
    expect(commands).toContainEqual({ type: "HIRE", baseId: expect.any(String), kind: "virus" });

    const cable = cablesOf(game, "lorgoshki")[0];
    const virus = addVirus(game, "robots", cable.cells[1].x, cable.cells[1].y);
    expect(runAiTurn(game, "robots", { autoAcknowledgeProgress: true }).commands).toContainEqual({ type: "INFECT", unitId: virus.id });
  });

  it("Lorgoshki reboot an infected cable they stand on", () => {
    const { game, theirs } = board("robots");
    const cable = cablesOf(game, "lorgoshki")[0];
    cable.infected = { faction: "robots", turn: 1 };
    Object.assign(theirs, { x: cable.cells[0].x, y: cable.cells[0].y });
    game.activeFaction = "lorgoshki";
    expect(runAiTurn(game, "lorgoshki", { autoAcknowledgeProgress: true }).commands).toContainEqual({ type: "REBOOT", unitId: theirs.id });
  });

  it("does not see a hidden virus, but attacks a spotted one first", () => {
    const { game, theirs } = board("robots");
    game.activeFaction = "lorgoshki";
    const virus = addVirus(game, "robots", theirs.x + 1, theirs.y + 1);
    const attacksVirus = (state: GameState) => runAiTurn(state, "lorgoshki", { autoAcknowledgeProgress: true }).commands
      .some((command) => command.type === "ATTACK" && command.x === virus.x && command.y === virus.y);
    expect(attacksVirus(game)).toBe(false);
    virus.revealed = true;
    expect(attacksVirus(game)).toBe(true);
  });
});

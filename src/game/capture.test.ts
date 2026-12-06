import { describe, expect, it } from "vitest";
import { runAiTurn } from "./ai";
import { applyCommand } from "./engine";
import { checkInvariants } from "./invariants";
import type { Base, Faction, GameState, Unit } from "./model";
import { CAPTURE_BONUS_TOKENS, CAPTURE_BONUS_WIDTH } from "./model";
import { canMoveTo, captureBonusRoll, captureBonusZone, captureChance, captureExtremes, captureRoll, captureZone, captureZoneWidth, createGame, revealAround } from "./rules";
import { savedGameSchema } from "./save";
import { centreStop } from "./testing/capture";

/** A unit of `faction` standing on a neutral company with a ripe takeover. */
function ripe(faction: Faction = "lorgoshki", seed = "capture"): { game: GameState; base: Base; unit: Unit } {
  const game = createGame(seed, 16, faction);
  const base = game.bases.find((entry) => entry.owner === null)!;
  const unit = game.units.find((entry) => entry.faction === faction)!;
  Object.assign(unit, { x: base.x, y: base.y, moved: false, attacked: false });
  base.capture = { unitId: unit.id, faction, readyTurn: game.turn };
  game.activeFaction = faction;
  revealAround(game);
  return { game, base, unit };
}

function ok(game: GameState, command: Parameters<typeof applyCommand>[1]): GameState {
  const result = applyCommand(game, command);
  if (!result.ok) throw new Error(result.error.en);
  return result.state;
}

const missStop = (game: GameState, base: Base) => {
  const zone = captureZone(game, base);
  return zone.start > 0.05 ? zone.start / 2 : (zone.start + zone.width + 1) / 2;
};

describe("Sell yourself: the zone", () => {
  it("narrows with the company level, widens by 6% per failed attempt and stops at 60%", () => {
    expect([1, 2, 3, 4].map((rank) => captureZoneWidth({ rank }))).toEqual([0.3, 0.22, 0.16, 0.12]);
    expect(captureZoneWidth({ rank: 1, capture: { unitId: "u", faction: "robots", readyTurn: 1, attempts: 2 } })).toBe(0.42);
    expect(captureZoneWidth({ rank: 1, capture: { unitId: "u", faction: "robots", readyTurn: 1, attempts: 20 } })).toBe(0.6);
  });

  it("sits inside the scale, deterministically, and moves between attempts", () => {
    const { game, base } = ripe();
    const zone = captureZone(game, base);
    expect(zone.start).toBeGreaterThanOrEqual(0);
    expect(zone.start + zone.width).toBeLessThanOrEqual(1);
    expect(captureZone(structuredClone(game), structuredClone(base))).toEqual(zone);
    const starts = new Set(Array.from({ length: 6 }, (_, attempts) => captureZone(game, { ...base, capture: { ...base.capture!, attempts } }).start));
    expect(starts.size).toBeGreaterThan(1);
  });

  it("gives the AI the chance of a typical player, not the bare width", () => {
    expect(captureChance(0.3)).toBeCloseTo(0.66);
    expect(captureChance(0.12)).toBeCloseTo(0.294);
    expect(captureChance(0.6)).toBeCloseTo(0.945);
    expect(captureChance(0.9)).toBeCloseTo(0.97);
  });

  it("has labels for both ends of the scale in both languages", () => {
    const { game, base } = ripe();
    for (const faction of ["lorgoshki", "robots"] as const) {
      const ends = captureExtremes(game, base, faction);
      expect(ends.low.ru && ends.low.en && ends.high.ru && ends.high.en).toBeTruthy();
    }
  });
});

describe("Sell yourself: the bonus strip", () => {
  it("is a narrow strip at one edge inside the green zone, and absent in the tutorial", () => {
    const sides = new Set<string>();
    for (let index = 0; index < 20; index++) {
      const { game, base } = ripe("lorgoshki", `bonus-${index}`);
      const zone = captureZone(game, base);
      const bonus = captureBonusZone(game, base)!;
      expect(bonus.width).toBe(CAPTURE_BONUS_WIDTH);
      expect(bonus.start).toBeGreaterThanOrEqual(zone.start);
      expect(bonus.start + bonus.width).toBeLessThanOrEqual(zone.start + zone.width + 1e-9);
      sides.add(bonus.start === zone.start ? "low" : "high");
      expect(captureBonusZone({ ...game, tutorial: { faction: "lorgoshki", step: 0 } }, base)).toBeNull();
    }
    expect(sides.size).toBe(2);
  });

  it("a stop in the strip takes the company and pays the bonus; the middle of the zone does not", () => {
    for (const faction of ["lorgoshki", "robots"] as const) {
      const { game, base, unit } = ripe(faction);
      const bonus = captureBonusZone(game, base)!;
      const won = ok(game, { type: "CAPTURE", baseId: base.id, unitId: unit.id, stop: bonus.start + bonus.width / 2 });
      const plain = ok(game, { type: "CAPTURE", baseId: base.id, unitId: unit.id, stop: centreStop(game, base) });
      expect(won.bases.find((entry) => entry.id === base.id)!.owner).toBe(faction);
      expect(won.tokens[faction] - plain.tokens[faction]).toBe(CAPTURE_BONUS_TOKENS);
      expect(won.logs.some((entry) => entry.en.includes(`+${CAPTURE_BONUS_TOKENS} tokens`) && entry.ru.includes(`+${CAPTURE_BONUS_TOKENS} токена`))).toBe(true);
      expect(checkInvariants(won)).toEqual([]);
    }
  });

  it("the AI hits it about as often as a typical player puts a hit into the strip", () => {
    let bonuses = 0;
    for (let index = 0; index < 4000; index++) {
      if (captureBonusRoll({ seed: `bonus-roll-${index}`, turn: 3, tutorial: undefined }, { id: "base-1", rank: 1, capture: { unitId: "u", faction: "robots", readyTurn: 3 } })) bonuses++;
    }
    expect(Math.abs(bonuses / 4000 - captureChance(CAPTURE_BONUS_WIDTH) / captureChance(0.3))).toBeLessThan(0.03);
  });
});

describe("Sell yourself: attempts", () => {
  it("succeeds when the pointer stops in the zone", () => {
    const { game, base, unit } = ripe();
    const state = ok(game, { type: "CAPTURE", baseId: base.id, unitId: unit.id, stop: centreStop(game, base) });
    const city = state.bases.find((entry) => entry.id === base.id)!;
    expect(city.owner).toBe("lorgoshki");
    expect(city.capture).toBeUndefined();
    expect(checkInvariants(state)).toEqual([]);
  });

  it("a miss spends the action, keeps the unit and the talks, and the next turn's zone is wider", () => {
    const { game, base, unit } = ripe();
    let state = ok(game, { type: "CAPTURE", baseId: base.id, unitId: unit.id, stop: missStop(game, base) });
    let city = state.bases.find((entry) => entry.id === base.id)!;
    expect(city.owner).toBeNull();
    expect(city.capture).toMatchObject({ unitId: unit.id, attempts: 1 });
    expect(state.units.find((entry) => entry.id === unit.id)).toMatchObject({ x: base.x, y: base.y, moved: true, attacked: true });
    expect(state.logs[0].ru).toContain("Мы вам перезвоним");
    expect(state.logs[0].en).toContain("We'll call you back");
    expect(captureZoneWidth(city)).toBe(0.36);
    expect(checkInvariants(state)).toEqual([]);
    expect(applyCommand(state, { type: "CAPTURE", baseId: base.id, unitId: unit.id, stop: centreStop(state, city) }).ok).toBe(false);

    state = ok(ok(state, { type: "END_TURN" }), { type: "END_TURN" });
    state.activeFaction = "lorgoshki";
    city = state.bases.find((entry) => entry.id === base.id)!;
    if (city.capture) {
      state = ok(state, { type: "CAPTURE", baseId: base.id, unitId: unit.id, stop: centreStop(state, city) });
      expect(state.bases.find((entry) => entry.id === base.id)!.owner).toBe("lorgoshki");
    }
  });

  it("names the extreme the pointer stopped in, for the Robots too", () => {
    const { game, base, unit } = ripe("robots");
    const zone = captureZone(game, base);
    const ends = captureExtremes(game, base, "robots");
    const high = zone.start + zone.width < 0.95;
    const state = ok(game, { type: "CAPTURE", baseId: base.id, unitId: unit.id, stop: high ? 1 : 0 });
    expect(state.logs[0].en).toContain((high ? ends.high : ends.low).en.toLowerCase());
    expect(state.logs[0].en).toContain("postponed");
  });

  it("rejects a pointer off the scale and changes nothing", () => {
    const { game, base, unit } = ripe();
    for (const stop of [-0.1, 1.5, Number.NaN]) {
      const result = applyCommand(game, { type: "CAPTURE", baseId: base.id, unitId: unit.id, stop });
      expect(result.ok).toBe(false);
    }
    expect(game.bases.find((entry) => entry.id === base.id)!.capture?.attempts).toBeUndefined();
  });

  it("without a stop, rolls deterministically, about as often as the chance table says", () => {
    const { game, base, unit } = ripe();
    const first = ok(game, { type: "CAPTURE", baseId: base.id, unitId: unit.id });
    const second = ok(game, { type: "CAPTURE", baseId: base.id, unitId: unit.id });
    expect(second.bases.find((entry) => entry.id === base.id)).toEqual(first.bases.find((entry) => entry.id === base.id));

    for (const [rank, chance] of [[1, 0.66], [4, 0.294]] as const) {
      let wins = 0;
      for (let index = 0; index < 2000; index++) {
        if (captureRoll({ seed: `roll-${index}`, turn: 3 }, { id: "base-1", rank, capture: { unitId: "u", faction: "robots", readyTurn: 3 } })) wins++;
      }
      expect(Math.abs(wins / 2000 - chance)).toBeLessThan(0.04);
    }
  });

  it("cancels the talks and the attempt count when the capturer walks away", () => {
    const { game, base, unit } = ripe();
    base.capture!.attempts = 2;
    const target = game.tiles.find((tile) => canMoveTo(game, unit, tile))!;
    const state = ok(game, { type: "MOVE", unitId: unit.id, x: target.x, y: target.y });
    expect(state.bases.find((entry) => entry.id === base.id)!.capture).toBeUndefined();
  });

  it("saves and restores the attempt count", () => {
    const { game, base } = ripe();
    base.capture!.attempts = 3;
    const parsed = savedGameSchema.parse(JSON.parse(JSON.stringify(game)));
    expect(parsed.bases.find((entry) => entry.id === base.id)!.capture?.attempts).toBe(3);
  });
});

describe("Sell yourself: the AI", () => {
  it("keeps the capturer on the company after a failed attempt and tries again, without rejected commands", () => {
    for (const faction of ["lorgoshki", "robots"] as const) {
      let failures = 0;
      for (let index = 0; index < 40 && !failures; index++) {
        const { game, base, unit } = ripe(faction === "lorgoshki" ? "robots" : "lorgoshki", `ai-capture-${index}`);
        // The unit belongs to the bot: hand the takeover to a bot unit instead.
        const bot = game.units.find((entry) => entry.faction === faction)!;
        Object.assign(unit, { x: 0, y: 0 });
        Object.assign(bot, { x: base.x, y: base.y, moved: false, attacked: false });
        base.rank = 4;
        base.capture = { unitId: bot.id, faction, readyTurn: game.turn };
        game.activeFaction = faction;
        const { state, rejected } = runAiTurn(game, faction);
        expect(rejected).toEqual([]);
        const city = state.bases.find((entry) => entry.id === base.id)!;
        if (city.owner !== faction) {
          failures++;
          expect(city.capture).toMatchObject({ unitId: bot.id, attempts: 1 });
          expect(state.units.find((entry) => entry.id === bot.id)).toMatchObject({ x: base.x, y: base.y });
        }
      }
      expect(failures).toBeGreaterThan(0);
    }
  });
});

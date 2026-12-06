import { describe, expect, it } from "vitest";
import { runAiTurn } from "./ai";
import { applyCommand } from "./engine";
import type { GameState, PulseEvent } from "./model";
import { checkInvariants } from "./invariants";
import { canMoveTo, captureZoneWidth, isUnitVisibleTo } from "./rules";
import { centreStop } from "./testing/capture";
import { savedGameSchema } from "./save";
import { SCENARIOS, createScenario } from "./scenarios";

describe("debug scenarios", () => {
  it.each(SCENARIOS.map((scenario) => scenario.id))("%s is a valid, running game marked as a scenario", (id) => {
    const state = createScenario(id);
    expect(checkInvariants(state)).toEqual([]);
    expect(savedGameSchema.parse(state)).toEqual(state);
    expect(state.debugScenario).toBe(id);
    expect(state.status).toBe("running");
  });

  it("reveal: the audit exposes both hidden viruses and sends a scan wave", () => {
    const state = createScenario("reveal");
    expect(state.units.filter((unit) => unit.kind === "virus").every((virus) => !isUnitVisibleTo(state, "lorgoshki", virus))).toBe(true);
    const result = applyCommand(state, { type: "SECURITY_CHECK", unitId: "p1" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.events.pulseEvents).toEqual([expect.objectContaining({ kind: "security", found: ["v1", "v2"] })]);
    // Exposed viruses are seen even where the fog was: their tiles are uncovered.
    const after = result.state;
    expect(after.units.filter((unit) => unit.kind === "virus").every((virus) => isUnitVisibleTo(after, "lorgoshki", virus))).toBe(true);
  });

  it("captureLevels: three ready takeovers of growing difficulty, each one playable", () => {
    const state = createScenario("captureLevels");
    const targets = state.bases.filter((base) => base.capture);
    expect(targets.map((base) => captureZoneWidth(base))).toEqual([0.3, 0.22, 0.12]);
    for (const base of targets) {
      const result = applyCommand(state, { type: "CAPTURE", baseId: base.id, unitId: base.capture!.unitId, stop: centreStop(state, base) });
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.state.bases.find((entry) => entry.id === base.id)!.owner).toBe("lorgoshki");
    }
  });

  it("spotted: the Junior has exactly one tile to step on", () => {
    const state = createScenario("spotted");
    const junior = state.units.find((unit) => unit.id === "p1")!;
    expect(state.tiles.filter((tile) => canMoveTo(state, junior, tile)).map(({ x, y }) => ({ x, y }))).toEqual([{ x: 1, y: 4 }]);
  });

  it("fog: the robots come out of the fog on their turn", () => {
    const state = createScenario("fog");
    expect(state.units.filter((unit) => unit.faction === "robots").some((unit) => isUnitVisibleTo(state, "lorgoshki", unit))).toBe(false);
  });

  it("framework: one strike sends one shot-and-wave pulse, even at an empty tile", () => {
    const state = createScenario("framework");
    const hit = applyCommand(state, { type: "ATTACK", unitId: "p1", x: 3, y: 3 });
    expect(hit.ok).toBe(true);
    if (!hit.ok) return;
    expect(hit.events.pulseEvents).toEqual([expect.objectContaining({ kind: "strike", x: 3, y: 3, radius: 1, from: { x: 5, y: 2 }, found: expect.arrayContaining(["e1", "e2", "e3"]) })]);
    const miss = applyCommand(state, { type: "ATTACK", unitId: "p1", x: 5, y: 5 });
    expect(miss.ok).toBe(true);
    if (miss.ok) expect(miss.events.pulseEvents).toEqual([expect.objectContaining({ kind: "strike", found: [] })]);
  });

  it("cable: infecting shocks the Lorgoshki on the cable at once, and again at the start of the Robots' next turn", () => {
    let state: GameState = createScenario("cable");
    const play = (command: Parameters<typeof applyCommand>[1]) => {
      const result = applyCommand(state, command);
      expect(result.ok).toBe(true);
      if (result.ok) state = result.state;
      return result.ok ? result.events.pulseEvents : [];
    };
    const now = play({ type: "INFECT", unitId: "p1" });
    expect(now.filter((pulse) => pulse.kind === "shock").map((pulse) => [pulse.found[0], pulse.amount, pulse.turnOf]))
      .toEqual(expect.arrayContaining([["e1", 5, undefined], ["e2", 5, undefined]]));
    expect(state.units.find((unit) => unit.id === "e1")?.hp).toBe(5);
    play({ type: "END_TURN" });
    // The stunned Lorgoshki on the cable can't reboot it on their turn.
    for (const command of runAiTurn(state, "lorgoshki").commands) play(command);
    expect(state.cables.some((cable) => cable.infected)).toBe(true);
    const pulses: PulseEvent[] = play({ type: "END_TURN" });
    expect(state.activeFaction).toBe("robots");
    // The second shock finishes off the Junior (10 HP); the Mid-level is left with 2.
    expect(state.units.find((unit) => unit.id === "e1")).toBeUndefined();
    expect(state.units.find((unit) => unit.id === "e2")?.hp).toBe(2);
    expect(pulses.filter((pulse) => pulse.kind === "shock").map((pulse) => [pulse.found[0], pulse.amount, pulse.turnOf]))
      .toEqual(expect.arrayContaining([["e1", 5, "robots"], ["e2", 5, "robots"]]));
  });

  it("spotted: stepping onto the free tile bumps into the virus", () => {
    const result = applyCommand(createScenario("spotted"), { type: "MOVE", unitId: "p1", x: 1, y: 4 });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.events.pulseEvents).toEqual([expect.objectContaining({ kind: "spotted", found: ["v1"] })]);
  });

  it("capture: the junior's offer is ready, the robot's negotiations are not", () => {
    const state = createScenario("capture");
    expect(state.bases.find((base) => base.capture?.faction === "lorgoshki")?.capture?.readyTurn).toBe(state.turn);
    expect(state.bases.find((base) => base.capture?.faction === "robots")?.capture?.readyTurn).toBeGreaterThan(state.turn);
  });

  it("heal: the mid-level can heal right away", () => {
    expect(applyCommand(createScenario("heal"), { type: "HEAL", unitId: "p2" }).ok).toBe(true);
  });
});

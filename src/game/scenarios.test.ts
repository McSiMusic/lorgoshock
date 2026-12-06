import { describe, expect, it } from "vitest";
import { applyCommand } from "./engine";
import { checkInvariants } from "./invariants";
import { isUnitVisibleTo } from "./rules";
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

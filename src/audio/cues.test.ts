import { describe, expect, it } from "vitest";
import { applyCommand } from "../game/engine";
import type { CombatEvent, GameState, Unit } from "../game/model";
import { createGame } from "../game/rules";
import { soundCues } from "./cues";

const clone = (state: GameState): GameState => structuredClone(state);
const ids = (state: GameState, next: GameState, events = {}) => soundCues(state, next, events).map((cue) => `${cue.id}:${cue.faction}`);

describe("sound cues", () => {
  it("are silent when nothing changed", () => {
    const state = createGame("sound-none", 8, "lorgoshki");
    expect(soundCues(state, clone(state))).toEqual([]);
  });

  it("give a step in the mover's voice and honk on a flock of geese", () => {
    const state = createGame("sound-step", 8, "robots");
    const unit = state.units.find((entry) => entry.faction === "robots")!;
    const next = clone(state);
    const to = { x: unit.x, y: unit.y };
    next.tiles[to.y * next.size + to.x].geese = true;
    const movements = [{ id: 1, unitId: unit.id, from: to, to, path: [to] }];
    expect(ids(state, next, { movements })).toEqual(["step:robots", "geese:robots"]);
  });

  it("hear the player's own move made through the engine (it records no movement event)", () => {
    const state = createGame("sound-own-move", 8, "lorgoshki");
    const unit = state.units.find((entry) => entry.faction === "lorgoshki")!;
    const result = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]
      .map(([dx, dy]) => applyCommand(state, { type: "MOVE", unitId: unit.id, x: unit.x + dx, y: unit.y + dy }))
      .find((entry) => entry.ok);
    expect(result?.ok).toBe(true);
    if (result?.ok) expect(ids(state, result.state, { movements: result.events.movementEvents })).toContain("step:lorgoshki");
  });

  it("tell a melee hit from the chatbot, the Framework and iced coffee, and mark a lethal blow on the loser", () => {
    const state = createGame("sound-combat", 8, "lorgoshki");
    const attacker = state.units.find((entry) => entry.faction === "robots")!;
    const defender = state.units.find((entry) => entry.faction === "lorgoshki")!;
    const event = (item?: CombatEvent["item"], lethal = false): CombatEvent => ({ id: 1, attacker, defender, counterattack: false, lethal, advance: false, item });
    expect(ids(state, state, { combat: [event(undefined, true)] })).toEqual(["hit:robots", "fired:lorgoshki"]);
    expect(ids(state, state, { combat: [event("stun")] })).toEqual(["holdMusic:robots"]);
    expect(ids(state, state, { combat: [event("framework")] })).toEqual(["frameworkStrike:robots"]);
    expect(ids(state, state, { combat: [{ ...event("icedCoffee"), attacker: defender, defender: attacker }] })).toEqual(["coffeeSplash:lorgoshki"]);
  });

  it("hear a real hire made through the engine", () => {
    const state = createGame("sound-hire", 8, "lorgoshki");
    const home = state.bases.find((base) => base.owner === "lorgoshki")!;
    // Free the company tile so hiring is allowed there.
    const ready = clone(state);
    ready.units = ready.units.filter((unit) => !(unit.x === home.x && unit.y === home.y));
    const result = applyCommand(ready, { type: "HIRE", baseId: home.id, kind: "junior" });
    expect(result.ok).toBe(true);
    if (result.ok) expect(ids(ready, result.state)).toContain("hire:lorgoshki");
  });

  it("notice a promotion, a heal, a capture, research, cables and a bridge", () => {
    const state = createGame("sound-diff", 8, "lorgoshki");
    const next = clone(state);
    const unit: Unit = next.units.find((entry) => entry.faction === "lorgoshki")!;
    unit.kind = "middle";
    const neutral = next.bases.find((base) => base.owner === null)!;
    neutral.owner = "robots";
    next.tech.lorgoshki[0] += 1;
    next.tiles[0] = { ...next.tiles[0], terrain: "water", bridge: { axis: "x", faction: "robots" } };
    const cues = ids(state, next);
    expect(cues).toEqual(expect.arrayContaining(["promote:lorgoshki", "captured:robots", "research:lorgoshki", "bridge:robots"]));

    const infected = clone(state);
    infected.cables = [{ id: "c1", faction: "lorgoshki", baseIds: ["a", "b"], cells: [] }];
    const after = clone(infected);
    after.cables[0].infected = { faction: "robots", turn: 1 };
    expect(ids(infected, after)).toEqual(["infect:robots"]);
    expect(ids(after, infected)).toEqual(["reboot:lorgoshki"]);
  });

  it("ring the courier bell or honk a failed delivery, and play the ending once", () => {
    const state = createGame("sound-end", 8, "robots");
    const courier = { id: 1, unitId: "u", from: { x: 0, y: 0 }, to: { x: 1, y: 1 }, item: "icedCoffee" as const, failed: false };
    expect(ids(state, state, { couriers: [courier] })).toEqual(["courier:lorgoshki"]);
    expect(ids(state, state, { couriers: [{ ...courier, failed: true }] })).toEqual(["courierFail:lorgoshki"]);
    expect(ids(state, { ...state, status: "lost" })).toEqual(["defeat:robots"]);
    expect(ids(state, { ...state, status: "won" })).toEqual(["victory:robots"]);
  });

  it("do not repeat one sound for several identical events", () => {
    const state = createGame("sound-dedupe", 8, "lorgoshki");
    const unit = state.units[0];
    const move = { id: 1, unitId: unit.id, from: unit, to: unit, path: [] };
    expect(ids(state, state, { movements: [move, { ...move, id: 2 }] }).filter((id) => id.startsWith("step"))).toHaveLength(1);
  });
});

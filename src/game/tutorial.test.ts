import { describe, expect, it } from "vitest";
import { applyCommand, createSession, type PlayCommand } from "./engine";
import { checkInvariants } from "./invariants";
import type { Faction, GameState } from "./model";
import { captureZone } from "./rules";
import { savedGameSchema } from "./save";
import { stateHash } from "./testing/hash";
import { createTutorialGame, currentTutorialStep, playTutorialEnemyTurn, TUTORIALS } from "./tutorial";

const FACTIONS: Faction[] = ["lorgoshki", "robots"];

/** The command a step expects, as the UI would send it (captures need a pointer stop). */
function exampleCommand(state: GameState): PlayCommand {
  const step = currentTutorialStep(state);
  if (!step) throw new Error("No tutorial step");
  if (!step.expect) return { type: "TUTORIAL_NEXT" };
  const command = { ...step.expect } as PlayCommand;
  return command.type === "CAPTURE" ? { ...command, stop: 0.5 } : command;
}

/** Plays the whole tutorial the ideal way, as the worker does: player commands, then the scripted enemy turn. */
function playTutorial(faction: Faction, onStep?: (state: GameState) => void): GameState {
  const game = createTutorialGame(faction);
  const session = createSession(game);
  for (let guard = 0; guard < 200 && game.status === "running" && currentTutorialStep(game); guard++) {
    const stepIndex = game.tutorial!.step;
    const command = exampleCommand(game);
    const result = session.exec(command);
    if (!result.ok) throw new Error(`${faction} step ${stepIndex} (${command.type}) refused: ${result.error.en}`);
    for (const pending of [...(game.pendingProgress ?? [])]) session.exec({ type: "RESOURCE_ARRIVED", id: pending.id });
    if (command.type === "END_TURN" && game.status === "running") {
      const turn = game.turn;
      if (!playTutorialEnemyTurn(session)) throw new Error(`${faction}: enemy script of turn ${turn} refused`);
      if (game.status === "running") expect(session.exec({ type: "END_TURN" }).ok).toBe(true);
    }
    const violations = checkInvariants(game);
    if (violations.length) throw new Error(`${faction} step ${stepIndex}: ${violations.join("; ")}`);
    onStep?.(game);
  }
  return game;
}

describe("tutorial", () => {
  for (const faction of FACTIONS) {
    describe(faction, () => {
      it("builds a valid starting state that the save schema accepts", () => {
        const game = createTutorialGame(faction);
        expect(checkInvariants(game)).toEqual([]);
        expect(savedGameSchema.safeParse(game).success).toBe(true);
        expect(game.tutorial).toEqual({ faction, step: 0 });
        // Starts like a real game: one unit in the home company, 7 tokens, no technologies, fog beyond the start.
        expect(game.units.filter((unit) => unit.faction === faction)).toHaveLength(1);
        expect(game.units.find((unit) => unit.faction === faction)).toMatchObject({ x: 1, y: 6 });
        expect(game.tokens[faction]).toBe(7);
        expect(game.tech[faction]).toEqual([0, 0, 0]);
        expect(game.tiles.filter((tile) => !tile.explored).length).toBeGreaterThan(30);
      });

      it("the ideal path wins, step by step, with every scripted enemy command accepted", () => {
        const game = playTutorial(faction);
        expect(game.status).toBe("won");
        expect(game.tutorial!.step).toBe(TUTORIALS[faction].steps.length);
      });

      it("is deterministic", () => {
        expect(stateHash(playTutorial(faction))).toBe(stateHash(playTutorial(faction)));
      });

      it("refuses any command but the current step's and changes nothing", () => {
        const game = createTutorialGame(faction);
        const wrong: PlayCommand[] = [{ type: "END_TURN" }, { type: "MOVE", unitId: "p1", x: 1, y: 7 }, { type: "RESEARCH", branch: 1 }];
        // Step 0 is an info step: only "Next" goes on.
        for (const command of wrong) {
          const result = applyCommand(game, command);
          expect(result.ok).toBe(false);
        }
        const next = applyCommand(game, { type: "TUTORIAL_NEXT" });
        expect(next.ok && next.state.tutorial!.step).toBe(1);
        // Step 1 expects a move: "Next" and other commands are refused with the hint, the state stays the same.
        const moved = next.ok ? next.state : game;
        const before = stateHash(moved);
        expect(applyCommand(moved, { type: "TUTORIAL_NEXT" }).ok).toBe(false);
        expect(applyCommand(moved, { type: "END_TURN" }).ok).toBe(false);
        expect(stateHash(moved)).toBe(before);
      });

      it("makes the takeover minigame always succeed", () => {
        expect(captureZone(createTutorialGame(faction), { id: "home-bot", rank: 4 })).toEqual({ start: 0, width: 1 });
      });
    });
  }

  it("Lorgoshki: the virus infects the cable, the audit reveals it, cover and promotion work, the latte flies", () => {
    let infected = false, revealed = false, coverDamage = 0, granted = false;
    const final = playTutorial("lorgoshki", (game) => {
      if (game.cables.some((cable) => cable.infected)) infected = true;
      if (game.units.some((unit) => unit.kind === "virus" && unit.revealed)) revealed = true;
      const onMountain = game.units.find((unit) => unit.id === "lorgoshki-junior-1-1");
      // The first hit is the one on the mountain.
      if (onMountain && !coverDamage && onMountain.hp < 10) coverDamage = 10 - onMountain.hp;
      if (game.logs.some((log) => log.en.includes("Tutorial grant"))) granted = true;
    });
    expect(granted).toBe(true);
    expect(infected && revealed).toBe(true);
    expect(coverDamage).toBe(3); // a battered robot v1 against defense 1 + cover 1
    expect(final.cables.every((cable) => !cable.infected)).toBe(true); // rebooted
    expect(final.units.find((unit) => unit.id === "p1")?.kind).toBe("middle");
    expect(final.units.some((unit) => unit.kind === "virus")).toBe(false);
    expect(final.units.find((unit) => unit.id === "e3")?.hp).toBeLessThan(10);
    expect(final.tiles.some((tile) => tile.bridge)).toBe(true);
    expect(final.tech.lorgoshki[2]).toBe(3);
  });

  it("Robots: the virus infects the Lorgoshki cable, the rover ruins the courier, the firmware update works", () => {
    let infected = false, delivered = false, ordered = false;
    const final = playTutorial("robots", (game) => {
      if (game.cables.some((cable) => cable.faction === "lorgoshki" && cable.infected)) infected = true;
      if (game.deliveries.length) ordered = true;
      if (game.units.some((unit) => unit.faction === "lorgoshki" && unit.item)) delivered = true;
    });
    expect(infected).toBe(true);
    expect(ordered && !delivered).toBe(true);
    expect(final.units.find((unit) => unit.id === "p1")?.kind).toBe("workerBotV2");
    expect(final.units.find((unit) => unit.id === "robots-workerBot-1-1")?.coffeeMovementBoost).toBe(true);
    expect(final.bases.every((base) => base.owner !== "lorgoshki")).toBe(true);
    expect(final.tech.robots[0]).toBe(1);
  });

  it("TUTORIAL_NEXT is refused outside a tutorial", async () => {
    const { createGame } = await import("./rules");
    expect(applyCommand(createGame("seed", 8, "lorgoshki"), { type: "TUTORIAL_NEXT" }).ok).toBe(false);
  });
});

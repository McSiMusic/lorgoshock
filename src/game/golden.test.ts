import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Faction, GameCommand, GameState } from "./model";
import { stateHash } from "./testing/hash";
import { playScriptedTurn } from "./testing/scriptedPlayer";

/**
 * Golden replays: a scripted player plays against the built-in AI through the worker protocol.
 * Each file stores every accepted command and the state hash after each END_TURN.
 * Regenerate deliberately with `UPDATE_GOLDEN=1 npm test` when rules legitimately change.
 */
export type GoldenReplay = { seed: string; size: number; faction: Faction; commands: GameCommand[]; hashes: string[] };

const REPLAY_DIR = join(process.cwd(), "src", "game", "replays");
const SCENARIOS: Array<{ seed: string; size: number; faction: Faction; turns: number }> = [
  { seed: "golden-a", size: 8, faction: "lorgoshki", turns: 40 },
  { seed: "golden-b", size: 8, faction: "robots", turns: 40 },
  { seed: "golden-c", size: 16, faction: "lorgoshki", turns: 40 },
  { seed: "golden-d", size: 16, faction: "robots", turns: 40 },
  { seed: "golden-e", size: 24, faction: "lorgoshki", turns: 30 },
  { seed: "golden-f", size: 24, faction: "robots", turns: 30 },
];

async function createWorker() {
  const context: { onmessage: ((event: MessageEvent<GameCommand>) => void) | null; postMessage: (message: { type: string; state?: GameState }) => void } = {
    onmessage: null,
    postMessage: (message) => { last = message; },
  };
  let last: { type: string; state?: GameState } | undefined;
  vi.resetModules();
  vi.stubGlobal("self", context);
  await import("./worker");
  return (command: GameCommand) => {
    context.onmessage!({ data: command } as MessageEvent<GameCommand>);
    return last!;
  };
}

afterEach(() => vi.unstubAllGlobals());

async function record(scenario: (typeof SCENARIOS)[number]): Promise<GoldenReplay> {
  const send = await createWorker();
  const commands: GameCommand[] = [];
  const hashes: string[] = [];
  const start: GameCommand = { type: "START", seed: scenario.seed, size: scenario.size, faction: scenario.faction };
  let state = send(start).state!;
  commands.push(start);
  while (state.status === "running" && state.turn <= scenario.turns) {
    state = playScriptedTurn(state, (command) => {
      const response = send(command);
      if (response.type !== "STATE") return null;
      commands.push(command);
      if (command.type === "END_TURN") hashes.push(stateHash(response.state));
      return response.state!;
    });
  }
  return { seed: scenario.seed, size: scenario.size, faction: scenario.faction, commands, hashes };
}

export async function replayThroughWorker(replay: GoldenReplay): Promise<{ hashes: string[]; errors: number }> {
  const send = await createWorker();
  const hashes: string[] = [];
  let errors = 0;
  for (const command of replay.commands) {
    const response = send(command);
    if (response.type !== "STATE") errors++;
    else if (command.type === "END_TURN") hashes.push(stateHash(response.state));
  }
  return { hashes, errors };
}

describe("golden replays", () => {
  it.each(SCENARIOS)("replays $seed ($size, $faction) to identical state hashes", async (scenario) => {
    const file = join(REPLAY_DIR, `${scenario.seed}.json`);
    if (process.env.UPDATE_GOLDEN === "1" || !existsSync(file)) {
      mkdirSync(REPLAY_DIR, { recursive: true });
      writeFileSync(file, JSON.stringify(await record(scenario)) + "\n");
    }
    const replay = JSON.parse(readFileSync(file, "utf8")) as GoldenReplay;
    expect(replay.hashes.length).toBeGreaterThan(5);
    const result = await replayThroughWorker(replay);
    expect(result.errors).toBe(0);
    expect(result.hashes).toEqual(replay.hashes);
  });
});

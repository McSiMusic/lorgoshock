import { createSession, type PlayCommand } from "./engine";
import { checkInvariants } from "./invariants";
import type { Faction, GameState } from "./model";
import { createGame } from "./rules";
import { stateHash } from "./testing/hash";

/** A whole game: the starting parameters plus every command of both sides, in order. */
export type Replay = { seed: string; size: number; faction: Faction; commands: PlayCommand[] };

export type ReplayResult = { state: GameState; hashes: string[]; errors: Array<{ index: number; command: PlayCommand; error: string }>; violations: string[] };

/** Plays a replay through the engine. Hashes are taken after every END_TURN. */
export function playReplay(replay: Replay, options: { invariants?: boolean } = {}): ReplayResult {
  const state = createGame(replay.seed, replay.size, replay.faction);
  const session = createSession(state);
  const hashes: string[] = [];
  const errors: ReplayResult["errors"] = [];
  const violations: string[] = [];
  replay.commands.forEach((command, index) => {
    const result = session.exec(command);
    if (!result.ok) errors.push({ index, command, error: result.error.en });
    else if (command.type === "END_TURN") hashes.push(stateHash(state));
    if (options.invariants) violations.push(...checkInvariants(state).map((issue) => `#${index} ${command.type}: ${issue}`));
    clearEvents(session.events);
  });
  return { state, hashes, errors, violations };
}

export function clearEvents(events: ReturnType<typeof createSession>["events"]): void {
  for (const list of Object.values(events)) list.length = 0;
}

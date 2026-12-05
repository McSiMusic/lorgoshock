import type { Base, GameState } from "../model";
import { captureZone } from "../rules";

/** A minigame stop in the middle of the green zone: the attempt is guaranteed to succeed. */
export function centreStop(state: GameState, base: Base | string): number {
  const city = typeof base === "string" ? state.bases.find((entry) => entry.id === base)! : base;
  const zone = captureZone(state, city);
  return zone.start + zone.width / 2;
}

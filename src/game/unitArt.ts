import type { Unit } from "./model";

// Every grade has its own look, so a promotion is visible on the map without badges.
// Courier PNGs stay in public/game-art/units for the stage-4 delivery courier but are not used yet.
export const UNIT_ART_FILES = {
  lorgoJuniorMan: "units/mobile-lorgo-junior-man.png",
  lorgoJuniorWoman: "units/mobile-lorgo-junior-woman.png",
  lorgoMiddleMan: "units/mobile-lorgo-middle-man.png",
  lorgoMiddleWoman: "units/mobile-lorgo-middle-woman.png",
  lorgoSeniorMan: "units/mobile-lorgo-senior-man.png",
  lorgoSeniorWoman: "units/mobile-lorgo-senior-woman.png",
  robotWorkerV1: "units/mobile-robot-worker-v1.png",
  robotWorkerV2: "units/mobile-robot-worker-v2.png",
  robotWorkerV3: "units/mobile-robot-worker-v3.png",
  robotVirus: "units/mobile-robot-virus.png",
} as const;

export type UnitArtKey = keyof typeof UNIT_ART_FILES;

export function unitArtKey(unit: Pick<Unit, "kind" | "gender">): UnitArtKey {
  const female = unit.gender === "female";
  switch (unit.kind) {
    case "workerBot": return "robotWorkerV1";
    case "workerBotV2": return "robotWorkerV2";
    case "workerBotV3": return "robotWorkerV3";
    case "virus": return "robotVirus";
    case "junior": return female ? "lorgoJuniorWoman" : "lorgoJuniorMan";
    case "middle": return female ? "lorgoMiddleWoman" : "lorgoMiddleMan";
    case "senior": return female ? "lorgoSeniorWoman" : "lorgoSeniorMan";
  }
}

export function unitPortraitPath(unit: Pick<Unit, "kind" | "gender">): string {
  return `game-art/${UNIT_ART_FILES[unitArtKey(unit)]}`;
}

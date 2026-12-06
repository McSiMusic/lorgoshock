import type { CombatEvent, CourierEvent, Faction, GameState, IncomeEvent, MovementEvent, ResourceEvent } from "../game/model";

/**
 * Sound cues: which sounds a change of the game state makes. Pure (no audio here), so it is tested like the rules
 * and works the same for the player's actions and for every step of the opponent's replayed turn.
 */
export type SoundId =
  | "step" | "hit" | "fired" | "coffeeSplash" | "holdMusic" | "frameworkStrike"
  | "hire" | "promote" | "captureStart" | "captured" | "levelUp" | "research"
  | "infect" | "reboot" | "alarm" | "heal" | "coffee" | "coins" | "bridge" | "harvest"
  | "income" | "courier" | "courierFail" | "geese" | "yourTurn" | "victory" | "defeat";

/** `faction` picks the voice: the same action sounds organic for the Lorgoshki and mechanical for the Robots. */
export type SoundCue = { id: SoundId; faction: Faction };

export type CueEvents = {
  combat?: CombatEvent[];
  movements?: MovementEvent[];
  resources?: ResourceEvent[];
  income?: IncomeEvent[];
  couriers?: CourierEvent[];
};

export function soundCues(before: GameState, after: GameState, events: CueEvents = {}): SoundCue[] {
  const cues: SoundCue[] = [];
  const add = (id: SoundId, faction: Faction) => {
    if (!cues.some((cue) => cue.id === id && cue.faction === faction)) cues.push({ id, faction });
  };
  const unitFaction = (id: string): Faction | undefined =>
    (after.units.find((unit) => unit.id === id) ?? before.units.find((unit) => unit.id === id))?.faction;

  // Steps come from the state, not from movement events: the engine records those only for the opponent's animation.
  const moved = new Map<string, { x: number; y: number }>();
  for (const move of events.movements ?? []) moved.set(move.unitId, move.to);
  const unitsBefore = new Map(before.units.map((unit) => [unit.id, unit]));
  for (const unit of after.units) {
    const previous = unitsBefore.get(unit.id);
    if (previous && (previous.x !== unit.x || previous.y !== unit.y)) moved.set(unit.id, unit);
  }
  for (const [unitId, to] of moved) {
    const faction = unitFaction(unitId);
    if (!faction) continue;
    add("step", faction);
    if (after.tiles[to.y * after.size + to.x]?.geese) add("geese", faction);
  }
  for (const combat of events.combat ?? []) {
    const faction = combat.attacker.faction;
    if (combat.item === "icedCoffee") add("coffeeSplash", faction);
    else if (combat.item === "stun") add("holdMusic", faction);
    else if (combat.item === "framework") add("frameworkStrike", faction);
    else add("hit", faction);
    if (combat.lethal) add("fired", combat.defender.faction);
  }

  const beforeUnits = new Map(before.units.map((unit) => [unit.id, unit]));
  for (const unit of after.units) {
    const previous = beforeUnits.get(unit.id);
    if (!previous) add("hire", unit.faction);
    else {
      if (previous.kind !== unit.kind) add("promote", unit.faction);
      if (unit.hp > previous.hp) add("heal", unit.faction);
      if (unit.revealed && !previous.revealed) add("alarm", unit.faction);
    }
  }

  const beforeBases = new Map(before.bases.map((base) => [base.id, base]));
  for (const base of after.bases) {
    const previous = beforeBases.get(base.id);
    if (!previous) continue;
    if (base.owner && previous.owner !== base.owner) add("captured", base.owner);
    else if (base.owner && base.rank > previous.rank) add("levelUp", base.owner);
    if (base.capture && !previous.capture) add("captureStart", base.capture.faction);
  }

  for (const faction of ["lorgoshki", "robots"] as const) {
    const sum = (state: GameState) => state.tech[faction].reduce((total, level) => total + level, 0);
    if (sum(after) > sum(before)) add("research", faction);
  }

  const beforeCables = new Map(before.cables.map((cable) => [cable.id, cable]));
  for (const cable of after.cables) {
    const previous = beforeCables.get(cable.id);
    if (cable.infected && !previous?.infected) add("infect", cable.infected.faction);
    if (!cable.infected && previous?.infected) add("reboot", cable.faction);
  }

  const visitKey = (visit: { x: number; y: number; unitId: string }) => `${visit.x},${visit.y},${visit.unitId}`;
  const newVisits = (list: GameState["coffeeBreaks"], old: GameState["coffeeBreaks"]) => {
    const known = new Set(old.map(visitKey));
    return list.filter((visit) => !known.has(visitKey(visit)));
  };
  for (const visit of newVisits(after.coffeeBreaks, before.coffeeBreaks)) {
    const faction = unitFaction(visit.unitId);
    if (faction) add("coffee", faction);
  }
  for (const visit of newVisits(after.coinVisits, before.coinVisits)) {
    const faction = unitFaction(visit.unitId);
    if (faction) add("coins", faction);
  }

  after.tiles.forEach((tile, index) => {
    if (tile.bridge && !before.tiles[index]?.bridge) add("bridge", tile.bridge.faction);
  });

  for (const resource of events.resources ?? []) {
    const owner = after.bases.find((base) => base.id === resource.baseId)?.owner;
    if (owner) add("harvest", owner);
  }
  if (events.income?.length) add("income", after.activeFaction);
  for (const courier of events.couriers ?? []) add(courier.failed ? "courierFail" : "courier", "lorgoshki");

  if (before.status === "running" && after.status === "won") add("victory", after.playerFaction);
  if (before.status === "running" && after.status === "lost") add("defeat", after.playerFaction);
  return cues;
}

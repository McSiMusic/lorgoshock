import { UNIT_BY_TIER, UNIT_DEFINITIONS, type GameCommand, type GameState, type Unit } from "../model";
import { canAttack, canHarvest, canMoveTo, cityCapacity, cityOccupancy, damage, gridDistance, healingAmount, hireCost, isUnitUnlocked, movementRange, shortestPath } from "../rules";

export type Send = (command: GameCommand) => GameState | null;

/**
 * A simple deterministic stand-in for a human player, used to record golden replays.
 * It only uses public rules and sends ordinary player commands; rejected commands are skipped.
 */
export function playScriptedTurn(initial: GameState, send: Send): GameState {
  let state = initial;
  const apply = (command: GameCommand) => {
    const next = send(command);
    if (next) state = next;
    for (const pending of [...(state.pendingProgress ?? [])]) {
      const acknowledged = send({ type: "RESOURCE_ARRIVED", id: pending.id });
      if (acknowledged) state = acknowledged;
    }
    return Boolean(next);
  };
  const me = state.playerFaction;

  for (const base of state.bases.filter((entry) => entry.owner === me)) {
    const current = state.bases.find((entry) => entry.id === base.id)!;
    const tile = state.tiles
      .filter((entry) => canHarvest(state, current, entry))
      .sort((a, b) => b.y - a.y || b.x - a.x)[0];
    if (tile && current.rank < 4 && state.tokens[me] >= 6) apply({ type: "HARVEST", x: tile.x, y: tile.y, baseId: current.id });
  }

  for (const id of state.units.filter((unit) => unit.faction === me).map((unit) => unit.id)) {
    const unit = () => state.units.find((entry) => entry.id === id);
    if (!unit()) continue;
    const capture = state.bases.find((base) => base.capture?.unitId === id && base.capture.readyTurn <= state.turn);
    if (capture && apply({ type: "CAPTURE", baseId: capture.id, unitId: id })) continue;
    if (state.coffeeBreaks.some((visit) => visit.unitId === id && visit.readyTurn <= state.turn)
      && apply({ type: "COFFEE", unitId: id, reward: "tokens" })) continue;
    if (state.coinVisits.some((visit) => visit.unitId === id && visit.readyTurn <= state.turn)
      && apply({ type: "COLLECT_COINS", unitId: id })) continue;
    if (attackBest(state, unit()!, apply)) continue;
    const self = unit()!;
    if (self.moved || state.bases.some((base) => base.capture?.unitId === id)
      || state.coffeeBreaks.some((visit) => visit.unitId === id) || state.coinVisits.some((visit) => visit.unitId === id)) continue;
    if (self.hp * 2 <= UNIT_DEFINITIONS[self.kind].maxHp && healingAmount(state, self) > 0 && apply({ type: "HEAL", unitId: id })) continue;
    const target = state.bases
      .filter((base) => base.owner !== me && shortestPath(state, self, base))
      .sort((a, b) => gridDistance(self, a) - gridDistance(self, b) || a.id.localeCompare(b.id))[0];
    if (target) {
      const path = shortestPath(state, self, target) ?? [];
      const range = movementRange(state, self);
      for (let step = Math.min(range, path.length); step > 0; step--) {
        if (canMoveTo(state, self, path[step - 1]) && apply({ type: "MOVE", unitId: id, ...path[step - 1] })) break;
      }
    }
    if (unit()) attackBest(state, unit()!, apply);
  }

  for (const base of state.bases.filter((entry) => entry.owner === me)) {
    if (base.capture || state.units.some((unit) => unit.x === base.x && unit.y === base.y)
      || cityOccupancy(state, base) >= cityCapacity(base)) continue;
    const kind = UNIT_BY_TIER[me].filter((entry) => isUnitUnlocked(state, me, entry)
      && hireCost(state, me, entry) <= state.tokens[me]).at(-1);
    if (kind) apply({ type: "HIRE", baseId: base.id, kind });
  }

  if (state.tokens[me] >= 15) {
    for (const branch of [0, 1, 2]) if (apply({ type: "RESEARCH", branch })) break;
  }
  apply({ type: "END_TURN" });
  return state;
}

function attackBest(state: GameState, unit: Unit, apply: (command: GameCommand) => boolean): boolean {
  const enemy = state.units
    .filter((target) => canAttack(state, unit, target))
    .sort((a, b) => damage(unit, b, state) - damage(unit, a, state) || a.id.localeCompare(b.id))[0];
  return Boolean(enemy && apply({ type: "ATTACK", unitId: unit.id, x: enemy.x, y: enemy.y }));
}

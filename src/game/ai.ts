import { createSession, emptyEvents, type EngineEvents, type EngineOptions, type EngineSession, type PlayCommand } from "./engine";
import { UNIT_BY_TIER, UNIT_DEFINITIONS, type Faction, type GameState } from "./model";
import { availableTechnologyLevels, canAttack, canHarvest, canPromote, cityCapacity, cityOccupancy, damage, gridDistance, hireCost, isExplored, isUnitUnlocked, movementRange, resourceCost, shortestPath, xpToPromote } from "./rules";
import { researchCost } from "./technologies";

/** The branch each faction researches first: it unlocks hiring higher grades. */
const RESEARCH_BRANCH: Record<Faction, number> = { lorgoshki: 0, robots: 0 };
/** Tokens the AI keeps after researching. */
const RESEARCH_RESERVE = 3;

export type AiOptions = {
  /** Acknowledge pending resource progress right after a harvest (headless runs have no star animation). */
  autoAcknowledgeProgress?: boolean;
};

export type AiTurnResult = { commands: PlayCommand[]; rejected: PlayCommand[] };

/**
 * Plays the AI's actions for `faction` on a live session (in place). Does not end the turn.
 * Every action is an ordinary command, so an AI turn can be recorded and replayed.
 * Fog of war: the AI decides only from what its faction has explored — the same rule as for the player
 * (terrain and companies on explored tiles, enemy units standing on explored tiles).
 */
export function playAiTurn(session: EngineSession, faction: Faction, options: AiOptions = {}): AiTurnResult {
  const game = session.state;
  const commands: PlayCommand[] = [];
  const rejected: PlayCommand[] = [];
  if (game.status !== "running" || game.activeFaction !== faction) return { commands, rejected };

  const exec = (command: PlayCommand): boolean => {
    const result = session.exec(command);
    if (!result.ok) {
      rejected.push(command);
      return false;
    }
    commands.push(command);
    if (command.type === "HARVEST" && options.autoAcknowledgeProgress) {
      for (const pending of [...(game.pendingProgress ?? [])]) exec({ type: "RESOURCE_ARRIVED", id: pending.id });
    }
    return true;
  };
  const unitAt = (x: number, y: number) => game.units.find((unit) => unit.x === x && unit.y === y);
  const baseAt = (x: number, y: number) => game.bases.find((base) => base.x === x && base.y === y);
  const bot = faction;
  const known = (at: { x: number; y: number }) => isExplored(game, bot, at);
  /** Whether stepping onto `tile` reveals something new (unit vision is radius 1, 3 from a mountain). */
  const revealsUnknown = (tile: { x: number; y: number; terrain: string }) => {
    const vision = tile.terrain === "mountain" ? 3 : 1;
    for (let dy = -vision; dy <= vision; dy++) for (let dx = -vision; dx <= vision; dx++) {
      const x = tile.x + dx, y = tile.y + dy;
      if (x >= 0 && y >= 0 && x < game.size && y < game.size && !known({ x, y })) return true;
    }
    return false;
  };
  const unknownTiles = game.tiles.filter((tile) => !known(tile));

  // Priority 0: finish ripe takeovers.
  for (const base of game.bases) {
    const unit = game.units.find((candidate) => candidate.id === base.capture?.unitId && candidate.faction === bot);
    if (unit && game.status === "running" && base.capture!.readyTurn <= game.turn && !unit.moved && !unit.attacked) {
      exec({ type: "CAPTURE", baseId: base.id, unitId: unit.id });
    }
  }
  if (game.status !== "running") return { commands, rejected };

  for (const visit of [...game.coinVisits]) {
    const unit = game.units.find((candidate) => candidate.id === visit.unitId && candidate.faction === bot);
    if (unit && visit.readyTurn <= game.turn) exec({ type: "COLLECT_COINS", unitId: unit.id });
  }
  for (const visit of [...game.coffeeBreaks]) {
    const unit = game.units.find((candidate) => candidate.id === visit.unitId && candidate.faction === bot);
    if (!unit || visit.readyTurn > game.turn) continue;
    // Experience only when it makes the visitor promotable right away; otherwise tokens.
    const needed = xpToPromote(unit);
    const promotes = needed !== null && unit.xp < needed && unit.xp + 1 >= needed;
    exec({ type: "COFFEE", unitId: unit.id, reward: promotes ? "experience" : "tokens" });
  }

  const ownedBases = game.bases.filter((base) => base.owner === bot);
  for (const base of ownedBases) {
    const resource = game.tiles
      .filter((tile) => canHarvest(game, base, tile, bot))
      .sort((a, b) => (resourceCost(b) ?? 0) - (resourceCost(a) ?? 0))[0];
    if (resource && base.rank < 4) exec({ type: "HARVEST", x: resource.x, y: resource.y, baseId: base.id });
  }
  for (const base of ownedBases) {
    if (base.capture || unitAt(base.x, base.y) || cityOccupancy(game, base) >= cityCapacity(base)) continue;
    const available = UNIT_BY_TIER[bot].filter((kind) => isUnitUnlocked(game, bot, kind)
      && hireCost(game, bot, kind) <= game.tokens[bot]);
    const kind = available[available.length - 1];
    if (kind) exec({ type: "HIRE", baseId: base.id, kind });
  }
  // Surplus tokens go into the grade technology (Networking / Construction).
  const branch = RESEARCH_BRANCH[bot];
  if (game.tech[bot][branch] < availableTechnologyLevels(bot, branch)
    && game.tokens[bot] >= researchCost(game.tech[bot][branch]) + RESEARCH_RESERVE) exec({ type: "RESEARCH", branch });

  const enemyUnits = game.units.filter((unit) => unit.faction !== bot && known(unit));
  const targets = game.bases.filter((base) => base.owner !== bot && known(base));
  for (const unit of game.units.filter((candidate) => candidate.faction === bot)) {
    // A promotion heals: a healthy unit is promoted right away, a wounded one after its attack.
    if (canPromote(game, unit) && unit.hp >= UNIT_DEFINITIONS[unit.kind].maxHp) exec({ type: "PROMOTE", unitId: unit.id });
    let bestScore = -Infinity;
    const enemies = enemyUnits
      .filter((enemy) => game.units.includes(enemy) && canAttack(game, unit, enemy))
      .map((enemy) => ({ enemy, dealt: damage(unit, enemy, game) }))
      .sort((a, b) => b.dealt - a.dealt);

    if (!enemies.length && unit.hp <= UNIT_DEFINITIONS[unit.kind].maxHp / 2
      && !unit.moved && !unit.attacked
      && !baseAt(unit.x, unit.y)?.capture && !game.coffeeBreaks.some((visit) => visit.unitId === unit.id)
      && !game.coinVisits.some((visit) => visit.unitId === unit.id) && exec({ type: "HEAL", unitId: unit.id })) continue;

    if (!unit.attacked && enemies[0]) {
      const { enemy, dealt } = enemies[0];
      const surviving = enemy.hp > dealt;
      const retaliation = surviving
        ? UNIT_DEFINITIONS[enemy.kind].attack * enemy.hp / UNIT_DEFINITIONS[enemy.kind].maxHp
        : 0;
      const score = dealt * 2 + (dealt >= enemy.hp ? 12 : 0) - (retaliation >= unit.hp ? 30 : retaliation);
      if (score > bestScore) {
        bestScore = score;
        exec({ type: "ATTACK", unitId: unit.id, x: enemy.x, y: enemy.y });
      }
    }
    if (!game.units.includes(unit)) continue;

    if (!unit.moved && game.status === "running" && baseAt(unit.x, unit.y)?.capture?.unitId !== unit.id
      && !game.coinVisits.some((visit) => visit.unitId === unit.id)
      && !game.coffeeBreaks.some((visit) => visit.unitId === unit.id)) {
      const candidates = game.tiles
        .filter((tile) => gridDistance(tile, unit) > 0
          && gridDistance(tile, unit) <= movementRange(game, unit)
          && known(tile) && !unitAt(tile.x, tile.y))
        .map((tile) => {
          const path = shortestPath(game, unit, tile, movementRange(game, unit));
          if (!path?.length) return null;
          // No known target yet: head for the nearest unexplored area instead.
          const distanceToBase = targets.length
            ? Math.min(...targets.map((target) => gridDistance(target, tile)))
            : unknownTiles.length ? Math.min(...unknownTiles.map((target) => gridDistance(target, tile))) : 0;
          const targetBase = baseAt(tile.x, tile.y);
          const score = (targetBase && targetBase.owner !== bot ? 18 : 0)
            + (tile.poi && !tile.poiClaimed ? 7 : 0)
            + (revealsUnknown(tile) ? 4 : 0)
            - distanceToBase * 1.8
            - (enemies.some(({ enemy }) => gridDistance(enemy, tile) <= 1) ? 8 : 0);
          return { tile, path, score };
        })
        .filter((candidate): candidate is NonNullable<typeof candidate> => candidate !== null)
        .sort((a, b) => b.score - a.score);
      if (candidates[0] && (candidates[0].score > bestScore || !Number.isFinite(bestScore))) {
        const choice = candidates[0];
        exec({ type: "MOVE", unitId: unit.id, x: choice.tile.x, y: choice.tile.y });
      }
    }
    if (game.units.includes(unit) && unit.moved && !unit.attacked && game.status === "running") {
      const enemy = game.units
        .filter((candidate) => canAttack(game, unit, candidate))
        .sort((a, b) => damage(unit, b, game) - damage(unit, a, game))[0];
      if (enemy) exec({ type: "ATTACK", unitId: unit.id, x: enemy.x, y: enemy.y });
    }
    if (game.units.includes(unit) && game.status === "running" && canPromote(game, unit)) exec({ type: "PROMOTE", unitId: unit.id });
  }
  return { commands, rejected };
}

/** Pure wrapper: plays the AI's actions for the active side on a copy of the state. Does not end the turn. */
export function runAiTurn(state: GameState, faction: Faction, options: AiOptions & EngineOptions = {}):
  AiTurnResult & { state: GameState; events: EngineEvents } {
  const copy = structuredClone(state);
  const session = createSession(copy, options, emptyEvents());
  const result = playAiTurn(session, faction, options);
  return { ...result, state: copy, events: session.events };
}

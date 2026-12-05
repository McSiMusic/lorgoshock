import { createSession, emptyEvents, type EngineEvents, type EngineOptions, type EngineSession, type PlayCommand } from "./engine";
import { UNIT_BY_TIER, UNIT_DEFINITIONS, type Cable, type Faction, type GameState, type Unit } from "./model";
import {
  availableTechnologyLevels, canAttack, canEnter, canHarvest, canInfect, canMoveTo, canPromote, canReboot, canSecurityCheck,
  cityCapacity, cityOccupancy, damage, gridDistance, hireCost, incomeForRank, isExplored, isUnitUnlocked, isUnitVisibleTo,
  movementRange, resourceCost, shortestPath, virusWarning, xpToPromote,
} from "./rules";
import { researchCost } from "./technologies";

/**
 * Research ladder per faction: the lowest level first, ties in this order.
 * Lorgoshki: Networking (grades) and the security team; Robots: Construction (grades) and StarLinkedIn (viruses).
 */
const RESEARCH_BRANCHES: Record<Faction, number[]> = { lorgoshki: [0, 2], robots: [0, 1] };
/** At most this many viruses at once (and one per two known enemy cables). */
const MAX_VIRUSES = 2;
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
  /** A unit the AI can see on a tile (hidden enemy viruses are not seen: stepping on one is resolved by the engine). */
  const seenUnitAt = (x: number, y: number) => game.units.find((unit) => unit.x === x && unit.y === y && isUnitVisibleTo(game, faction, unit));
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
    const viruses = game.units.filter((unit) => unit.faction === bot && unit.kind === "virus").length;
    const wantVirus = available.includes("virus") && targetCables().length > 0
      && viruses < Math.min(MAX_VIRUSES, Math.ceil(targetCables().length / 2));
    const kind = wantVirus ? "virus" : available.filter((candidate) => candidate !== "virus").at(-1);
    if (kind) exec({ type: "HIRE", baseId: base.id, kind });
  }
  // Surplus tokens go into technologies: the lowest level of the faction's ladder first.
  const branch = RESEARCH_BRANCHES[bot]
    .filter((candidate) => game.tech[bot][candidate] < availableTechnologyLevels(bot, candidate))
    .sort((a, b) => game.tech[bot][a] - game.tech[bot][b])[0];
  if (branch !== undefined && game.tokens[bot] >= researchCost(game.tech[bot][branch]) + RESEARCH_RESERVE) exec({ type: "RESEARCH", branch });

  for (const virus of game.units.filter((unit) => unit.faction === bot && unit.kind === "virus")) playVirus(virus);
  if (game.status !== "running") return { commands, rejected };

  // Own infected cables: the nearest free unit goes to reboot each of them.
  const rebooters = new Map<string, Array<{ x: number; y: number }>>();
  for (const cable of game.cables.filter((entry) => entry.faction === bot && entry.infected)) {
    const cells = cable.cells.filter((cell) => !seenUnitAt(cell.x, cell.y) || seenUnitAt(cell.x, cell.y)?.faction === bot);
    const nearest = game.units
      .filter((unit) => unit.faction === bot && unit.kind !== "virus" && !rebooters.has(unit.id))
      .map((unit) => ({ unit, distance: Math.min(...cells.map((cell) => gridDistance(cell, unit))) }))
      .sort((a, b) => a.distance - b.distance)[0];
    if (nearest && cells.length && nearest.distance <= 6) rebooters.set(nearest.unit.id, cells);
  }
  let securityChecked = false;

  const enemyUnits = game.units.filter((unit) => unit.faction !== bot && isUnitVisibleTo(game, bot, unit));
  const targets = game.bases.filter((base) => base.owner !== bot && known(base));
  for (const unit of game.units.filter((candidate) => candidate.faction === bot && candidate.kind !== "virus")) {
    if (!game.units.includes(unit) || game.status !== "running") continue;
    // A spotted virus first: it has 1 HP and hides again as soon as it moves.
    const spotted = enemyUnits.find((enemy) => enemy.kind === "virus" && game.units.includes(enemy) && canAttack(game, unit, enemy));
    if (spotted && exec({ type: "ATTACK", unitId: unit.id, x: spotted.x, y: spotted.y })) continue;
    if (canReboot(game, unit) && exec({ type: "REBOOT", unitId: unit.id })) continue;
    if (!securityChecked && canSecurityCheck(game, unit) && virusWarning(game, unit) && !unit.moved
      && exec({ type: "SECURITY_CHECK", unitId: unit.id })) {
      securityChecked = true;
      continue;
    }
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
          && known(tile) && !seenUnitAt(tile.x, tile.y))
        .map((tile) => {
          const path = shortestPath(game, unit, tile, movementRange(game, unit));
          if (!path?.length) return null;
          // No known target yet: head for the nearest unexplored area instead.
          const distanceToBase = targets.length
            ? Math.min(...targets.map((target) => gridDistance(target, tile)))
            : unknownTiles.length ? Math.min(...unknownTiles.map((target) => gridDistance(target, tile))) : 0;
          const targetBase = baseAt(tile.x, tile.y);
          const rebootCells = rebooters.get(unit.id);
          const ownCable = game.cables.some((cable) => cable.faction === bot && cable.cells.some((cell) => cell.x === tile.x && cell.y === tile.y));
          const score = rebootCells
            // Rebooter: head for the infected cable instead of the usual targets.
            ? (rebootCells.some((cell) => cell.x === tile.x && cell.y === tile.y) ? 30 : 0) - Math.min(...rebootCells.map((cell) => gridDistance(cell, tile))) * 3
            : (targetBase && targetBase.owner !== bot ? 18 : 0)
            // Security warning: a virus sits within 3 tiles, most likely on one of our cables — step there to bump into it.
            + (ownCable && virusWarning(game, unit) ? 6 : 0)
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

  /** Enemy cables the AI knows of (at least one explored tile) that are not infected yet. */
  function targetCables(): Cable[] {
    return game.cables.filter((cable) => cable.faction !== bot && !cable.infected && cable.cells.some((cell) => known(cell)));
  }

  /** Virus: infect when ready, hide when spotted next to an enemy, otherwise sneak to the most valuable known enemy cable. */
  function playVirus(virus: Unit): void {
    if (game.status !== "running" || !game.units.includes(virus)) return;
    if (canInfect(game, virus)) {
      exec({ type: "INFECT", unitId: virus.id });
      return;
    }
    if (virus.moved || virus.attacked) return;
    const seenEnemies = game.units.filter((unit) => unit.faction !== bot && isUnitVisibleTo(game, bot, unit));
    const threatened = virus.revealed && seenEnemies.some((enemy) => gridDistance(enemy, virus) <= 2);
    if (game.coffeeBreaks.some((visit) => visit.unitId === virus.id) || game.coinVisits.some((visit) => visit.unitId === virus.id)) return;
    const cityValue = (cable: Cable) => cable.baseIds.reduce((sum, id) => sum + incomeForRank(game.bases.find((base) => base.id === id)?.rank ?? 1), 0);
    const goals = targetCables().flatMap((cable) => cable.cells
      .filter((cell) => known(cell) && canEnter(game, virus, cell) && (!seenUnitAt(cell.x, cell.y) || seenUnitAt(cell.x, cell.y) === virus))
      .map((cell) => ({ cell, value: cityValue(cable) })));
    const range = movementRange(game, virus);
    const options = game.tiles
      .filter((tile) => gridDistance(tile, virus) > 0 && gridDistance(tile, virus) <= range && known(tile) && !seenUnitAt(tile.x, tile.y)
        && canMoveTo(game, virus, tile))
      .map((tile) => {
        const nearEnemy = seenEnemies.filter((enemy) => gridDistance(enemy, tile) <= 1).length;
        const goal = goals.find((entry) => entry.cell.x === tile.x && entry.cell.y === tile.y);
        const distance = goals.length ? Math.min(...goals.map((entry) => gridDistance(entry.cell, tile) * 2 - entry.value * 0.5))
          : unknownTiles.length ? Math.min(...unknownTiles.map((entry) => gridDistance(entry, tile))) : 0;
        const score = (goal ? 25 + goal.value : 0) - distance - nearEnemy * (threatened ? 20 : 4)
          + (threatened ? Math.min(...seenEnemies.map((enemy) => gridDistance(enemy, tile))) * 5 : 0)
          + (tile.poi && !tile.poiClaimed ? 3 : 0);
        return { tile, score };
      })
      .sort((a, b) => b.score - a.score);
    if (options[0]) exec({ type: "MOVE", unitId: virus.id, x: options[0].tile.x, y: options[0].tile.y });
  }
}

/** Pure wrapper: plays the AI's actions for the active side on a copy of the state. Does not end the turn. */
export function runAiTurn(state: GameState, faction: Faction, options: AiOptions & EngineOptions = {}):
  AiTurnResult & { state: GameState; events: EngineEvents } {
  const copy = structuredClone(state);
  const session = createSession(copy, options, emptyEvents());
  const result = playAiTurn(session, faction, options);
  return { ...result, state: copy, events: session.events };
}

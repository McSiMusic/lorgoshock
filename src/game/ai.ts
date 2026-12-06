import { createSession, emptyEvents, type EngineEvents, type EngineOptions, type EngineSession, type PlayCommand } from "./engine";
import { DELIVERY_ITEMS, UNIT_BY_TIER, UNIT_DEFINITIONS, type Base, type Cable, type DeliveryItem, type Faction, type GameState, type Tile, type Unit, type UnitKind } from "./model";
import {
  availableTechnologyLevels, bridgeAxis, canAttack, canCounterattack, canEnter, canHarvest, canInfect, canMoveTo, canPromote, canReboot,
  canSecurityCheck, cityCapacity, cityOccupancy, damage, retaliation as counterDamage, gridDistance, hireCost, incomeForRank, isExplored, isUnitUnlocked, isUnitVisibleTo,
  canOrder, movementRange, resourceCost, resourceProgress, roversNear, shortestPath, strikePreview, strikeTargets, throwTargets, virusWarning,
  xpToPromote,
} from "./rules";
import { nextStrategyMemory, strategyProfile, unitStrength } from "./strategy";
import { researchCost } from "./technologies";

/** Fragile ranged robots (9 HP): they keep their distance. */
const FRAGILE = new Set(["chatbot", "framework"]);
/** Units that are not line fighters: hired only on purpose. */
const SPECIAL = new Set<UnitKind>(["virus", "rover", "chatbot", "framework"]);
/** Courier orders per turn and the tokens the AI keeps after an order. */
const MAX_ORDERS = 2;
const ORDER_RESERVE = 2;
/** At most this many defenders answer one threatened company, from at most this far. */
const DEFENDERS_PER_CITY = 3;
const DEFENSE_REACH = 5;

export type AiOptions = {
  /** Acknowledge pending resource progress right after a harvest (headless runs have no star animation). */
  autoAcknowledgeProgress?: boolean;
};

export type AiTurnResult = { commands: PlayCommand[]; rejected: PlayCommand[] };

type Point = { x: number; y: number };

/**
 * Plays the AI's actions for `faction` on a live session (in place). Does not end the turn.
 * Every action is an ordinary command, so an AI turn can be recorded and replayed.
 * Fog of war: the AI decides only from what its faction has explored — the same rule as for the player.
 *
 * The turn follows the priority ladder of the lorgoshock-enemy-ai skill; the current strategy (strategy.ts) tunes it:
 * 0 free and ripe actions · 1 defend companies · 2 lethal attacks · 3 takeovers · 4–5 strategy, expansion · 6 economy.
 * A unit that got a task on a higher rung does not take part in the lower ones.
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
  const bot = faction;
  const running = () => game.status === "running";
  const alive = (unit: Unit) => game.units.includes(unit);
  const unitAt = (x: number, y: number) => game.units.find((unit) => unit.x === x && unit.y === y);
  /** A unit the AI can see on a tile (hidden enemy viruses are not seen: stepping on one is resolved by the engine). */
  const seenUnitAt = (x: number, y: number) => game.units.find((unit) => unit.x === x && unit.y === y && isUnitVisibleTo(game, faction, unit));
  const baseAt = (x: number, y: number) => game.bases.find((base) => base.x === x && base.y === y);
  const known = (at: Point) => isExplored(game, bot, at);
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
  const ownUnits = () => game.units.filter((unit) => unit.faction === bot && unit.kind !== "virus");
  const enemies = () => game.units.filter((unit) => unit.faction !== bot && isUnitVisibleTo(game, bot, unit));
  const ownBases = () => game.bases.filter((base) => base.owner === bot);
  const busyVisit = (unit: Unit) => game.coffeeBreaks.some((visit) => visit.unitId === unit.id)
    || game.coinVisits.some((visit) => visit.unitId === unit.id) || baseAt(unit.x, unit.y)?.capture?.unitId === unit.id;
  /** Units that already have a task this turn. */
  const busy = new Set<string>();
  /** Companies that should hire first (a threatened company nobody could reach). */
  const urgentHire = new Set<string>();

  // Strategy for this turn (recorded as a command so the turn replays exactly).
  const memory = nextStrategyMemory(game, bot, game.ai?.[bot]);
  if (JSON.stringify(memory) !== JSON.stringify(game.ai?.[bot])) exec({ type: "AI_MEMORY", memory });
  const profile = strategyProfile(bot, memory.strategy);
  const weights = profile.weights;

  // ── 0. Free and ripe: takeovers (the minigame is a roll), treasuries, coffee shops.
  for (const base of game.bases) {
    const unit = game.units.find((candidate) => candidate.id === base.capture?.unitId && candidate.faction === bot);
    if (unit && running() && base.capture!.readyTurn <= game.turn && !unit.moved && !unit.attacked) {
      exec({ type: "CAPTURE", baseId: base.id, unitId: unit.id });
      busy.add(unit.id);
    }
  }
  if (!running()) return { commands, rejected };
  for (const visit of [...game.coinVisits]) {
    const unit = game.units.find((candidate) => candidate.id === visit.unitId && candidate.faction === bot);
    if (unit && visit.readyTurn <= game.turn && !unit.moved && !unit.attacked) exec({ type: "COLLECT_COINS", unitId: unit.id });
  }
  for (const visit of [...game.coffeeBreaks]) {
    const unit = game.units.find((candidate) => candidate.id === visit.unitId && candidate.faction === bot);
    if (!unit || visit.readyTurn > game.turn || unit.moved || unit.attacked) continue;
    // Experience only when it makes the visitor promotable right away; otherwise tokens.
    const needed = xpToPromote(unit);
    const promotes = needed !== null && unit.xp < needed && unit.xp + 1 >= needed;
    exec({ type: "COFFEE", unitId: unit.id, reward: promotes ? "experience" : "tokens" });
  }
  for (const virus of game.units.filter((unit) => unit.faction === bot && unit.kind === "virus")) playVirus(virus);
  if (!running()) return { commands, rejected };
  if (bot === "lorgoshki") orderDeliveries();

  // ── 1. Defend companies: an enemy on our company or able to step onto it next turn.
  const threatened = ownBases()
    .map((base) => ({ base, intruders: enemies().filter((enemy) => enemy.kind !== "virus" && gridDistance(enemy, base) <= UNIT_DEFINITIONS[enemy.kind].move) }))
    .filter((entry) => entry.intruders.length)
    .sort((a, b) => Number(Boolean(b.base.capture)) - Number(Boolean(a.base.capture)) || b.base.rank - a.base.rank);
  for (const { base, intruders } of threatened) {
    if (!running()) break;
    let assigned = 0;
    const defenders = ownUnits()
      .filter((unit) => !busy.has(unit.id) && gridDistance(unit, base) <= DEFENSE_REACH && !busyVisit(unit))
      .sort((a, b) => gridDistance(a, base) - gridDistance(b, base));
    for (const defender of defenders) {
      if (assigned >= DEFENDERS_PER_CITY || !running()) break;
      const targets = intruders.filter(alive).sort((a, b) => gridDistance(a, base) - gridDistance(b, base));
      if (!targets.length) break;
      // The capturer is killed at any cost; other intruders only when the trade is acceptable.
      if (strikeFrom(defender, targets, true) || (!defender.moved && moveThenStrike(defender, targets, true))) {
        busy.add(defender.id);
        assigned += 1;
        continue;
      }
      if (!defender.moved && !defender.attacked && stepToward(defender, base, true)) {
        busy.add(defender.id);
        assigned += 1;
      }
    }
    if (!assigned) {
      const hireAt = ownBases()
        .filter((city) => !city.capture && !unitAt(city.x, city.y) && cityOccupancy(game, city) < cityCapacity(city))
        .sort((a, b) => gridDistance(a, base) - gridDistance(b, base))[0];
      if (hireAt) urgentHire.add(hireAt.id);
    }
  }

  // ── 2. Lethal: finish the enemy's last known company, kill enemy units without being killed back.
  const enemyBases = () => game.bases.filter((base) => base.owner !== null && base.owner !== bot && known(base));
  if (enemyBases().length === 1) {
    const last = enemyBases()[0];
    const taker = ownUnits().filter((unit) => !busy.has(unit.id) && canMoveTo(game, unit, last))
      .sort((a, b) => b.hp - a.hp)[0];
    if (taker && exec({ type: "MOVE", unitId: taker.id, x: last.x, y: last.y })) busy.add(taker.id);
  }
  for (const unit of ownUnits()) {
    if (busy.has(unit.id) || !running() || !alive(unit) || unit.attacked || FRAGILE.has(unit.kind)) continue;
    const killable = enemies().filter((enemy) => alive(enemy));
    const now = killable.filter((enemy) => canAttack(game, unit, enemy) && damage(unit, enemy, game) >= enemy.hp);
    if (now.length && strikeFrom(unit, now, false, true)) {
      busy.add(unit.id);
      continue;
    }
    if (!unit.moved && !busyVisit(unit) && moveThenStrike(unit, killable, false, true)) busy.add(unit.id);
  }

  // ── 3. Takeovers: step onto a company this turn (last enemy > enemy > startup close to us).
  for (const unit of ownUnits()) {
    if (busy.has(unit.id) || !running() || !alive(unit) || unit.moved || unit.attacked || busyVisit(unit) || unit.kind === "rover") continue;
    if (onlyDefender(unit)) continue;
    const choice = game.bases
      .filter((base) => base.owner !== bot && base.capture?.faction !== bot && known(base) && canMoveTo(game, unit, base)
        && threatAt(unit, base) < unit.hp)
      .map((base) => ({
        base,
        score: (base.owner === null ? 200 + weights.startup : 500 + weights.enemyCity) + (enemyBases().length === 1 && base.owner !== null ? 500 : 0)
          - (ownBases().length ? Math.min(...ownBases().map((own) => gridDistance(own, base))) * 5 : 0),
      }))
      .sort((a, b) => b.score - a.score)[0];
    if (choice && exec({ type: "MOVE", unitId: unit.id, x: choice.base.x, y: choice.base.y })) {
      busy.add(unit.id);
      const target = enemies().filter((enemy) => alive(enemy) && canAttack(game, unit, enemy))
        .sort((a, b) => damage(unit, b, game) - damage(unit, a, game))[0];
      if (target && running() && attackValue(unit, target) > 0) exec({ type: "ATTACK", unitId: unit.id, x: target.x, y: target.y });
    }
  }

  // ── 4–5. Strategy actions and expansion, unit by unit.
  const rebooters = assignRebooters();
  let securityChecked = false;
  for (const unit of ownUnits()) {
    if (!alive(unit) || !running()) continue;
    if (busy.has(unit.id)) {
      promoteIfReady(unit);
      continue;
    }
    // A spotted virus first: it has 1 HP and hides again as soon as it moves.
    const spotted = enemies().find((enemy) => enemy.kind === "virus" && alive(enemy) && canAttack(game, unit, enemy));
    if (spotted && exec({ type: "ATTACK", unitId: unit.id, x: spotted.x, y: spotted.y })) continue;
    // Chatbot and framework act from range first; afterwards they only reposition.
    if (unit.kind === "chatbot" && stunBest(unit)) continue;
    if (unit.kind === "framework" && strikeBest(unit)) continue;
    if (canReboot(game, unit) && exec({ type: "REBOOT", unitId: unit.id })) continue;
    // A delivered USB stick or capacity cut goes into the best company in range right away.
    if (unit.item && unit.item !== "icedCoffee" && throwAt(unit)) continue;
    if (!securityChecked && canSecurityCheck(game, unit) && virusWarning(game, unit) && !unit.moved
      && exec({ type: "SECURITY_CHECK", unitId: unit.id })) {
      securityChecked = true;
      continue;
    }
    // A promotion heals: a healthy unit is promoted right away, a wounded one after its attack.
    if (canPromote(game, unit) && unit.hp >= UNIT_DEFINITIONS[unit.kind].maxHp) exec({ type: "PROMOTE", unitId: unit.id });

    const inReach = enemies().filter((enemy) => alive(enemy) && canAttack(game, unit, enemy));
    const nearbyThreat = enemies().some((enemy) => alive(enemy) && enemy.kind !== "virus" && gridDistance(enemy, unit) <= 2);
    // Wounded (half HP or less) and nobody close: heal at home, walk home if it is in reach, else heal in place.
    if (!nearbyThreat && unit.hp <= UNIT_DEFINITIONS[unit.kind].maxHp / 2 && !unit.moved && !unit.attacked && !busyVisit(unit)) {
      const home = ownBases().find((base) => base.x === unit.x && base.y === unit.y);
      const reachableHome = ownBases().find((base) => !unitAt(base.x, base.y) && canMoveTo(game, unit, base));
      if (!home && reachableHome && exec({ type: "MOVE", unitId: unit.id, x: reachableHome.x, y: reachableHome.y })) continue;
      if (exec({ type: "HEAL", unitId: unit.id })) continue;
    }

    // Iced coffee: thrown when it finishes someone off, or when nobody is in melee reach.
    if (unit.item === "icedCoffee" && !unit.attacked && throwTargets(game, unit).length
      && (!inReach.length || throwTargets(game, unit).some((cell) => (seenUnitAt(cell.x, cell.y)?.hp ?? 99) <= 4)) && throwAt(unit)) continue;

    // Attack the best target in reach; from a company that could hire, step off first (the hire comes later).
    const best = inReach.map((enemy) => ({ enemy, value: attackValue(unit, enemy) })).sort((a, b) => b.value - a.value)[0];
    let attackedThisTurn = false;
    if (!unit.attacked && best && best.value > 0) {
      const city = ownBases().find((base) => base.x === unit.x && base.y === unit.y);
      if (city && !unit.moved && canHireAt(city)) {
        // The only defender steps off only next to the company: it keeps guarding while the hire takes the tile.
        const step = stepOffAndAttack(unit, best.enemy, onlyDefender(unit) ? city : undefined);
        if (step) attackedThisTurn = true;
      }
      if (!attackedThisTurn && alive(unit) && !unit.attacked) attackedThisTurn = exec({ type: "ATTACK", unitId: unit.id, x: best.enemy.x, y: best.enemy.y });
    }
    if (!alive(unit)) continue;

    // Nobody in reach: step up and hit when the trade is worth it (not only for a kill).
    if (!attackedThisTurn && !inReach.length && !unit.moved && !unit.attacked && running() && !busyVisit(unit) && !onlyDefender(unit)
      && !rebooters.has(unit.id) && moveThenStrike(unit, enemies(), false)) continue;
    if (!unit.moved && running() && !busyVisit(unit) && !onlyDefender(unit)) moveByStrategy(unit, rebooters.get(unit.id), inReach);
    if (alive(unit) && unit.moved && !unit.attacked && running() && unit.item && throwTargets(game, unit).length) throwAt(unit);
    if (alive(unit) && unit.kind === "framework" && !unit.attacked && running()) strikeBest(unit);
    if (alive(unit) && unit.kind === "chatbot" && !unit.attacked && running()) stunBest(unit);
    if (alive(unit) && unit.moved && !unit.attacked && running() && !FRAGILE.has(unit.kind)) {
      const target = enemies().filter((enemy) => alive(enemy) && canAttack(game, unit, enemy))
        .map((enemy) => ({ enemy, value: attackValue(unit, enemy) })).sort((a, b) => b.value - a.value)[0];
      if (target && target.value > 0) exec({ type: "ATTACK", unitId: unit.id, x: target.enemy.x, y: target.enemy.y });
    }
    if (alive(unit)) promoteIfReady(unit);
  }

  // ── 6. Economy, after the units: company tiles are free now.
  // Under pressure the army comes first: hire before the tokens go into harvesting.
  const hireFirst = memory.strategy === "defense" || urgentHire.size > 0;
  if (running() && hireFirst) hire();
  // Cut off by water, nothing else matters: the bridge comes before the rest of the spending.
  if (running()) buildBridge();
  if (running()) harvest();
  if (running() && !hireFirst) hire();
  if (running()) research();
  if (running()) expandHarvestRange();
  return { commands, rejected };

  // ── Helpers ─────────────────────────────────────────────────────────────

  function promoteIfReady(unit: Unit): void {
    if (alive(unit) && running() && canPromote(game, unit)) exec({ type: "PROMOTE", unitId: unit.id });
  }

  /** Expected damage of the wounded enemy hitting back after our blow (0 if it dies or cannot answer). */
  function retaliation(attacker: Unit, enemy: Unit, at: Point = attacker): number {
    const dealt = damage({ ...attacker, ...at }, enemy, game);
    if (dealt >= enemy.hp || !canCounterattack(game, enemy, gridDistance(at, enemy))) return 0;
    return counterDamage({ ...attacker, ...at }, { ...enemy, hp: enemy.hp - dealt }, game);
  }

  /** How good an attack is: damage, kills, fragile targets, the capturer of our company; minus what comes back. */
  function attackValue(attacker: Unit, enemy: Unit, at: Point = attacker, anyCost = false): number {
    const dealt = damage({ ...attacker, ...at }, enemy, game);
    const kill = dealt >= enemy.hp;
    const back = retaliation(attacker, enemy, at);
    const capturer = game.bases.some((base) => base.capture?.unitId === enemy.id && base.owner === bot);
    const value = dealt * 2 + (kill ? 12 + unitStrength(game, enemy) : 0) + (FRAGILE.has(enemy.kind) ? 3 : 0) + (capturer ? 20 : 0)
      + weights.enemyUnit;
    if (anyCost) return value;
    return value - (back >= attacker.hp ? 30 : back * 1.5);
  }

  /** Damage visible enemies could deal to `unit` standing on `tile` next turn (move + range). */
  function threatAt(unit: Unit, tile: Point): number {
    const placed = { ...unit, x: tile.x, y: tile.y };
    return enemies()
      .filter((enemy) => alive(enemy) && enemy.kind !== "virus" && enemy.kind !== "chatbot"
        && gridDistance(enemy, tile) <= UNIT_DEFINITIONS[enemy.kind].move + UNIT_DEFINITIONS[enemy.kind].range)
      .reduce((sum, enemy) => sum + damage(enemy, placed, game), 0);
  }

  /** Attacks the best of `targets` from where the unit stands. */
  function strikeFrom(unit: Unit, targets: Unit[], anyCost: boolean, mustKill = false): boolean {
    if (unit.attacked || !running()) return false;
    const choice = targets
      .filter((enemy) => alive(enemy) && canAttack(game, unit, enemy) && (!mustKill || damage(unit, enemy, game) >= enemy.hp))
      .map((enemy) => ({ enemy, value: attackValue(unit, enemy, unit, anyCost) }))
      .sort((a, b) => b.value - a.value)[0];
    if (!choice || (!anyCost && choice.value <= 0)) return false;
    // Not from a company that could hire: step off next to it, strike, and leave the tile to the hire.
    const city = ownBases().find((base) => base.x === unit.x && base.y === unit.y);
    if (city && !unit.moved && canHireAt(city) && stepOffAndAttack(unit, choice.enemy, city)) return true;
    return exec({ type: "ATTACK", unitId: unit.id, x: choice.enemy.x, y: choice.enemy.y });
  }

  /** Moves within range to a tile from which one of `targets` can be hit, then hits it (kill-only when `mustKill`). */
  function moveThenStrike(unit: Unit, targets: Unit[], anyCost: boolean, mustKill = false): boolean {
    if (unit.moved || unit.attacked || FRAGILE.has(unit.kind) || UNIT_DEFINITIONS[unit.kind].attack <= 0) return false;
    let best: { tile: Point; enemy: Unit; value: number } | null = null;
    for (const tile of reachableTiles(unit)) {
      const placed = { ...unit, x: tile.x, y: tile.y };
      for (const enemy of targets) {
        if (!alive(enemy) || !canAttack(game, placed, enemy)) continue;
        const dealt = damage(placed, enemy, game);
        if (mustKill && dealt < enemy.hp) continue;
        // After the blow the unit stays there: the rest of the enemy must not kill it (unless any cost is accepted).
        const danger = threatAt(unit, tile) - (dealt >= enemy.hp ? damage(enemy, placed, game) : 0);
        if (!anyCost && danger >= unit.hp) continue;
        const value = attackValue(unit, enemy, tile, anyCost) - danger * 0.5;
        if (!best || value > best.value) best = { tile, enemy, value };
      }
    }
    if (!best || (!anyCost && best.value <= 0)) return false;
    if (!exec({ type: "MOVE", unitId: unit.id, x: best.tile.x, y: best.tile.y })) return false;
    if (!alive(unit) || !running() || !alive(best.enemy) || !canAttack(game, unit, best.enemy)) return true;
    exec({ type: "ATTACK", unitId: unit.id, x: best.enemy.x, y: best.enemy.y });
    return true;
  }

  /** "Don't hit from a company that can hire": step to a neighbouring tile that still reaches the enemy, then attack. */
  function stepOffAndAttack(unit: Unit, enemy: Unit, guard?: Point): boolean {
    const tile = reachableTiles(unit)
      .filter((entry) => !baseAt(entry.x, entry.y) && (!guard || gridDistance(entry, guard) <= 1) && canAttack(game, { ...unit, ...entry }, enemy)
        && threatAt(unit, entry) - (damage({ ...unit, ...entry }, enemy, game) >= enemy.hp ? damage(enemy, { ...unit, ...entry }, game) : 0) < unit.hp)
      .sort((a, b) => attackValue(unit, enemy, b) - attackValue(unit, enemy, a))[0];
    if (!tile || attackValue(unit, enemy, tile) <= 0) return false;
    if (!exec({ type: "MOVE", unitId: unit.id, x: tile.x, y: tile.y })) return false;
    if (alive(unit) && alive(enemy) && running() && canAttack(game, unit, enemy)) exec({ type: "ATTACK", unitId: unit.id, x: enemy.x, y: enemy.y });
    return true;
  }

  /** Tiles the unit can move to this turn. */
  function reachableTiles(unit: Unit): Point[] {
    const range = movementRange(game, unit);
    const tiles: Point[] = [];
    for (let dy = -range; dy <= range; dy++) for (let dx = -range; dx <= range; dx++) {
      const tile = { x: unit.x + dx, y: unit.y + dy };
      if ((dx || dy) && tile.x >= 0 && tile.y >= 0 && tile.x < game.size && tile.y < game.size && canMoveTo(game, unit, tile)) tiles.push(tile);
    }
    return tiles;
  }

  /** One move closer to `goal` (onto it when free). `toDefend`: prefer covered tiles next to the goal. */
  function stepToward(unit: Unit, goal: Point, toDefend = false): boolean {
    const tile = reachableTiles(unit)
      .map((entry) => ({ entry, score: -gridDistance(entry, goal) * 3 - (toDefend ? threatAt(unit, entry) * 0.3 : 0)
        + (entry.x === goal.x && entry.y === goal.y ? 4 : 0) }))
      .sort((a, b) => b.score - a.score)[0];
    if (!tile || gridDistance(tile.entry, goal) >= gridDistance(unit, goal)) return false;
    return exec({ type: "MOVE", unitId: unit.id, x: tile.entry.x, y: tile.entry.y });
  }

  /** The only unit guarding a company with an enemy within 2 tiles stays put. */
  function onlyDefender(unit: Unit): boolean {
    const city = ownBases().find((base) => base.x === unit.x && base.y === unit.y);
    if (!city) return false;
    const enemyNear = enemies().some((enemy) => alive(enemy) && enemy.kind !== "virus" && gridDistance(enemy, city) <= 2);
    const company = ownUnits().filter((other) => other.id !== unit.id && gridDistance(other, city) <= 1);
    return enemyNear && !company.length;
  }

  function canHireAt(city: Base): boolean {
    if (city.capture || cityOccupancy(game, city) >= cityCapacity(city)) return false;
    return UNIT_BY_TIER[bot].some((kind) => !SPECIAL.has(kind) && isUnitUnlocked(game, bot, kind) && hireCost(game, bot, kind) <= game.tokens[bot]);
  }

  /** Expansion and strategy movement: the profile weights decide where a free unit goes. */
  function moveByStrategy(unit: Unit, rebootCells: Point[] | undefined, inReach: Unit[]): void {
    const live = enemies().filter(alive);
    const startups = game.bases.filter((base) => base.owner === null && known(base) && base.capture?.faction !== bot);
    const rivals = game.bases.filter((base) => base.owner !== null && base.owner !== bot && known(base));
    const homes = ownBases();
    // Where the unit is heading: the closest weighted goal (startups and enemy companies), or the fog when none is known.
    const goalDistance = (tile: Point) => {
      const options = [
        ...startups.map((base) => gridDistance(base, tile) - weights.startup / 6),
        ...rivals.map((base) => gridDistance(base, tile) - weights.enemyCity / 6),
      ];
      if (options.length) return Math.min(...options);
      return unknownTiles.length ? Math.min(...unknownTiles.map((entry) => gridDistance(entry, tile))) : 0;
    };
    // Aggressive strategies (and a stronger army) fear the front line less.
    const caution = 1 / (1 + weights.enemyUnit * 0.4);
    const candidates = reachableTiles(unit).map((tile) => {
      const tileInfo = game.tiles[tile.y * game.size + tile.x];
      const targetBase = baseAt(tile.x, tile.y);
      const ownCable = game.cables.some((cable) => cable.faction === bot && cable.cells.some((cell) => cell.x === tile.x && cell.y === tile.y));
      const threat = threatAt(unit, tile);
      const homeDistance = homes.length ? Math.min(...homes.map((base) => gridDistance(base, tile))) : 0;
      const enemyDistance = live.length ? Math.min(...live.map((enemy) => gridDistance(enemy, tile))) : 0;
      const score = rebootCells
        // Rebooter: head for the infected cable instead of the usual targets.
        ? (rebootCells.some((cell) => cell.x === tile.x && cell.y === tile.y) ? 30 : 0) - Math.min(...rebootCells.map((cell) => gridDistance(cell, tile))) * 3
        : (targetBase && targetBase.owner !== bot ? (targetBase.owner === null ? weights.startup : weights.enemyCity) : 0)
          // Security warning: a virus sits within 3 tiles, most likely on one of our cables — step there to bump into it.
          + (ownCable && virusWarning(game, unit) ? 6 + weights.guard / 2 : 0)
          + (tileInfo?.poi && !tileInfo.poiClaimed ? weights.poi : 0)
          // Rover: a wall that ruins deliveries — stand where many enemies are within 2 tiles.
          // A seen enemy waiting for a courier is worth more: the order arrives next turn unless a rover is near.
          + (unit.kind === "rover" ? live.filter((enemy) => gridDistance(enemy, tile) <= 2)
            .reduce((sum, enemy) => sum + (game.deliveries.some((entry) => entry.unitId === enemy.id) ? 17 : 5), 0) - homeDistance : 0)
          // Chatbot / framework: an enemy within reach but not next to it.
          + (FRAGILE.has(unit.kind) ? fragileScore(unit, tile) : 0)
          + (tileInfo && revealsUnknown(tileInfo) ? weights.explore / 2 : 0)
          - goalDistance(tile) * 1.8
          - (live.length && weights.enemyUnit > 0 && !FRAGILE.has(unit.kind) ? enemyDistance * weights.enemyUnit * 0.5 : 0)
          - Math.max(0, homeDistance - 2) * weights.guard
          - (inReach.some((enemy) => gridDistance(enemy, tile) <= 1) ? 8 : 0)
          - (threat >= unit.hp ? 12 : threat * 0.4) * caution;
      return { tile, score };
    }).sort((a, b) => b.score - a.score);
    // "Don't waste the turn": a free unit always heads somewhere (the best tile already weighs the danger).
    if (candidates[0]) exec({ type: "MOVE", unitId: unit.id, x: candidates[0].tile.x, y: candidates[0].tile.y });
  }

  /** Own infected cables and sabotaged companies: the nearest free unit goes to reboot each of them. */
  function assignRebooters(): Map<string, Point[]> {
    const rebooters = new Map<string, Point[]>();
    for (const cable of game.cables.filter((entry) => entry.faction === bot && entry.infected)) {
      const cells = cable.cells.filter((cell) => !seenUnitAt(cell.x, cell.y) || seenUnitAt(cell.x, cell.y)?.faction === bot);
      const nearest = ownUnits()
        .filter((unit) => !busy.has(unit.id) && !rebooters.has(unit.id))
        .map((unit) => ({ unit, distance: Math.min(...cells.map((cell) => gridDistance(cell, unit))) }))
        .sort((a, b) => a.distance - b.distance)[0];
      if (nearest && cells.length && nearest.distance <= 6 + weights.guard / 4) rebooters.set(nearest.unit.id, cells);
    }
    for (const base of game.bases.filter((entry) => entry.owner === bot && (entry.usb || entry.capacityCut))) {
      if (game.units.some((unit) => unit.faction === bot && unit.x === base.x && unit.y === base.y)) continue;
      const nearest = ownUnits()
        .filter((unit) => !busy.has(unit.id) && !rebooters.has(unit.id))
        .map((unit) => ({ unit, distance: gridDistance(unit, base) }))
        .sort((a, b) => a.distance - b.distance)[0];
      if (nearest && nearest.distance <= 4) rebooters.set(nearest.unit.id, [{ x: base.x, y: base.y }]);
    }
    return rebooters;
  }

  /** Resources: the best progress per token first, while the company can still grow. */
  function harvest(): void {
    for (const base of ownBases()) {
      const resource = game.tiles
        .filter((tile) => canHarvest(game, base, tile, bot))
        .sort((a, b) => resourceProgress(b) / (resourceCost(b) ?? 99) - resourceProgress(a) / (resourceCost(a) ?? 99)
          || (resourceCost(b) ?? 0) - (resourceCost(a) ?? 0))[0];
      if (resource && base.rank < 4) exec({ type: "HARVEST", x: resource.x, y: resource.y, baseId: base.id });
    }
  }

  /** With tokens to spare after hiring and research: widen the harvest area of a company that has nothing left to harvest. */
  function expandHarvestRange(): void {
    for (const base of ownBases()) {
      const left = game.tiles.some((tile) => gridDistance(tile, base) <= Math.floor(base.resourceRange / 2) && resourceCost(tile) !== null
        && tile.territoryBaseId === base.id);
      if (!left && base.resourceRange === 3 && base.rank < 4 && !base.capture && game.tokens[bot] >= 10 + profile.reserve + 4) {
        exec({ type: "EXPAND_HARVEST_RANGE", baseId: base.id });
      }
    }
  }

  /** Hiring by the strategy's plan: threatened spots first, specials when the situation calls for them, then line units. */
  function hire(): void {
    const seenEnemies = enemies().length;
    const own = (kind: UnitKind) => game.units.filter((unit) => unit.faction === bot && unit.kind === kind).length;
    const cap = (kind: UnitKind) => profile.specials[kind] ?? 0;
    const bases = [...ownBases()].sort((a, b) => Number(urgentHire.has(b.id)) - Number(urgentHire.has(a.id)));
    for (const base of bases) {
      if (!running() || base.capture || unitAt(base.x, base.y) || cityOccupancy(game, base) >= cityCapacity(base)) continue;
      const available = UNIT_BY_TIER[bot].filter((kind) => isUnitUnlocked(game, bot, kind) && hireCost(game, bot, kind) <= game.tokens[bot]);
      const cables = targetCables().length;
      const wantVirus = available.includes("virus") && cables > 0 && own("virus") < Math.min(cap("virus"), Math.ceil(cables / 2) + (cap("virus") > 2 ? 1 : 0));
      const wantRover = available.includes("rover") && seenEnemies > 0 && own("rover") < Math.min(cap("rover"), Math.ceil(seenEnemies / 3));
      const supportCap = (kind: UnitKind) => Math.min(cap(kind), Math.ceil(seenEnemies / 3));
      const wantFramework = available.includes("framework") && seenEnemies >= 2 && own("framework") < supportCap("framework");
      const wantChatbot = available.includes("chatbot") && seenEnemies > 0 && own("chatbot") < supportCap("chatbot");
      const line = available.filter((kind) => !SPECIAL.has(kind));
      // Urgent spots and enemies in sight want the strongest fighter; otherwise the profile decides.
      const lineKind = profile.bestGrade || urgentHire.has(base.id) || seenEnemies > ownUnits().length ? line.at(-1) : line[0];
      const kind = urgentHire.has(base.id) ? lineKind
        : wantVirus ? "virus" : wantRover ? "rover" : wantFramework ? "framework" : wantChatbot ? "chatbot" : lineKind;
      if (kind) exec({ type: "HIRE", baseId: base.id, kind });
    }
  }

  /** Research by the strategy's plan: the first unreached target, otherwise the lowest level of any branch. */
  function research(): void {
    const levels = game.tech[bot];
    const target = profile.research.find(([branch, level]) => levels[branch] < level && level <= availableTechnologyLevels(bot, branch));
    const branch = target?.[0] ?? [0, 1, 2]
      .filter((candidate) => levels[candidate] < availableTechnologyLevels(bot, candidate))
      .sort((a, b) => levels[a] - levels[b])[0];
    if (branch !== undefined && game.tokens[bot] >= researchCost(levels[branch]) + profile.reserve) exec({ type: "RESEARCH", branch });
  }

  /**
   * A bridge when water cuts every unit off from every known goal (startups, enemy companies): the explored water tile
   * that opens a land route to the nearest goal.
   */
  function buildBridge(): void {
    const goals = game.bases.filter((base) => base.owner !== bot && known(base));
    const units = ownUnits();
    if (!goals.length || !units.length || game.tokens[bot] < 5 + profile.reserve) return;
    const blocked = (tile: Tile) => !known(tile);
    const reachable = (tiles: Tile[]) => units.some((unit) => goals.some((goal) => shortestPath({ size: game.size, tiles }, unit, goal, Infinity, blocked)));
    if (reachable(game.tiles)) return;
    const builder = ownBases().find((base) => !base.capture);
    if (!builder) return;
    const candidates = game.tiles
      .filter((tile) => tile.terrain === "water" && known(tile) && bridgeAxis(game, builder, tile, bot))
      .map((tile) => ({ tile, score: Math.min(...units.map((unit) => gridDistance(unit, tile))) + Math.min(...goals.map((goal) => gridDistance(goal, tile))) }))
      .sort((a, b) => a.score - b.score)
      .slice(0, 8);
    for (const { tile } of candidates) {
      const axis = bridgeAxis(game, builder, tile, bot)!;
      const tiles = game.tiles.map((entry) => (entry === tile ? { ...entry, bridge: { axis, faction: bot } } : entry));
      if (reachable(tiles)) {
        exec({ type: "BUILD_BRIDGE", x: tile.x, y: tile.y, baseId: builder.id });
        return;
      }
    }
  }

  /** Chatbot: stun the most dangerous enemy in reach, preferring one next to our units or our companies. */
  function stunBest(chatbot: Unit): boolean {
    const target = enemies()
      .filter((enemy) => alive(enemy) && canAttack(game, chatbot, enemy))
      .map((enemy) => ({
        enemy,
        score: unitStrength(game, enemy)
          + (game.units.some((own) => own.faction === bot && gridDistance(own, enemy) <= 1) ? 3 : 0)
          + (ownBases().some((base) => gridDistance(base, enemy) <= 2) ? 3 : 0),
      }))
      .sort((a, b) => b.score - a.score)[0];
    return Boolean(target && exec({ type: "ATTACK", unitId: chatbot.id, x: target.enemy.x, y: target.enemy.y }));
  }

  /** Framework: the centre with the best expected result against visible enemies (no blind shots into the fog). */
  function strikeBest(framework: Unit): boolean {
    let best: { x: number; y: number; score: number } | null = null;
    for (const cell of strikeTargets(game, framework)) {
      const hits = strikePreview(game, framework, cell);
      if (!hits.length) continue;
      const score = hits.reduce((sum, hit) => sum + hit.damage + (hit.damage >= hit.unit.hp ? 12 : 0) + hit.xpLoss * 2
        + (xpToPromote(hit.unit) !== null && hit.unit.xp >= (xpToPromote(hit.unit) ?? 99) - 1 ? 2 : 0), 0);
      if (!best || score > best.score) best = { ...cell, score };
    }
    return Boolean(best && exec({ type: "ATTACK", unitId: framework.id, x: best.x, y: best.y }));
  }

  /** Where a fragile ranged robot wants to stand: an enemy within 2..range tiles, nobody adjacent. */
  function fragileScore(unit: Unit, tile: Point): number {
    const range = UNIT_DEFINITIONS[unit.kind].range;
    const live = enemies().filter(alive);
    const inReach = live.some((enemy) => gridDistance(enemy, tile) >= 2 && gridDistance(enemy, tile) <= range);
    const adjacent = live.filter((enemy) => gridDistance(enemy, tile) <= 1).length;
    return (inReach ? 8 : 0) - adjacent * 10;
  }

  /** Throws the held item at its best target in range: coffee at the weakest enemy, a USB stick / capacity cut at the best company. */
  function throwAt(unit: Unit): boolean {
    const cells = throwTargets(game, unit);
    if (!cells.length || !unit.item) return false;
    const item = unit.item;
    const value = (cell: Point): number => {
      if (item === "icedCoffee") return -(seenUnitAt(cell.x, cell.y)?.hp ?? 99);
      const base = baseAt(cell.x, cell.y)!;
      if (item === "usb") return (base.usb ? -10 : 0) + incomeForRank(base.rank);
      return (base.capacityCut ? -10 : 0) + (cityOccupancy(game, base) >= cityCapacity(base) ? 5 : 0) + base.rank;
    };
    const target = [...cells].sort((a, b) => value(b) - value(a))[0];
    return exec({ type: "THROW", unitId: unit.id, x: target.x, y: target.y });
  }

  /** Lorgoshki courier orders, in the strategy's order of preference, each only when it has a use right now. */
  function orderDeliveries(): void {
    let orders = 0;
    const seen = enemies();
    const rivalBases = game.bases.filter((base) => base.owner !== null && base.owner !== bot && known(base));
    const affordable = (item: DeliveryItem) => game.tokens[bot] - DELIVERY_ITEMS[item].cost >= ORDER_RESERVE;
    for (const unit of ownUnits()) {
      if (orders >= MAX_ORDERS || !running()) return;
      // A known rover within 2 tiles would just take the order.
      if (roversNear(game, bot, unit, bot).length) continue;
      const enemyNear = seen.some((enemy) => gridDistance(enemy, unit) <= 4);
      const cityNear = (pick: (base: Base) => boolean) => rivalBases.some((base) => gridDistance(base, unit) <= 4 && pick(base));
      const useful: Record<DeliveryItem, boolean> = {
        medkit: unit.hp <= UNIT_DEFINITIONS[unit.kind].maxHp / 2 && enemyNear,
        // A full company hurts most from a capacity cut (no more hiring); otherwise a USB stick halves the income.
        capacityCut: cityNear((base) => !base.capacityCut && cityOccupancy(game, base) >= cityCapacity(base)),
        usb: cityNear((base) => !base.usb),
        icedCoffee: enemyNear,
      };
      const wanted = profile.orders.find((item) => useful[item] && canOrder(game, unit, item) && affordable(item));
      if (wanted && exec({ type: "ORDER", unitId: unit.id, item: wanted })) orders += 1;
    }
  }

  /** Enemy cables the AI knows of (at least one explored tile) that are not infected yet. */
  function targetCables(): Cable[] {
    return game.cables.filter((cable) => cable.faction !== bot && !cable.infected && cable.cells.some((cell) => known(cell)));
  }

  /** Virus: infect when ready, hide when spotted next to an enemy, otherwise sneak to the most valuable known enemy cable. */
  function playVirus(virus: Unit): void {
    if (!running() || !alive(virus)) return;
    if (canInfect(game, virus)) {
      exec({ type: "INFECT", unitId: virus.id });
      return;
    }
    if (virus.moved || virus.attacked) return;
    const seen = enemies();
    const threatened = virus.revealed && seen.some((enemy) => gridDistance(enemy, virus) <= 2);
    if (game.coffeeBreaks.some((visit) => visit.unitId === virus.id) || game.coinVisits.some((visit) => visit.unitId === virus.id)) return;
    const cityValue = (cable: Cable) => cable.baseIds.reduce((sum, id) => sum + incomeForRank(game.bases.find((base) => base.id === id)?.rank ?? 1), 0);
    const goals = targetCables().flatMap((cable) => cable.cells
      .filter((cell) => known(cell) && canEnter(game, virus, cell) && (!seenUnitAt(cell.x, cell.y) || seenUnitAt(cell.x, cell.y) === virus))
      .map((cell) => ({ cell, value: cityValue(cable) })));
    const range = movementRange(game, virus);
    const choices = game.tiles
      .filter((tile) => gridDistance(tile, virus) > 0 && gridDistance(tile, virus) <= range && known(tile) && !seenUnitAt(tile.x, tile.y)
        && canMoveTo(game, virus, tile))
      .map((tile) => {
        const nearEnemy = seen.filter((enemy) => gridDistance(enemy, tile) <= 1).length;
        const goal = goals.find((entry) => entry.cell.x === tile.x && entry.cell.y === tile.y);
        const distance = goals.length ? Math.min(...goals.map((entry) => gridDistance(entry.cell, tile) * 2 - entry.value * 0.5))
          : unknownTiles.length ? Math.min(...unknownTiles.map((entry) => gridDistance(entry, tile))) : 0;
        const score = (goal ? 25 + goal.value : 0) - distance - nearEnemy * (threatened ? 20 : 4)
          + (threatened ? Math.min(...seen.map((enemy) => gridDistance(enemy, tile))) * 5 : 0)
          + (tile.poi && !tile.poiClaimed ? 3 : 0);
        return { tile, score };
      })
      .sort((a, b) => b.score - a.score);
    if (choices[0]) exec({ type: "MOVE", unitId: virus.id, x: choices[0].tile.x, y: choices[0].tile.y });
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

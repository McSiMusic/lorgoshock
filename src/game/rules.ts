import {
  CAPTURE_BONUS_WIDTH,
  CAPTURE_ZONE_BY_RANK,
  CAPTURE_ZONE_MAX,
  CAPTURE_ZONE_STEP,
  DELIVERY_ITEMS,
  FRAMEWORK_AREA,
  GRADE_LINE,
  MAP_SIZES,
  ROVER_RADIUS,
  THROW_RANGE,
  UNIT_BY_TIER,
  UNIT_DEFINITIONS,
  XP_TO_PROMOTE,
  type Base,
  type Cable,
  type DeliveryItem,
  type Faction,
  type GameState,
  type Terrain,
  type Tile,
  type Unit,
  type UnitKind,
} from "./model";
import { hash, makeCityName, makeIdentity } from "./names";
import { IMPLEMENTED_TECHNOLOGY_LEVELS, SECURITY_BRANCH, STARLINKEDIN_BRANCH } from "./technologies";
import { claimCityTerritory } from "./territory";

export function seededRandom(seed: string): () => number {
  let state = 0x811c9dc5;
  for (const char of seed) state = Math.imul(state ^ char.charCodeAt(0), 0x01000193);
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** Attack scaled by the attacker's remaining health. */
export function effectiveAttack(_state: GameState, attacker: Unit): number {
  return UNIT_DEFINITIONS[attacker.kind].attack * attacker.hp / UNIT_DEFINITIONS[attacker.kind].maxHp;
}

/** Construction 1 (IP68) adds this much defense to robots. */
export const IP68_DEFENSE = 0.5;

/** Base defense plus technology bonuses (Construction 1 — IP68). */
export function effectiveDefense(state: GameState, unit: Unit): number {
  return UNIT_DEFINITIONS[unit.kind].defense + (unit.faction === "robots" && state.tech.robots[0] >= 1 ? IP68_DEFENSE : 0);
}

export function attackRange(_state: GameState, unit: Unit): number {
  return UNIT_DEFINITIONS[unit.kind].range;
}

export function hireCost(_state: GameState, _faction: Faction, kind: UnitKind): number {
  return UNIT_DEFINITIONS[kind].cost;
}

/** Whether the faction's research unlocks hiring this unit (city level does not matter). */
export function isUnitUnlocked(state: Pick<GameState, "tech">, faction: Faction, kind: UnitKind): boolean {
  const unlock = UNIT_DEFINITIONS[kind].unlockTech;
  return UNIT_BY_TIER[faction].includes(kind) && (!unlock || state.tech[faction][unlock.branch] >= unlock.level);
}

export function availableTechnologyLevels(faction: Faction, branch: number): number {
  return IMPLEMENTED_TECHNOLOGY_LEVELS[faction][branch] ?? 0;
}

/** Cover (forest, mountain, own company) multiplies the defense force. */
export const COVER_BONUS = 1.5;
/** Scale of the combat formula: a blow is a share of `stat × DAMAGE_SCALE`. */
export const DAMAGE_SCALE = 4.5;

/** Defense force: defense × hp/maxHp, ×1.5 in cover. Wounded units defend weaker. */
export function defenseForce(state: GameState, unit: Unit): number {
  return effectiveDefense(state, unit) * unit.hp / UNIT_DEFINITIONS[unit.kind].maxHp * (hasCover(state, unit) ? COVER_BONUS : 1);
}

/**
 * Combat in the style of The Battle of Polytopia. The attacker's attack force and the defender's defense force
 * split the blow: damage = round(attackForce / (attackForce + defenseForce) × attack × 4.5), clamped to [1, defender hp].
 * The defender's own attack does not matter here; it hits back with its defense (see `retaliation`).
 */
export function damage(attacker: Unit, defender: Unit, state: GameState): number {
  const attack = effectiveAttack(state, attacker);
  const defense = defenseForce(state, defender);
  if (attack <= 0) return 0;
  const raw = attack / (attack + defense) * UNIT_DEFINITIONS[attacker.kind].attack * DAMAGE_SCALE;
  return Math.max(1, Math.min(defender.hp, Math.round(raw)));
}

/**
 * The counterattack of `defender` (already wounded by the blow) on `attacker`:
 * round(defenseForce / (attackForce + defenseForce) × defense × 4.5), clamped to [0, attacker hp].
 * A sturdy unit (high defense, like the rover) answers hard even with a weak attack; 0 means no counterattack.
 */
export function retaliation(attacker: Unit, defender: Unit, state: GameState): number {
  const attack = effectiveAttack(state, attacker);
  const defense = defenseForce(state, defender);
  if (defense <= 0) return 0;
  const raw = defense / (attack + defense) * effectiveDefense(state, defender) * DAMAGE_SCALE;
  return Math.max(0, Math.min(attacker.hp, Math.round(raw)));
}

/** Grade index of a unit in its faction's grade line, or -1 if the unit has no grades. */
export function gradeIndex(unit: Pick<Unit, "faction" | "kind">): number {
  return GRADE_LINE[unit.faction].indexOf(unit.kind);
}

/** The next grade's kind, or null on the last grade / outside the line. */
export function nextGrade(unit: Pick<Unit, "faction" | "kind">): UnitKind | null {
  const index = gradeIndex(unit);
  return index >= 0 && index < GRADE_LINE[unit.faction].length - 1 ? GRADE_LINE[unit.faction][index + 1] : null;
}

/** Experience needed for the next grade, or null when the unit cannot be promoted further. */
export function xpToPromote(unit: Pick<Unit, "faction" | "kind">): number | null {
  return nextGrade(unit) ? XP_TO_PROMOTE[gradeIndex(unit)] ?? null : null;
}

export function canPromote(state: Pick<GameState, "status">, unit: Unit): boolean {
  const needed = xpToPromote(unit);
  return state.status === "running" && needed !== null && unit.xp >= needed;
}

export function hasTerrainCover(state: Pick<GameState, "size" | "tiles">, unit: Unit): boolean {
  const tile = state.tiles[unit.y * state.size + unit.x];
  return Boolean(tile && (tile.terrain === "mountain"
    || (tile.terrain === "forest" && (!tile.poiClaimed || tile.poi))));
}

export function hasCover(state: Pick<GameState, "size" | "tiles" | "bases">, unit: Unit): boolean {
  const base = state.bases.find((entry) => entry.x === unit.x && entry.y === unit.y);
  return base ? base.owner === unit.faction && !base.capture : hasTerrainCover(state, unit);
}

export function incomeForRank(rank: number): number {
  return [0, 2, 3, 4, 5][Math.min(4, Math.max(1, Math.floor(rank)))] ?? 2;
}

export function progressToNextRank(rank: number): number {
  return rank >= 4 ? 4 : rank + 1;
}

export function gridDistance(first: { x: number; y: number }, second: { x: number; y: number }): number {
  return Math.max(Math.abs(first.x - second.x), Math.abs(first.y - second.y));
}

export function movementRange(state: Pick<GameState, "turn">, unit: Unit): number {
  return UNIT_DEFINITIONS[unit.kind].move * (unit.coffeeMovementBoost || unit.coffeeBoostTurn === state.turn ? 2 : 1);
}

/** Units a company can keep: level + 1, minus 1 while a capacity cut (Delivery 2) is active. */
export function cityCapacity(base: Base): number {
  return Math.max(0, base.rank + 1 - (base.capacityCut ? 1 : 0));
}

export function cityOccupancy(state: Pick<GameState, "units">, base: Base): number {
  return state.units.filter((unit) => unit.homeBaseId === base.id && unit.faction === base.owner).length;
}

/**
 * A unit attack on a unit. The chatbot's "attack" stuns instead (a target already stunned or recovering is immune);
 * the framework strikes a tile instead (see canStrikeAt).
 */
export function canAttack(state: GameState, attacker: Unit, defender: Unit): boolean {
  return state.status === "running" && attacker.kind !== "framework"
    && attacker.faction !== defender.faction && !attacker.attacked
    && UNIT_DEFINITIONS[attacker.kind].attack > 0
    && isUnitVisibleTo(state, attacker.faction, defender)
    && gridDistance(attacker, defender) <= attackRange(state, attacker)
    && (attacker.kind !== "chatbot" || !defender.stun);
}

/** Whether `unit` answers an attack from `distance`: stunned units, chatbots and frameworks never counterattack. */
export function canCounterattack(state: GameState, unit: Unit, distance: number): boolean {
  return unit.stun !== "stunned" && unit.kind !== "chatbot" && unit.kind !== "framework"
    && UNIT_DEFINITIONS[unit.kind].attack > 0 && attackRange(state, unit) >= distance;
}

/** A framework strike centre: any tile 1..range away, even in the fog or empty (someone may be hiding there). */
export function canStrikeAt(state: GameState, unit: Unit, at: { x: number; y: number }): boolean {
  return state.status === "running" && unit.kind === "framework" && !unit.attacked && unit.faction === state.activeFaction
    && inBounds(at.x, at.y, state.size) && gridDistance(unit, at) >= 1 && gridDistance(unit, at) <= attackRange(state, unit);
}

export function strikeTargets(state: GameState, unit: Unit): Array<{ x: number; y: number }> {
  if (unit.kind !== "framework" || unit.attacked) return [];
  return state.tiles.filter((tile) => canStrikeAt(state, unit, tile)).map(({ x, y }) => ({ x, y }));
}

/** Tiles of the 3×3 strike zone around a centre (clipped to the map). */
export function strikeArea(state: Pick<GameState, "size">, at: { x: number; y: number }): Array<{ x: number; y: number }> {
  const cells: Array<{ x: number; y: number }> = [];
  for (let dy = -FRAMEWORK_AREA; dy <= FRAMEWORK_AREA; dy++) for (let dx = -FRAMEWORK_AREA; dx <= FRAMEWORK_AREA; dx++) {
    if (inBounds(at.x + dx, at.y + dy, state.size)) cells.push({ x: at.x + dx, y: at.y + dy });
  }
  return cells;
}

/** Full damage in the centre, half (rounded down, at least 1) on the ring around it. */
export function strikeDamage(state: GameState, attacker: Unit, target: Unit, center: { x: number; y: number }): number {
  const full = damage(attacker, target, state);
  return target.x === center.x && target.y === center.y ? full : Math.max(1, Math.floor(full / 2));
}

export type StrikeHit = { unit: Unit; damage: number; xpLoss: number };

/** Enemy units a strike hits (all of them, or only those `attacker`'s side sees — for previews and the AI). */
export function strikeHits(state: GameState, attacker: Unit, at: { x: number; y: number }, seenOnly = false): StrikeHit[] {
  return state.units
    .filter((unit) => unit.faction !== attacker.faction && gridDistance(unit, at) <= FRAMEWORK_AREA
      && (!seenOnly || isUnitVisibleTo(state, attacker.faction, unit)))
    .map((unit) => ({ unit, damage: strikeDamage(state, attacker, unit, at), xpLoss: unit.xp > 0 ? 1 : 0 }));
}

/** What the attacker's side can expect from a strike (visible enemies only: no peeking into the fog). */
export function strikePreview(state: GameState, attacker: Unit, at: { x: number; y: number }): StrikeHit[] {
  return strikeHits(state, attacker, at, true);
}

type Localized = { ru: string; en: string };

/** "Sell yourself": green zone width for the next attempt (company level, +6% per failed attempt, capped). */
export function captureZoneWidth(base: Pick<Base, "rank" | "capture">): number {
  const level = Math.min(4, Math.max(1, base.rank));
  const width = CAPTURE_ZONE_BY_RANK[level - 1] + CAPTURE_ZONE_STEP * (base.capture?.attempts ?? 0);
  return Math.round(Math.min(CAPTURE_ZONE_MAX, width) * 1000) / 1000;
}

/** Where the green zone sits on the 0..1 scale for this attempt: seeded by game, company, turn and attempt. */
export function captureZone(state: Pick<GameState, "seed" | "turn" | "tutorial">, base: Pick<Base, "id" | "rank" | "capture">): { start: number; width: number } {
  // The tutorial teaches the minigame without the risk of a miss: the whole scale is green.
  if (state.tutorial) return { start: 0, width: 1 };
  const width = captureZoneWidth(base);
  const slot = hash(`${state.seed}:capture-zone:${base.id}:${state.turn}:${base.capture?.attempts ?? 0}`) % 1000;
  return { start: Math.round((1 - width) * slot) / 1000, width };
}

export function isStopInZone(zone: { start: number; width: number }, stop: number): boolean {
  return stop >= zone.start && stop <= zone.start + zone.width;
}

/** The bonus strip: CAPTURE_BONUS_WIDTH at one (seeded) edge inside the green zone. None in the tutorial. */
export function captureBonusZone(state: Pick<GameState, "seed" | "turn" | "tutorial">, base: Pick<Base, "id" | "rank" | "capture">): { start: number; width: number } | null {
  if (state.tutorial) return null;
  const zone = captureZone(state, base);
  const atEnd = hash(`${state.seed}:capture-bonus:${base.id}:${state.turn}:${base.capture?.attempts ?? 0}`) % 2 === 1;
  const start = atEnd ? Math.round((zone.start + zone.width - CAPTURE_BONUS_WIDTH) * 1000) / 1000 : zone.start;
  return { start, width: CAPTURE_BONUS_WIDTH };
}

/**
 * The AI does not play the minigame: its chance is how often a typical player hits a zone this wide
 * (timing error ~15% of the scale at the 1.1 s pass). A table with linear interpolation keeps it deterministic in every browser.
 */
const CAPTURE_CHANCE_POINTS: Array<[number, number]> = [[0, 0], [0.2, 0.49], [0.28, 0.63], [0.38, 0.78], [0.51, 0.9], [0.61, 0.95], [0.71, 0.97], [1, 0.97]];

export function captureChance(width: number): number {
  const w = Math.min(1, Math.max(0, width));
  for (let index = 1; index < CAPTURE_CHANCE_POINTS.length; index++) {
    const [x1, y1] = CAPTURE_CHANCE_POINTS[index];
    if (w <= x1) {
      const [x0, y0] = CAPTURE_CHANCE_POINTS[index - 1];
      return y0 + ((y1 - y0) * (w - x0)) / (x1 - x0);
    }
  }
  return CAPTURE_CHANCE_POINTS[CAPTURE_CHANCE_POINTS.length - 1][1];
}

/** The seeded outcome of an attempt without a player's stop (AI, simulator, scripted replays). */
export function captureRoll(state: Pick<GameState, "seed" | "turn">, base: Pick<Base, "id" | "rank" | "capture">): boolean {
  return seededRandom(`${state.seed}:capture:${base.id}:${state.turn}:${base.capture?.attempts ?? 0}`)() < captureChance(captureZoneWidth(base));
}

/** After a successful roll: did the stop land in the bonus strip? The share of hits a typical player puts in it. */
export function captureBonusRoll(state: Pick<GameState, "seed" | "turn" | "tutorial">, base: Pick<Base, "id" | "rank" | "capture">): boolean {
  if (state.tutorial) return false;
  const share = captureChance(CAPTURE_BONUS_WIDTH) / Math.max(0.01, captureChance(captureZoneWidth(base)));
  return seededRandom(`${state.seed}:capture-bonus-roll:${base.id}:${state.turn}:${base.capture?.attempts ?? 0}`)() < share;
}

const CAPTURE_EXTREMES: Record<Faction, Array<{ low: Localized; high: Localized }>> = {
  lorgoshki: [
    { low: { ru: "Пассивный, ноль проактивности", en: "Passive, zero proactivity" }, high: { ru: "Гиперактивный, всех бесишь", en: "Hyperactive, annoying everyone" } },
    { low: { ru: "Камера выключена весь созвон", en: "Camera off the whole call" }, high: { ru: "Прислал резюме на 9 страниц", en: "Sent a 9-page CV" } },
    { low: { ru: "«Ну, я не знаю, как пойдёт»", en: "\"Well, I'll see how it goes\"" }, high: { ru: "Спросил про опцион до «здравствуйте»", en: "Asked about equity before \"hello\"" } },
    { low: { ru: "Забыл, куда откликался", en: "Forgot which job it was" }, high: { ru: "Написал CEO в три личных мессенджера", en: "DMed the CEO on three apps" } },
    { low: { ru: "Слабые стороны: нет", en: "Weaknesses: none" }, high: { ru: "Слабые стороны: перфекционизм ×7", en: "Weaknesses: perfectionism ×7" } },
  ],
  robots: [
    { low: { ru: "Сократил мало — акционеры недовольны", en: "Cut too few: shareholders unhappy" }, high: { ru: "Сократил всех — скандал и суды", en: "Cut everyone: scandal and lawsuits" } },
    { low: { ru: "Оптимизация не замечена рынком", en: "The market missed the optimization" }, high: { ru: "Уволен отдел, который увольнял", en: "Laid off the layoff department" } },
    { low: { ru: "Квартальный отчёт скучный", en: "The quarterly report is boring" }, high: { ru: "Офис выключил свет сам", en: "The office turned its own lights off" } },
    { low: { ru: "KPI выполнен на 3%", en: "KPI met at 3%" }, high: { ru: "KPI выполнен на 300%, KPI уволен", en: "KPI met at 300%, KPI laid off" } },
    { low: { ru: "Пресс-релиз без слова «эффективность»", en: "Press release without \"efficiency\"" }, high: { ru: "Пресс-релиз читают юристы", en: "Lawyers are reading the press release" } },
  ],
};

/** Labels for the two ends of the scale this attempt (seeded, so the engine log and the dialog agree). */
export function captureExtremes(state: Pick<GameState, "seed" | "turn">, base: Pick<Base, "id" | "capture">, faction: Faction): { low: Localized; high: Localized } {
  const pool = CAPTURE_EXTREMES[faction];
  return pool[hash(`${state.seed}:capture-ends:${base.id}:${state.turn}:${base.capture?.attempts ?? 0}`) % pool.length];
}

export function canHarvestWithinCity(base: Base, tile: { x: number; y: number }): boolean {
  return gridDistance(base, tile) <= Math.floor(base.resourceRange / 2);
}

export function healingAmount(state: Pick<GameState, "bases" | "tiles" | "size">, unit: Unit): number {
  const maxHp = UNIT_DEFINITIONS[unit.kind].maxHp;
  const ownCity = state.bases.some((base) => base.owner === unit.faction && base.x === unit.x && base.y === unit.y);
  const territoryBaseId = state.tiles[unit.y * state.size + unit.x]?.territoryBaseId;
  const enemyTerritory = state.bases.some((base) => base.id === territoryBaseId && base.owner !== null && base.owner !== unit.faction);
  const divisor = ownCity ? 2 : enemyTerritory ? 4 : 3;
  return Math.max(0, Math.min(maxHp - unit.hp, Math.ceil(maxHp / divisor)));
}

export function resourceCost(tile: Tile): number | null {
  if (tile.poiClaimed || tile.poi || tile.bridge) return null;
  if (tile.terrain === "forest") return 2;
  if (tile.geese) return 2;
  if (tile.terrain === "mountain") return 5;
  if (tile.terrain === "water") return 7;
  return null;
}

export function resourceProgress(tile: Tile): number {
  return tile.terrain === "forest" || tile.geese ? 1 : tile.terrain === "mountain" ? 2 : tile.terrain === "water" ? 3 : 0;
}

export function canBuildBridge(state: GameState, base: Base, tile: Tile, axis: "x" | "y", faction: Faction = state.playerFaction): boolean {
  if ((axis !== "x" && axis !== "y") || state.status !== "running" || base.owner !== faction || base.capture || tile.terrain !== "water"
    || tile.poi || tile.bridge || !isExplored(state, faction, tile)
    || state.tokens[faction] < 5
    || state.bases.some((city) => city.x === tile.x && city.y === tile.y)
    || state.units.some((unit) => unit.x === tile.x && unit.y === tile.y)) return false;
  const dx = axis === "x" ? 1 : 0;
  const dy = axis === "y" ? 1 : 0;
  return [-1, 1].every((direction) => {
    const x = tile.x + dx * direction, y = tile.y + dy * direction;
    return x >= 0 && y >= 0 && x < state.size && y < state.size
      && state.tiles[y * state.size + x]?.terrain !== "water";
  });
}

export function bridgeAxis(state: GameState, base: Base, tile: Tile, faction: Faction = state.playerFaction): "x" | "y" | undefined {
  return (["x", "y"] as const).find((axis) => canBuildBridge(state, base, tile, axis, faction));
}

export function resourceCity(state: GameState, tile: Tile, preferredBaseId?: string | null): Base | undefined {
  if (!tile.visible || resourceCost(tile) === null
    || state.bases.some((city) => city.x === tile.x && city.y === tile.y)
    || state.units.some((unit) => unit.x === tile.x && unit.y === tile.y && unit.faction !== state.playerFaction)) return undefined;
  const eligible = state.bases.filter((base) => base.owner === state.playerFaction
    && !base.capture && tile.territoryBaseId === base.id);
  return eligible.find((base) => base.id === preferredBaseId) ?? eligible[0];
}

export function canHarvest(state: GameState, base: Base, tile: Tile, faction: Faction = state.playerFaction): boolean {
  const cost = resourceCost(tile);
  return state.status === "running" && base.owner === faction
    && !base.capture && isVisibleTo(state, faction, tile) && tile.territoryBaseId === base.id
    && !state.bases.some((city) => city.x === tile.x && city.y === tile.y)
    && !state.units.some((unit) => unit.x === tile.x && unit.y === tile.y && unit.faction !== faction)
    && cost !== null && state.tokens[faction] >= cost;
}

export function expandResourceArea(state: GameState, baseId: string, faction: Faction = state.playerFaction): boolean {
  const base = state.bases.find((candidate) => candidate.id === baseId && candidate.owner === faction);
  if (!base || base.resourceRange !== 3 || state.tokens[faction] < 10) return false;
  state.tokens[faction] -= 10;
  base.resourceRange = 5;
  claimCityTerritory(state, base);
  return true;
}

type FogState = Pick<GameState, "tiles" | "size" | "units" | "bases" | "playerFaction" | "botExplored">;

/** Vision radius of a unit: 1, or 3 from a mountain. Companies see radius 2. */
export function unitVision(state: Pick<GameState, "tiles" | "size">, unit: { x: number; y: number }): number {
  return state.tiles[unit.y * state.size + unit.x]?.terrain === "mountain" ? 3 : 1;
}

/** Indexes (y * size + x) of the tiles a faction currently sees. */
export function visibleTileIndexes(state: Pick<FogState, "tiles" | "size" | "units" | "bases">, faction: Faction): Set<number> {
  const result = new Set<number>();
  const revealFrom = (origin: { x: number; y: number }, vision: number) => {
    for (let dy = -vision; dy <= vision; dy++) {
      for (let dx = -vision; dx <= vision; dx++) {
        const x = origin.x + dx;
        const y = origin.y + dy;
        if (x < 0 || y < 0 || x >= state.size || y >= state.size) continue;
        result.add(y * state.size + x);
      }
    }
  };
  for (const unit of state.units) if (unit.faction === faction) revealFrom(unit, unitVision(state, unit));
  for (const base of state.bases) if (base.owner === faction) revealFrom(base, 2);
  return result;
}

/** Whether a faction has explored a tile. The player's map is `tile.explored`; the bot's is `botExplored`. */
export function isExplored(state: Pick<FogState, "tiles" | "size" | "playerFaction" | "botExplored">, faction: Faction, at: { x: number; y: number }): boolean {
  if (at.x < 0 || at.y < 0 || at.x >= state.size || at.y >= state.size) return false;
  const index = at.y * state.size + at.x;
  if (faction === state.playerFaction) return Boolean(state.tiles[index]?.explored);
  return state.botExplored === undefined || state.botExplored[index] === "1";
}

/** Whether a faction currently sees a tile. */
export function isVisibleTo(state: Pick<FogState, "tiles" | "size" | "units" | "bases" | "playerFaction">, faction: Faction, at: { x: number; y: number }): boolean {
  if (faction === state.playerFaction) return Boolean(state.tiles[at.y * state.size + at.x]?.visible);
  return state.bases.some((base) => base.owner === faction && gridDistance(base, at) <= 2)
    || state.units.some((unit) => unit.faction === faction && gridDistance(unit, at) <= unitVision(state, unit));
}

/** Marks the bot's currently visible tiles (and an optional scouted radius) as explored by the bot. */
export function revealForBot(state: FogState & { botFaction: Faction }, scout?: { x: number; y: number; radius: number }): void {
  const explored = state.botExplored?.split("") ?? Array.from({ length: state.size * state.size }, () => "0");
  for (const index of visibleTileIndexes(state, state.botFaction)) explored[index] = "1";
  if (scout) {
    for (const tile of state.tiles) if (gridDistance(tile, scout) <= scout.radius) explored[tile.y * state.size + tile.x] = "1";
  }
  state.botExplored = explored.join("");
}

export function revealAround(state: FogState): void {
  for (const tile of state.tiles) tile.visible = false;
  for (const index of visibleTileIndexes(state, state.playerFaction)) {
    const tile = state.tiles[index];
    if (tile) {
      tile.visible = true;
      tile.explored = true;
    }
  }
}

function inBounds(x: number, y: number, size: number): boolean {
  return x >= 0 && y >= 0 && x < size && y < size;
}

export function shortestPath(
  state: Pick<GameState, "size" | "tiles">,
  start: { x: number; y: number },
  target: { x: number; y: number },
  maxSteps = Number.POSITIVE_INFINITY,
  blocked: (tile: Tile) => boolean = () => false,
): Array<{ x: number; y: number }> | null {
  const queue = [{ ...start }];
  const previous = new Map<string, string | null>([[`${start.x},${start.y}`, null]]);
  const distance = new Map<string, number>([[`${start.x},${start.y}`, 0]]);
  const key = (x: number, y: number) => `${x},${y}`;
  let found = false;

  for (let cursor = 0; cursor < queue.length; cursor++) {
    const current = queue[cursor];
    if (current.x === target.x && current.y === target.y) {
      found = true;
      break;
    }
    const currentDistance = distance.get(key(current.x, current.y)) ?? 0;
    if (currentDistance >= maxSteps) continue;

    for (const [dx, dy] of [
      [0, -1], [1, -1], [1, 0], [1, 1],
      [0, 1], [-1, 1], [-1, 0], [-1, -1],
    ]) {
      const x = current.x + dx;
      const y = current.y + dy;
      const tile = inBounds(x, y, state.size) ? state.tiles[y * state.size + x] : undefined;
      if (!inBounds(x, y, state.size) || !tile || (tile.terrain === "water" && !tile.bridge) || blocked(tile)) continue;
      const currentTile = state.tiles[current.y * state.size + current.x];
      const permits = (bridge: Tile["bridge"]) => !bridge || (bridge.axis === "x" ? dy === 0 && Math.abs(dx) === 1 : dx === 0 && Math.abs(dy) === 1);
      if (!permits(currentTile?.bridge)) continue;
      const next = key(x, y);
      if (previous.has(next)) continue;
      previous.set(next, key(current.x, current.y));
      distance.set(next, currentDistance + 1);
      queue.push({ x, y });
    }
  }

  if (!found) return null;
  const path = [];
  let current: string | null = key(target.x, target.y);
  while (current && current !== key(start.x, start.y)) {
    const [x, y] = current.split(",").map(Number);
    path.unshift({ x, y });
    current = previous.get(current) ?? null;
  }
  return path;
}

export function canMoveTo(state: GameState, unit: Unit, target: { x: number; y: number }): boolean {
  const tile = inBounds(target.x, target.y, state.size) ? state.tiles[target.y * state.size + target.x] : undefined;
  return state.status === "running" && !unit.moved && !unit.attacked
    && (unit.x !== target.x || unit.y !== target.y)
    && gridDistance(unit, target) <= movementRange(state, unit)
    && Boolean(tile && isExplored(state, unit.faction, tile))
    && canEnter(state, unit, target)
    // A hidden virus does not block the order: the move stops in front of it (and reveals it).
    && !state.units.some((other) => other.x === target.x && other.y === target.y && isUnitVisibleTo(state, unit.faction, other))
    && Boolean(shortestPath(state, unit, target, movementRange(state, unit)));
}

/** A virus may stand only on its own cities' tiles, never on a rival or neutral company. */
export function canEnter(state: Pick<GameState, "bases">, unit: Pick<Unit, "kind" | "faction">, at: { x: number; y: number }): boolean {
  if (unit.kind !== "virus") return true;
  const base = state.bases.find((entry) => entry.x === at.x && entry.y === at.y);
  return !base || base.owner === unit.faction;
}

/**
 * Whether the player's unit can still do something this turn. With `countHeal: false` healing does not count:
 * a unit that rests the whole turn heals anyway at its end (the End Turn button uses this).
 */
export function hasUnitAction(state: GameState, unit: Unit, { countHeal = true }: { countHeal?: boolean } = {}): boolean {
  if (state.status !== "running" || unit.faction !== state.playerFaction) return false;
  if (state.units.some((target) => canAttack(state, unit, target)) || canPromote(state, unit)) return true;
  if (strikeTargets(state, unit).some((cell) => strikePreview(state, unit, cell).length)) return true;
  if (canInfect(state, unit) || canReboot(state, unit) || canSecurityCheck(state, unit)) return true;
  if (throwTargets(state, unit).length) return true;
  if (unit.moved || unit.attacked) return false;
  if (countHeal && healingAmount(state, unit) > 0) return true;
  if (state.bases.some((base) => base.capture?.unitId === unit.id && base.capture.readyTurn <= state.turn)) return true;
  if (state.coffeeBreaks.some((visit) => visit.unitId === unit.id && visit.readyTurn <= state.turn && visit.x === unit.x && visit.y === unit.y)
    || state.coinVisits.some((visit) => visit.unitId === unit.id && visit.readyTurn <= state.turn && visit.x === unit.x && visit.y === unit.y)) return true;
  return state.tiles.some((tile) => canMoveTo(state, unit, tile));
}

function emptyTile(x: number, y: number, terrain: Terrain = "plain"): Tile {
  return { x, y, terrain, geese: false, poi: null, poiClaimed: false, explored: false, visible: false };
}

export function createGame(seed: string, size: number, playerFaction: Faction): GameState {
  if (!MAP_SIZES.some((supportedSize) => supportedSize === size)) {
    throw new Error(`Размер карты должен быть одним из: ${MAP_SIZES.join(", ")}.`);
  }
  const random = seededRandom(seed);
  const tiles = Array.from({ length: size * size }, (_, index) => {
    const x = index % size;
    const y = Math.floor(index / size);
    const roll = random();
    const terrain: Terrain = roll < 0.18 ? "water" : roll < 0.36 ? "forest" : roll < 0.47 ? "mountain" : "plain";
    return { ...emptyTile(x, y, terrain), geese: terrain === "plain" && random() < 0.22 };
  });
  const botFaction: Faction = playerFaction === "lorgoshki" ? "robots" : "lorgoshki";
  const corner = Math.floor(seededRandom(`start:${seed}`)() * 4);
  const playerStart = { x: corner & 1 ? size - 3 : 2, y: corner & 2 ? size - 3 : 2 };
  const botStart = { x: size - 1 - playerStart.x, y: size - 1 - playerStart.y };
  const starts = [playerStart, botStart];

  for (const start of starts) {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        if (Math.abs(dx) + Math.abs(dy) > 3) continue;
        const tile = tiles[(start.y + dy) * size + start.x + dx];
        if (tile?.terrain === "water") tile.terrain = "plain";
      }
    }
  }

  const bases: Base[] = [
    { id: "home-player", name: makeCityName(seed, "home-player", playerFaction, []), ...playerStart, owner: playerFaction, rank: 1, progress: 0, resourceRange: 3 },
    { id: "home-bot", name: makeCityName(seed, "home-bot", botFaction, []), ...botStart, owner: botFaction, rank: 1, progress: 0, resourceRange: 3 },
  ];
  const areaScale = size * size / 256;
  const neutralCount = Math.round(6 * areaScale);
  const coffeeCount = Math.round((4 + Math.floor(random() * 2)) * areaScale);
  const candidates = tiles.filter((tile) => tile.x > 0 && tile.y > 0 && tile.x < size - 1 && tile.y < size - 1);
  let locations: Tile[] = [];
  let coffeeLocations: Tile[] = [];
  for (let attempt = 0; attempt < 1000 && coffeeLocations.length < coffeeCount; attempt++) {
    const shuffled = [...candidates];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    const chosen: Tile[] = [];
    for (const tile of shuffled) {
      if (starts.every((start) => gridDistance(start, tile) >= 3)
        && chosen.every((other) => gridDistance(other, tile) >= 3)) chosen.push(tile);
      if (chosen.length === neutralCount) break;
    }
    if (chosen.length < neutralCount) continue;
    const coffees: Tile[] = [];
    for (const tile of shuffled) {
      if (starts.every((base) => gridDistance(base, tile) >= 2)
        && chosen.every((base) => gridDistance(base, tile) >= 2)
        && coffees.every((coffee) => gridDistance(coffee, tile) >= 3)) coffees.push(tile);
      if (coffees.length === coffeeCount) break;
    }
    if (coffees.length === coffeeCount) {
      locations = chosen;
      coffeeLocations = coffees;
    }
  }
  if (locations.length !== neutralCount || coffeeLocations.length !== coffeeCount) {
    throw new Error("Не удалось разместить компании и кофейни на карте.");
  }
  for (const [index, tile] of locations.entries()) {
    const { x, y } = tile;
    bases.push({ id: `base-${index}`, name: makeCityName(seed, `base-${index}`, null, bases.map((base) => base.name)), x, y, owner: null, rank: 1, progress: 0, resourceRange: 3 });
    Object.assign(tile, emptyTile(x, y));
  }
  for (const tile of coffeeLocations) {
    Object.assign(tile, emptyTile(tile.x, tile.y));
    tile.poi = "coffee";
  }
  const poiCandidates = candidates.filter((tile) => !tile.poi && !bases.some((base) => base.x === tile.x && base.y === tile.y));
  for (let i = poiCandidates.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [poiCandidates[i], poiCandidates[j]] = [poiCandidates[j], poiCandidates[i]];
  }
  const treasuryCount = Math.round(2 * areaScale);
  const treasuries = poiCandidates.slice(0, treasuryCount);
  for (const tile of treasuries) {
    Object.assign(tile, emptyTile(tile.x, tile.y));
    tile.poi = "treasury";
  }
  const reachableLand = () => {
    const queue = [playerStart];
    const visited = new Set([playerStart.y * size + playerStart.x]);
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const current = queue[cursor];
      for (const [dx, dy] of [[0, 1], [1, 0], [0, -1], [-1, 0]]) {
        const x = current.x + dx, y = current.y + dy, key = y * size + x;
        if (!inBounds(x, y, size) || visited.has(key) || tiles[y * size + x].terrain === "water") continue;
        visited.add(key);
        queue.push({ x, y });
      }
    }
    return visited;
  };
  let reachable = reachableLand();
  for (const destination of [...bases, ...coffeeLocations, ...treasuries]) {
    if (reachable.has(destination.y * size + destination.x)) continue;
    let { x, y } = playerStart;
    while (x !== destination.x || y !== destination.y) {
      if (x !== destination.x && (y === destination.y || random() < 0.5)) x += Math.sign(destination.x - x);
      else y += Math.sign(destination.y - y);
      const tile = tiles[y * size + x];
      if (tile.terrain === "water") tile.terrain = "plain";
    }
    reachable = reachableLand();
  }

  const startFactionUnit = (faction: Faction, kind: Unit["kind"], position: { x: number; y: number }): Unit => ({
    id: `${faction}-1`,
    ...makeIdentity(seed, `${faction}-1`, faction, kind, []),
    ...position,
    faction,
    kind,
    homeBaseId: faction === playerFaction ? "home-player" : "home-bot",
    hp: UNIT_DEFINITIONS[kind].maxHp,
    xp: 0,
    moved: false,
    attacked: false,
  });
  const units = [
    startFactionUnit(playerFaction, playerFaction === "lorgoshki" ? "junior" : "workerBot", playerStart),
    startFactionUnit(botFaction, botFaction === "lorgoshki" ? "junior" : "workerBot", botStart),
  ];
  const state: GameState = {
    seed,
    size,
    playerFaction,
    botFaction,
    turn: 1,
    activeFaction: playerFaction,
    territoryVersion: 1,
    tokens: { lorgoshki: 7, robots: 7 },
    tiles,
    bases,
    units,
    tech: { lorgoshki: [0, 0, 0], robots: [0, 0, 0] },
    logs: [],
    nextEventId: 1,
    coffeeBreaks: [],
    coinVisits: [],
    cables: [],
    deliveries: [],
    nextDeliveryId: 1,
    status: "running",
  };
  buildCables(state);
  for (const base of bases) if (base.owner !== null) claimCityTerritory(state, base);
  revealAround(state);
  revealForBot(state);
  return state;
}

export function unitName(kind: UnitKind): string {
  return UNIT_DEFINITIONS[kind].name;
}

export function baseName(faction: Faction): string {
  return faction === "lorgoshki" ? "Компания" : "Майнинг-ферма";
}

export function logEvent(state: GameState, ru: string, en: string): void {
  state.logs = [{ id: state.nextEventId++, ru, en }, ...state.logs];
}

export function transferBase(state: GameState, base: Base, faction: Faction, unit: Unit): void {
  const oldOwner = base.owner;
  base.owner = faction;
  if (oldOwner === null) claimCityTerritory(state, base);
  if (oldOwner === null && faction === "lorgoshki" && state.tech.lorgoshki[0] >= 1) base.rank = Math.max(base.rank, 2);
  base.name = makeCityName(state.seed, `${base.id}:${state.turn}`, faction, state.bases.filter((other) => other.id !== base.id).map((other) => other.name));
  base.progress = 0;
  // Thrown effects belong to the company's former owner's troubles.
  delete base.usb;
  delete base.capacityCut;
  // Both networks change: the old owner loses the cables to this city (and their income cut), the new one gains fresh ones.
  buildCables(state);
  if (faction === state.playerFaction || state.tiles[base.y * state.size + base.x]?.visible) {
    logEvent(state, `${unit.name.ru} открывает «${base.name.ru}».`, `${unit.name.en} opens ${base.name.en}.`);
  }
  if (oldOwner && oldOwner !== faction && !state.bases.some((item) => item.owner === oldOwner)) {
    state.status = faction === state.playerFaction ? "won" : "lost";
  }
}

// ---------------------------------------------------------------------------
// Cables, viruses and the security team (stage 3)

/** Whether `faction` sees `unit`. A virus is hidden from the enemy unless it stands on its own city or was spotted. */
/** A virus outside its own city that has not been spotted: hidden from the enemy regardless of fog. */
export function isStealthed(state: Pick<GameState, "bases">, unit: Pick<Unit, "x" | "y" | "faction" | "kind" | "revealed">): boolean {
  return unit.kind === "virus" && !unit.revealed
    && !state.bases.some((base) => base.x === unit.x && base.y === unit.y && base.owner === unit.faction);
}

export function isUnitVisibleTo(
  state: Pick<GameState, "tiles" | "size" | "playerFaction" | "botExplored" | "bases">,
  faction: Faction,
  unit: Pick<Unit, "x" | "y" | "faction" | "kind" | "revealed">,
): boolean {
  if (unit.faction === faction) return true;
  if (isStealthed(state, unit)) return false;
  return isExplored(state, faction, unit);
}

/** Cables are laid over land and bridges but never over mountains. */
export const isCableBlocked = (tile: Tile): boolean => tile.terrain === "mountain";

const compareIds = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Rebuilds both sides' cables: a minimum spanning tree over land paths between each side's cities
 * that go around mountains (ties broken by city ids). Infection carries over to a cable whose pair of cities is still linked.
 */
export function buildCables(state: GameState): void {
  const previous = new Map((state.cables ?? []).map((cable) => [cable.id, cable]));
  const cables: Cable[] = [];
  for (const faction of ["lorgoshki", "robots"] as const) {
    const owned = state.bases.filter((base) => base.owner === faction).sort((a, b) => compareIds(a.id, b.id));
    const edges: Array<{ a: Base; b: Base; path: Array<{ x: number; y: number }> }> = [];
    for (let i = 0; i < owned.length; i++) {
      for (let j = i + 1; j < owned.length; j++) {
        const path = shortestPath(state, owned[i], owned[j], Number.POSITIVE_INFINITY, isCableBlocked);
        if (path) edges.push({ a: owned[i], b: owned[j], path });
      }
    }
    edges.sort((x, y) => x.path.length - y.path.length || compareIds(x.a.id, y.a.id) || compareIds(x.b.id, y.b.id));
    const parent = new Map(owned.map((base) => [base.id, base.id]));
    const root = (id: string): string => {
      let current = id;
      while (parent.get(current) !== current) current = parent.get(current)!;
      return current;
    };
    for (const { a, b, path } of edges) {
      const ra = root(a.id), rb = root(b.id);
      if (ra === rb) continue;
      parent.set(ra, rb);
      const id = `${faction}:${a.id}:${b.id}`;
      const infected = previous.get(id)?.infected;
      cables.push({ id, faction, baseIds: [a.id, b.id], cells: path.slice(0, -1), ...(infected ? { infected } : {}) });
    }
  }
  state.cables = cables;
}

/** Cables (of any side) passing through a tile. */
export function cablesAt(state: Pick<GameState, "cables">, at: { x: number; y: number }): Cable[] {
  return state.cables.filter((cable) => cable.cells.some((cell) => cell.x === at.x && cell.y === at.y));
}

/** Income cut of an infected cable: 50% with StarLinkedIn 1, 75% from level 2. */
export function cableCut(state: Pick<GameState, "tech">, infector: Faction): number {
  return state.tech[infector][STARLINKEDIN_BRANCH] >= 2 ? 0.75 : 0.5;
}

/** Income cut of a thrown USB stick (Delivery 1). */
export const USB_CUT = 0.5;

/** A city's income cut: the strongest of its infected cables and a USB stick (cuts do not add up). */
export function incomeCut(state: Pick<GameState, "cables" | "tech">, base: Base): number {
  let cut = base.usb ? USB_CUT : 0;
  for (const cable of state.cables) {
    if (cable.infected && cable.faction === base.owner && cable.baseIds.includes(base.id)) cut = Math.max(cut, cableCut(state, cable.infected.faction));
  }
  return cut;
}

/** Tokens a city brings at the end of its owner's turn, after an infected-cable cut (rounded down). */
export function cityIncome(state: Pick<GameState, "cables" | "tech">, base: Base): number {
  return Math.floor(incomeForRank(base.rank) * (1 - incomeCut(state, base)));
}

/** Security team level: only Lorgoshki have this branch. */
export function securityLevel(state: Pick<GameState, "tech">, faction: Faction): number {
  return faction === "lorgoshki" ? state.tech.lorgoshki[SECURITY_BRANCH] : 0;
}

/** Distance (Chebyshev) from a unit to the nearest enemy virus, or null if there is none. */
function nearestVirus(state: Pick<GameState, "units">, unit: Unit): number | null {
  let best: number | null = null;
  for (const other of state.units) {
    if (other.kind !== "virus" || other.faction === unit.faction) continue;
    const distance = gridDistance(unit, other);
    if (best === null || distance < best) best = distance;
  }
  return best;
}

/** Security team 1+: whether a virus is within 3 tiles of the unit. */
export function virusWarning(state: Pick<GameState, "units" | "tech">, unit: Unit): boolean {
  if (securityLevel(state, unit.faction) < 1) return false;
  const distance = nearestVirus(state, unit);
  return distance !== null && distance <= 3;
}

/** Security team 2+: exact distance to the nearest virus (null without the technology or without viruses). */
export function nearestVirusDistance(state: Pick<GameState, "units" | "tech">, unit: Unit): number | null {
  return securityLevel(state, unit.faction) < 2 ? null : nearestVirus(state, unit);
}

/** Radius of the security check (security team 3). */
export const SECURITY_CHECK_RADIUS = 3;

export function canInfect(state: GameState, unit: Unit): boolean {
  return state.status === "running" && unit.kind === "virus" && unit.faction === state.activeFaction
    // A unit that has not moved this turn has stood on its tile since an earlier turn: that is the "wait a turn".
    && !unit.moved && !unit.attacked
    && cablesAt(state, unit).some((cable) => cable.faction !== unit.faction && !cable.infected);
}

export function canReboot(state: GameState, unit: Unit): boolean {
  return state.status === "running" && unit.kind !== "virus" && unit.faction === state.activeFaction && !unit.attacked
    && (cablesAt(state, unit).some((cable) => cable.faction === unit.faction && cable.infected) || Boolean(sabotagedCityAt(state, unit)));
}

/** The unit's own company under its feet if it carries a USB stick or capacity cut (REBOOT clears them). */
export function sabotagedCityAt(state: Pick<GameState, "bases">, unit: Unit): Base | undefined {
  return state.bases.find((base) => base.x === unit.x && base.y === unit.y && base.owner === unit.faction && (base.usb || base.capacityCut));
}

/** The audit is the unit's whole turn: only a unit that has neither moved nor acted (walk or audit, not both). */
export function canSecurityCheck(state: GameState, unit: Unit): boolean {
  return state.status === "running" && unit.faction === state.activeFaction && !unit.moved && !unit.attacked
    && securityLevel(state, unit.faction) >= 3;
}

// ---------------------------------------------------------------------------
// Courier deliveries and rovers (stage 4)

export function isDeliveryUnlocked(state: Pick<GameState, "tech">, item: DeliveryItem): boolean {
  const unlock = DELIVERY_ITEMS[item].unlockTech;
  return !unlock || state.tech.lorgoshki[unlock.branch] >= unlock.level;
}

/** Why a unit cannot order an item right now, or null if it can (Lorgoshki only; costs tokens, not an action). */
export function orderBlocker(state: GameState, unit: Unit, item: DeliveryItem): "faction" | "locked" | "pending" | "holding" | "tokens" | null {
  if (state.status !== "running" || unit.faction !== "lorgoshki" || unit.faction !== state.activeFaction) return "faction";
  if (!isDeliveryUnlocked(state, item)) return "locked";
  if (state.deliveries.some((entry) => entry.unitId === unit.id)) return "pending";
  if (item !== "medkit" && unit.item) return "holding";
  if (state.tokens.lorgoshki < DELIVERY_ITEMS[item].cost) return "tokens";
  return null;
}

export function canOrder(state: GameState, unit: Unit, item: DeliveryItem): boolean {
  return orderBlocker(state, unit, item) === null;
}

/** Rovers of the side opposing `faction` within ROVER_RADIUS of a tile (`seenBy` limits it to rovers that side sees). */
export function roversNear(state: GameState, faction: Faction, at: { x: number; y: number }, seenBy?: Faction): Unit[] {
  return state.units.filter((unit) => unit.kind === "rover" && unit.faction !== faction && gridDistance(unit, at) <= ROVER_RADIUS
    && (!seenBy || isUnitVisibleTo(state, seenBy, unit)));
}

/** Tiles where a thrown item can land: a visible enemy unit (iced coffee) or an explored enemy company (USB / capacity cut). */
export function canThrowAt(state: GameState, unit: Unit, at: { x: number; y: number }): boolean {
  if (state.status !== "running" || !unit.item || unit.attacked || unit.faction !== state.activeFaction) return false;
  if (gridDistance(unit, at) > THROW_RANGE || gridDistance(unit, at) === 0) return false;
  if (unit.item === "icedCoffee") {
    return state.units.some((target) => target.x === at.x && target.y === at.y && target.faction !== unit.faction
      && isUnitVisibleTo(state, unit.faction, target));
  }
  return state.bases.some((base) => base.x === at.x && base.y === at.y && base.owner !== null && base.owner !== unit.faction
    && isExplored(state, unit.faction, base));
}

export function throwTargets(state: GameState, unit: Unit): Array<{ x: number; y: number }> {
  if (!unit.item || unit.attacked) return [];
  const candidates = unit.item === "icedCoffee" ? state.units : state.bases;
  return candidates.filter((target) => canThrowAt(state, unit, target)).map(({ x, y }) => ({ x, y }));
}

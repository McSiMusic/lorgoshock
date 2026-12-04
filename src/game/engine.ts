import type { Base, BotAction, CombatEvent, Faction, GameCommand, GameEvent, GameState, IncomeEvent, MovementEvent, ResourceEvent, Tile, Unit, UnitKind } from "./model";
import { UNIT_BY_TIER, UNIT_DEFINITIONS, UNIT_NAMES_EN } from "./model";
import { hash, makeIdentity } from "./names";
import { TECHNOLOGIES, researchCost } from "./technologies";
import {
  attackRange,
  availableTechnologyLevels,
  bridgeAxis,
  canAttack,
  canHarvest,
  canMoveTo,
  cityCapacity,
  cityOccupancy,
  damage,
  expandResourceArea,
  gridDistance,
  healingAmount,
  hireCost,
  incomeForRank,
  isUnitUnlocked,
  nextGrade,
  xpToPromote,
  logEvent,
  movementRange,
  progressToNextRank,
  resourceCost,
  resourceProgress,
  revealAround,
  revealForBot,
  shortestPath,
  transferBase,
} from "./rules";

/** Commands that change a running game. START and RESUME create a state and are handled by the caller. */
export type PlayCommand = Exclude<GameCommand, { type: "START" } | { type: "RESUME" }>;

export type EngineEvents = {
  combatEvents: CombatEvent[];
  /** Notable log entries for toasts. */
  events: GameEvent[];
  resourceEvents: ResourceEvent[];
  incomeEvents: IncomeEvent[];
  movementEvents: MovementEvent[];
  botActions: BotAction[];
};

/** UI-only event id counters. They are not part of the game state; the worker keeps them across messages. */
export type EventIds = { combat: number; income: number; movement: number };

export type EngineOptions = {
  /** Record before/after snapshots of visible bot actions for the UI replay. Off in headless runs. */
  recordBotActions?: boolean;
  ids?: EventIds;
  /** Read-only hook for statistics (simulator). Must not change the state. */
  observer?: {
    combat?(attacker: Unit, defender: Unit, dealt: number, counterattack: boolean, lethal: boolean): void;
  };
};

export type CommandError = { ru: string; en: string };
export type ExecResult = { ok: true } | { ok: false; error: CommandError };

export class GameCommandError extends Error {
  constructor(readonly ru: string, readonly en: string) {
    super(ru);
  }
}

export function emptyEvents(): EngineEvents {
  return { combatEvents: [], events: [], resourceEvents: [], incomeEvents: [], movementEvents: [], botActions: [] };
}

export type EngineSession = {
  readonly state: GameState;
  readonly events: EngineEvents;
  /** Applies a command to `state` in place. The acting side is `state.activeFaction`. Never applies a command partially. */
  exec(command: PlayCommand): ExecResult;
};

/**
 * Pure entry point: applies one command to a copy of the state.
 * The acting side is `state.activeFaction`; END_TURN ends that side's turn.
 */
export function applyCommand(state: GameState, command: PlayCommand, options: EngineOptions = {}):
  { ok: true; state: GameState; events: EngineEvents } | { ok: false; error: CommandError } {
  const copy = structuredClone(state);
  const session = createSession(copy, options);
  const result = session.exec(command);
  return result.ok ? { ok: true, state: copy, events: session.events } : result;
}

/** A session mutates the given state in place and accumulates events across commands. */
export function createSession(state: GameState, options: EngineOptions = {}, events: EngineEvents = emptyEvents()): EngineSession {
  const game = state;
  const ids = options.ids ?? { combat: 0, income: 0, movement: 0 };
  const { combatEvents, resourceEvents, incomeEvents, movementEvents, botActions } = events;
  const notifications = events.events;

  function unitAt(x: number, y: number): Unit | undefined {
    return game.units.find((unit) => unit.x === x && unit.y === y);
  }

  function baseAt(x: number, y: number): Base | undefined {
    return game.bases.find((base) => base.x === x && base.y === y);
  }

  function tileAt(x: number, y: number): Tile | undefined {
    if (x < 0 || y < 0 || x >= game.size || y >= game.size) return undefined;
    return game.tiles[y * game.size + x];
  }

  function addProgress(base: Base, amount: number): void {
    base.progress += amount;
    while (base.rank < 4 && base.progress >= progressToNextRank(base.rank)) {
      base.progress -= progressToNextRank(base.rank);
      base.rank += 1;
      logEvent(game, `«${base.name.ru}» достигла ${base.rank}-го уровня.`, `${base.name.en} reached level ${base.rank}.`);
    }
  }

  function refreshVisibility(scout?: { x: number; y: number }): void {
    const previouslyExplored = new Set(game.tiles.filter((tile) => tile.explored).map((tile) => `${tile.x},${tile.y}`));
    revealAround(game);
    revealForBot(game);
    if (scout) {
      for (const tile of game.tiles) {
        if (gridDistance(tile, scout) <= 4) tile.explored = true;
      }
    }
    for (const tile of game.tiles) {
      if (!tile.explored || previouslyExplored.has(`${tile.x},${tile.y}`)) continue;
      const base = game.bases.find((candidate) => candidate.x === tile.x && candidate.y === tile.y);
      if (base && base.owner !== game.playerFaction) {
        notify(`Обнаружена компания «${base.name.ru}»!`, `Discovered company ${base.name.en}!`);
      }
      if (tile.poi === "coffee" && !tile.poiClaimed) {
        notify("Обнаружена кофейня! Пора на разведку с латте.", "Coffee shop discovered! Reconnaissance needs a latte.");
      }
    }
  }

  function notify(ru: string, en: string): void {
    logEvent(game, ru, en);
    notifications.push(game.logs[0]);
  }

  function notifyDeath(unit: Unit): void {
    const city = game.bases.find((base) => base.id === unit.homeBaseId);
    if (unit.faction === "robots") {
      notify(`${unit.name.ru} отключён навсегда.`, `${unit.name.en} has been permanently unplugged.`);
    } else {
      notify(`${unit.name.ru} реш${unit.gender === "female" ? "ила" : "ил"} уйти из IT и открыть ${city ? `«${city.name.ru}»` : "свою компанию"}.`,
        `${unit.name.en} quit IT and started ${city?.name.en ?? "a company"}.`);
    }
  }

  function claimPosition(unit: Unit): void {
    const base = baseAt(unit.x, unit.y);
    if (base && base.owner !== unit.faction) {
      base.capture = { unitId: unit.id, faction: unit.faction, readyTurn: game.turn + 1 };
      delete base.captureResult;
      if (unit.faction === game.playerFaction || game.tiles[base.y * game.size + base.x]?.explored) {
        notify(`${unit.name.ru}: переговоры за «${base.name.ru}» начались.`, `${unit.name.en} starts negotiations for ${base.name.en}.`);
      }
    }
    const tile = tileAt(unit.x, unit.y);
    if (!tile || tile.poiClaimed || !tile.poi) return;
    if (tile.poi === "treasury") {
      game.coinVisits.push({ x: tile.x, y: tile.y, unitId: unit.id, readyTurn: game.turn + 1 });
      logEvent(game, `${unit.name.ru}: blet-коины можно собрать на следующем ходу.`, `${unit.name.en} can collect the blet-coins next turn.`);
    } else {
      game.coffeeBreaks.push({ x: tile.x, y: tile.y, unitId: unit.id, readyTurn: game.turn + 1 });
      if (unit.faction === game.playerFaction || tile.visible) {
        notify(`${unit.name.ru} заходит в кофейню: бонус доступен на следующем ходу.`, `${unit.name.en} enters the coffee shop: the bonus is ready next turn.`);
      }
    }
  }

  function removeUnit(unit: Unit): void {
    const base = baseAt(unit.x, unit.y);
    if (base?.capture?.unitId === unit.id) delete base.capture;
    game.units = game.units.filter((candidate) => candidate.id !== unit.id);
    game.coffeeBreaks = game.coffeeBreaks.filter((coffee) => coffee.unitId !== unit.id);
    game.coinVisits = game.coinVisits.filter((visit) => visit.unitId !== unit.id);
  }

  function resolveAttack(attacker: Unit, defender: Unit): boolean {
    if (!canAttack(game, attacker, defender)) return false;
    const distance = gridDistance(attacker, defender);

    const dealt = damage(attacker, defender, game);
    options.observer?.combat?.(attacker, defender, dealt, false, dealt >= defender.hp);
    recordAttack(attacker, defender, false, dealt >= defender.hp);
    defender.hp -= dealt;
    attacker.attacked = true;
    attacker.moved = true;
    const visible = attacker.faction === game.playerFaction || defender.faction === game.playerFaction || Boolean(game.tiles[attacker.y * game.size + attacker.x]?.explored);
    if (visible) logEvent(game, `${attacker.name.ru} атакует ${defender.name.ru}: −${dealt} HP.`, `${attacker.name.en} hits ${defender.name.en}: −${dealt} HP.`);

    if (defender.hp <= 0) {
      removeUnit(defender);
      if (visible) notifyDeath(defender);
      gainExperience(attacker, visible);
      advanceAfterDefeat(attacker, defender);
      return true;
    }

    const retaliationRange = attackRange(game, defender);
    if (retaliationRange >= distance && UNIT_DEFINITIONS[defender.kind].attack > 0) {
      const retaliation = damage(defender, attacker, game);
      options.observer?.combat?.(defender, attacker, retaliation, true, retaliation >= attacker.hp);
      recordAttack(defender, attacker, true, retaliation >= attacker.hp);
      attacker.hp -= retaliation;
      if (visible) logEvent(game, `Ответный удар: ${attacker.name.ru} теряет ${retaliation} HP.`, `Counterattack: ${attacker.name.en} loses ${retaliation} HP.`);
      if (attacker.hp <= 0) {
        removeUnit(attacker);
        if (visible) notifyDeath(attacker);
        gainExperience(defender, visible);
      }
    }
    return true;
  }

  function advanceAfterDefeat(winner: Unit, defeated: Unit): void {
    if (gridDistance(winner, defeated) !== 1 || unitAt(defeated.x, defeated.y)) return;
    const oldBase = baseAt(winner.x, winner.y);
    if (oldBase?.capture?.unitId === winner.id) delete oldBase.capture;
    game.coffeeBreaks = game.coffeeBreaks.filter((coffee) => coffee.unitId !== winner.id);
    game.coinVisits = game.coinVisits.filter((visit) => visit.unitId !== winner.id);
    winner.x = defeated.x;
    winner.y = defeated.y;
    winner.moved = true;
    claimPosition(winner);
    refreshVisibility();
  }

  function recordAttack(attacker: Unit, defender: Unit, counterattack: boolean, lethal: boolean): void {
    const visible = (unit: Unit) => unit.faction === game.playerFaction
      || Boolean(game.tiles[unit.y * game.size + unit.x]?.explored);
    if (visible(attacker) && visible(defender)) {
      const advance = lethal && !counterattack && gridDistance(attacker, defender) === 1;
      combatEvents.push({ id: ++ids.combat, attacker: { ...attacker }, defender: { ...defender }, counterattack, lethal, advance });
    }
  }

  function moveUnit(unit: Unit, x: number, y: number): boolean {
    if (!canMoveTo(game, unit, { x, y })) return false;
    const range = movementRange(game, unit);
    const path = shortestPath(game, unit, { x, y }, range);
    if (!path?.length) return false;
    const destination = path[Math.min(path.length, range) - 1];
    const from = { x: unit.x, y: unit.y };
    const originExplored = game.tiles[from.y * game.size + from.x]?.explored;
    const oldBase = baseAt(unit.x, unit.y);
    if (oldBase?.capture?.unitId === unit.id) delete oldBase.capture;
    game.coffeeBreaks = game.coffeeBreaks.filter((coffee) => coffee.unitId !== unit.id);
    game.coinVisits = game.coinVisits.filter((visit) => visit.unitId !== unit.id);
    unit.x = destination.x;
    unit.y = destination.y;
    unit.moved = true;
    if (unit.faction === game.playerFaction || game.tiles[unit.y * game.size + unit.x]?.visible) {
      logEvent(game, `${unit.name.ru} исследует клетку ${unit.x}, ${unit.y}.`, `${unit.name.en} explores tile ${unit.x}, ${unit.y}.`);
    }
    if (path.length <= range) claimPosition(unit);
    refreshVisibility();
    const steps = path.slice(0, range);
    if (unit.faction === game.botFaction && originExplored
      && steps.every((step) => game.tiles[step.y * game.size + step.x]?.explored)) {
      movementEvents.push({ id: ++ids.movement, unitId: unit.id, from, to: { x: unit.x, y: unit.y }, path: steps });
    }
    return true;
  }

  function interactWithResource(x: number, y: number, baseId: string, faction: Faction): boolean {
    const tile = tileAt(x, y);
    const base = game.bases.find((candidate) => candidate.id === baseId);
    if (!tile || !base || !canHarvest(game, base, tile, faction)) return false;
    const cost = resourceCost(tile)!;
    const progress = resourceProgress(tile);
    let message = "";
    if (tile.terrain === "forest" && !tile.poiClaimed) {
      message = "Фикус в офис, целлюлоза в NDA";
    } else if (tile.geese && !tile.poiClaimed) {
      message = "Гуси приручены для гусиной терапии";
    } else if (tile.terrain === "mountain" && !tile.poiClaimed) {
      message = "Литиевый карьер / хайк-тропа готова";
    } else if (tile.terrain === "water" && !tile.poiClaimed) {
      message = faction === "robots" ? "Водоём осушён для дата-центра" : "Воркейшн на море завершён";
    }
    game.tokens[faction] -= cost;
    tile.poiClaimed = true;
    tile.harvestedBy = faction;
    if (faction === game.playerFaction || tile.explored) {
      const pending = { id: game.nextEventId++, x, y, baseId, cost, progress, faction };
      (game.pendingProgress ??= []).push(pending);
      resourceEvents.push(pending);
      logEvent(game, `${base.name.ru}: ${message}.`, `${base.name.en} gathered a resource for ${cost} tokens.`);
    } else {
      addProgress(base, progress);
    }
    return true;
  }

  function research(branch: number, faction: Faction): boolean {
    if (branch < 0 || branch > 2) return false;
    const level = game.tech[faction][branch];
    const cost = researchCost(level);
    if (level >= availableTechnologyLevels(faction, branch) || game.tokens[faction] < cost) return false;
    game.tokens[faction] -= cost;
    game.tech[faction][branch] += 1;
    if (faction === game.playerFaction) {
      notify(`Исследована технология «${TECHNOLOGIES.ru[faction][branch].levels[level].name}».`,
        `Technology researched: ${TECHNOLOGIES.en[faction][branch].levels[level].name}.`);
    }
    return true;
  }

  function hire(baseId: string, kind: UnitKind, faction: Faction): boolean {
    const base = game.bases.find((candidate) => candidate.id === baseId && candidate.owner === faction);
    const definition = UNIT_DEFINITIONS[kind];
    if (!definition || !UNIT_BY_TIER[faction].includes(kind) || !isUnitUnlocked(game, faction, kind)
      || !base || base.capture || game.tokens[faction] < hireCost(game, faction, kind)) return false;
    if (unitAt(base.x, base.y) || cityOccupancy(game, base) >= cityCapacity(base)) return false;
    game.tokens[faction] -= hireCost(game, faction, kind);
    let count = 1;
    while (game.units.some((unit) => unit.id === `${faction}-${kind}-${game.turn}-${count}`)) count++;
    const id = `${faction}-${kind}-${game.turn}-${count}`;
    const identity = makeIdentity(game.seed, id, faction, kind, game.units.map((unit) => unit.name));
    game.units.push({
      id,
      ...identity,
      x: base.x,
      y: base.y,
      faction,
      kind,
      homeBaseId: base.id,
      hp: definition.maxHp,
      xp: 0,
      moved: true,
      attacked: true,
    });
    if (faction === game.playerFaction) {
      refreshVisibility();
      logEvent(game, `${identity.name.ru} присоединяется к «${base.name.ru}».`, `${identity.name.en} joins ${base.name.en}.`);
    }
    return true;
  }

  function expandHarvestRange(baseId: string, faction: Faction): boolean {
    if (!expandResourceArea(game, baseId, faction)) return false;
    refreshVisibility();
    logEvent(game, "Компания заняла доступные клетки в области 5×5.", "The company claimed available tiles within 5×5.");
    return true;
  }

  function chooseCoffee(unitId: string, reward: "tokens" | "vision" | "movement" | "experience", faction: Faction): boolean {
    if (reward !== "tokens" && reward !== "vision" && reward !== "movement" && reward !== "experience") return false;
    const coffee = game.coffeeBreaks.find((entry) => entry.unitId === unitId && entry.readyTurn <= game.turn);
    const visitor = game.units.find((unit) => unit.id === unitId && unit.faction === faction
      && unit.x === coffee?.x && unit.y === coffee.y);
    if (!coffee || !visitor || visitor.moved || visitor.attacked) return false;
    if (reward === "movement" && visitor.coffeeMovementBoost) return false;
    if (reward === "experience" && xpToPromote(visitor) === null) return false;
    if (reward === "tokens") {
      game.tokens[faction] += 8;
      if (faction === game.playerFaction) incomeEvents.push({ id: ++ids.income, x: coffee.x, y: coffee.y, amount: 8 });
      logEvent(game, faction === "robots" ? "Термолатте перепродан дата-центру: +8 токенов." : "Кофе-брейк дал +8 токенов.", faction === "robots" ? "Thermal latte resold to a data center: +8 tokens." : "Coffee break brought +8 tokens.");
    } else if (reward === "vision") {
      if (faction === game.playerFaction) refreshVisibility(coffee);
      else revealForBot(game, { ...coffee, radius: 4 });
      logEvent(game, faction === "robots" ? "Подключение к Wi-Fi открыло карту вокруг кофейни." : "С балкончика открылась карта вокруг кофейни.", faction === "robots" ? "Wi-Fi revealed the area around the coffee shop." : "The balcony revealed the area around the coffee shop.");
    } else if (reward === "experience") {
      logEvent(game, faction === "robots" ? `${visitor.name.ru} подслушивает в очереди за латте чужое код-ревью: +1 опыт.` : `${visitor.name.ru} слушает за кофе доклад про «10× инженера»: +1 опыт.`,
        faction === "robots" ? `${visitor.name.en} overheard a code review in the latte queue: +1 XP.` : `${visitor.name.en} heard a "10× engineer" talk over coffee: +1 XP.`);
      gainExperience(visitor, false);
    } else {
      visitor.coffeeMovementBoost = true;
      logEvent(game, faction === "robots" ? "Термолатте разогнал процессор: движение ×2 навсегда." : "Двойной эспрессо: движение ×2 навсегда.", faction === "robots" ? "Thermal latte overclocked the CPU: movement ×2 permanently." : "Double espresso: movement ×2 permanently.");
    }
    visitor.moved = true;
    visitor.attacked = true;
    const tile = tileAt(coffee.x, coffee.y);
    if (tile) tile.poiClaimed = true;
    game.coffeeBreaks = game.coffeeBreaks.filter((entry) => entry.unitId !== unitId);
    return true;
  }

  function healUnit(unit: Unit): boolean {
    if (unit.moved || unit.attacked) return false;
    const amount = healingAmount(game, unit);
    if (amount <= 0) return false;
    unit.hp += amount;
    unit.moved = true;
    unit.attacked = true;
    if (unit.faction === game.playerFaction || game.tiles[unit.y * game.size + unit.x]?.explored) {
      logEvent(game, `${unit.name.ru} восстанавливает ${amount} HP.`, `${unit.name.en} restores ${amount} HP.`);
    }
    return true;
  }

  function collectCoins(unitId: string, faction: Faction): boolean {
    const visit = game.coinVisits.find((entry) => entry.unitId === unitId && entry.readyTurn <= game.turn);
    const visitor = game.units.find((unit) => unit.id === unitId && unit.faction === faction
      && unit.x === visit?.x && unit.y === visit.y && !unit.moved && !unit.attacked);
    const tile = visit && tileAt(visit.x, visit.y);
    if (!visit || !visitor || !tile || tile.poi !== "treasury" || tile.poiClaimed) return false;
    tile.poiClaimed = true;
    game.tokens[faction] += 7;
    if (faction === game.playerFaction) incomeEvents.push({ id: ++ids.income, x: visit.x, y: visit.y, amount: 7 });
    visitor.moved = true;
    visitor.attacked = true;
    game.coinVisits = game.coinVisits.filter((entry) => entry.unitId !== unitId);
    logEvent(game, `${visitor.name.ru} собирает blet-коины: +7 токенов.`, `${visitor.name.en} collects blet-coins: +7 tokens.`);
    return true;
  }

  function completeCapture(base: Base, unit: Unit): boolean {
    if (base.capture?.unitId !== unit.id || base.capture.faction !== unit.faction
      || base.capture.readyTurn > game.turn || base.owner === unit.faction
      || unit.x !== base.x || unit.y !== base.y || unit.moved || unit.attacked) return false;
    delete base.capture;
    for (const other of game.units) {
      if (other.homeBaseId === base.id && other.faction !== unit.faction) other.homeBaseId = null;
    }
    transferBase(game, base, unit.faction, unit);
    if (unit.faction === game.playerFaction || game.tiles[base.y * game.size + base.x]?.explored) {
      notify(unit.faction === "robots" ? `${unit.name.ru}: сокращение в «${base.name.ru}» завершено.` : `${unit.name.ru} получает оффер от «${base.name.ru}»!`,
        unit.faction === "robots" ? `${unit.name.en} completed the layoff at ${base.name.en}.` : `${unit.name.en} received an offer from ${base.name.en}!`);
    }
    unit.homeBaseId = base.id;
    unit.moved = true;
    unit.attacked = true;
    base.captureResult = { faction: unit.faction, turn: game.turn };
    gainExperience(unit, unit.faction === game.playerFaction || Boolean(game.tiles[base.y * game.size + base.x]?.explored));
    refreshVisibility();
    return true;
  }

  /** +1 experience (kills, takeovers, coffee). Units on their last grade do not collect experience. */
  function gainExperience(unit: Unit, visible: boolean): void {
    const needed = xpToPromote(unit);
    if (needed === null) return;
    const ready = unit.xp >= needed;
    unit.xp += 1;
    if (!ready && unit.xp >= needed && visible && unit.faction === game.playerFaction) {
      notify(unit.faction === "robots" ? `${unit.name.ru}: доступно обновление прошивки.` : `${unit.name.ru} гото${unit.gender === "female" ? "ва" : "в"} к повышению. Осталось убедить HR.`,
        unit.faction === "robots" ? `${unit.name.en}: a firmware update is available.` : `${unit.name.en} is ready for a promotion. Now convince HR.`);
    }
  }

  /** Promotes to the next grade: full HP of the new grade, excess XP carries over, no action is spent. */
  function promote(unit: Unit): boolean {
    const needed = xpToPromote(unit);
    const next = nextGrade(unit);
    if (needed === null || !next || unit.xp < needed) return false;
    const from = unit.kind;
    unit.kind = next;
    unit.hp = UNIT_DEFINITIONS[next].maxHp;
    unit.xp = xpToPromote(unit) === null ? 0 : unit.xp - needed;
    if (unit.faction === game.playerFaction || game.tiles[unit.y * game.size + unit.x]?.explored) {
      const jokes = PROMOTION_JOKES[unit.faction];
      const joke = jokes[hash(`${game.seed}:${unit.id}:${game.turn}:promote`) % jokes.length];
      notify(`${unit.name.ru}: ${UNIT_DEFINITIONS[from].name} → ${UNIT_DEFINITIONS[next].name}. ${joke.ru}`,
        `${unit.name.en}: ${UNIT_NAMES_EN[from]} → ${UNIT_NAMES_EN[next]}. ${joke.en}`);
    }
    return true;
  }

  /** Ends the active side's turn. The player's END_TURN hands over to the bot; the bot's starts the next turn. */
  function endTurn(faction: Faction): void {
    for (const base of game.bases.filter((entry) => entry.owner === faction)) {
      const amount = incomeForRank(base.rank);
      game.tokens[faction] += amount;
      if (faction === game.playerFaction) incomeEvents.push({ id: ++ids.income, x: base.x, y: base.y, amount });
    }
    if (faction === game.playerFaction) {
      game.activeFaction = game.botFaction;
      for (const base of game.bases) delete base.captureResult;
      // The bot's turn starts from what its units and companies see now (as the player's does in refreshVisibility).
      revealForBot(game);
      return;
    }
    game.turn += 1;
    game.activeFaction = game.playerFaction;
    logEvent(game, `Начался ход ${game.turn}.`, `Turn ${game.turn} begins.`);
    for (const unit of game.units) {
      unit.moved = false;
      unit.attacked = false;
    }
    refreshVisibility();
  }

  function actorUnit(unitId: string): Unit | undefined {
    return game.units.find((candidate) => candidate.id === unitId && candidate.faction === game.activeFaction);
  }

  function run(command: PlayCommand): void {
    if (command.type === "RESOURCE_ARRIVED") {
      const pending = game.pendingProgress?.find((entry) => entry.id === command.id);
      if (pending) {
        game.pendingProgress = game.pendingProgress?.filter((entry) => entry.id !== command.id);
        const base = game.bases.find((entry) => entry.id === pending.baseId && entry.owner === pending.faction);
        if (base) addProgress(base, pending.progress);
      }
      return;
    }
    if (game.status !== "running") {
      throw new GameCommandError("Партия уже завершена.", "The game is already over.");
    }
    const actor = game.activeFaction;

    switch (command.type) {
      case "MOVE": {
        const unit = actorUnit(command.unitId);
        if (!unit || !moveUnit(unit, command.x, command.y)) {
          throw new GameCommandError("Нельзя переместиться: проверь маршрут, воду и оставшиеся очки движения.",
            "Can't move there: check the route, water and remaining movement.");
        }
        break;
      }
      case "ATTACK": {
        const attacker = actorUnit(command.unitId);
        const defender = game.units.find((unit) => unit.x === command.x && unit.y === command.y && unit.faction !== attacker?.faction);
        if (!attacker || !defender || !resolveAttack(attacker, defender)) {
          throw new GameCommandError("Цель недоступна для атаки или юнит уже сделал этот ход.",
            "The target is out of reach, or this unit has already acted.");
        }
        break;
      }
      case "HEAL": {
        const unit = actorUnit(command.unitId);
        if (!unit || !healUnit(unit)) {
          throw new GameCommandError("Лечение недоступно: юнит здоров или уже совершил действие.",
            "Can't heal: the unit is at full health or has already acted.");
        }
        break;
      }
      case "CAPTURE": {
        const base = game.bases.find((candidate) => candidate.id === command.baseId);
        const unit = actorUnit(command.unitId);
        if (!base || !unit || !completeCapture(base, unit)) {
          throw new GameCommandError("Захват недоступен: дождитесь следующего хода и сохраните юнита в компании.",
            "Takeover isn't ready: wait for the next turn and keep the unit in the company.");
        }
        break;
      }
      case "HARVEST":
        if (command.reward === "tokens" || !interactWithResource(command.x, command.y, command.baseId, actor)) {
          throw new GameCommandError("Ресурс недоступен: проверь компанию, её область и количество токенов.",
            "Resource unavailable: check the company, its area and your tokens.");
        }
        break;
      case "BUILD_BRIDGE": {
        const tile = tileAt(command.x, command.y);
        const base = game.bases.find((candidate) => candidate.id === command.baseId);
        const axis = tile && base ? bridgeAxis(game, base, tile, actor) : undefined;
        if (!tile || !base || !axis) {
          throw new GameCommandError("Мост недоступен: нужны 5 токенов, вода в области компании и суша с двух сторон.",
            "Can't build a bridge: you need 5 tokens, water near your company and land on both sides.");
        }
        game.tokens[actor] -= 5;
        tile.bridge = { axis, faction: actor };
        logEvent(game, "Построен мост.", "A bridge was built.");
        break;
      }
      case "HIRE":
        if (!hire(command.baseId, command.kind, actor)) {
          throw new GameCommandError("Не удалось нанять юнита: проверьте ранг компании, бюджет и вместимость.",
            "Can't hire: check the company level, budget and capacity.");
        }
        break;
      case "EXPAND_HARVEST_RANGE":
        if (!expandHarvestRange(command.baseId, actor)) {
          throw new GameCommandError("Нельзя расширить область компании: она уже расширена или нужно 10 токенов.",
            "Cannot expand the company's resource area. It is already expanded or you need 10 tokens.");
        }
        break;
      case "RESEARCH":
        if (!research(command.branch, actor)) {
          throw new GameCommandError("Исследование недоступно: нужна следующая технология в ветке и достаточно токенов.",
            "Research unavailable: you need the next technology in the branch and enough tokens.");
        }
        break;
      case "COFFEE":
        if (!chooseCoffee(command.unitId, command.reward, actor)) {
          throw new GameCommandError("Награда кофейни больше недоступна.", "The coffee shop reward is no longer available.");
        }
        break;
      case "PROMOTE": {
        const unit = actorUnit(command.unitId);
        if (!unit || !promote(unit)) {
          throw new GameCommandError(
            unit && xpToPromote(unit) === null ? "Это уже последний грейд: дальше только в менеджеры." : "Для повышения не хватает опыта.",
            unit && xpToPromote(unit) === null ? "This is already the top grade: the only way up is management." : "Not enough experience for a promotion.");
        }
        break;
      }
      case "COLLECT_COINS":
        if (!collectCoins(command.unitId, actor)) {
          throw new GameCommandError("Коины недоступны: дождитесь следующего хода и сохраните юнита на клетке.",
            "Coins unavailable: wait for the next turn and keep the unit on the tile.");
        }
        break;
      case "END_TURN":
        if (actor === game.playerFaction && game.pendingProgress?.length) {
          throw new GameCommandError("Дождитесь, пока звёзды долетят до компании.", "Wait for the stars to reach the company.");
        }
        endTurn(actor);
        break;
    }
  }

  /** Where the camera should look for a bot action, mirroring the old performBotAction call sites. */
  function focusOf(command: PlayCommand): { position: { x: number; y: number }; destination?: { x: number; y: number } } | null {
    switch (command.type) {
      case "MOVE": {
        const unit = actorUnit(command.unitId);
        return unit ? { position: { x: unit.x, y: unit.y }, destination: { x: command.x, y: command.y } } : null;
      }
      case "ATTACK": case "HEAL": case "CAPTURE": case "COFFEE": case "COLLECT_COINS": case "PROMOTE": {
        const unit = actorUnit(command.unitId);
        return unit ? { position: { x: unit.x, y: unit.y } } : null;
      }
      case "HARVEST": return { position: { x: command.x, y: command.y } };
      case "HIRE": {
        const base = game.bases.find((entry) => entry.id === command.baseId);
        return base ? { position: { x: base.x, y: base.y } } : null;
      }
      default: return null;
    }
  }

  function exec(command: PlayCommand): ExecResult {
    const focus = options.recordBotActions && game.activeFaction === game.botFaction && game.status === "running" ? focusOf(command) : null;
    let before: GameState | null = null;
    let position = focus?.position;
    const indexes = [combatEvents.length, resourceEvents.length, movementEvents.length, notifications.length] as const;
    if (focus) {
      const originVisible = Boolean(game.tiles[focus.position.y * game.size + focus.position.x]?.explored);
      const visible = originVisible || Boolean(focus.destination && game.tiles[focus.destination.y * game.size + focus.destination.x]?.explored);
      if (!originVisible && focus.destination) position = { ...focus.destination };
      if (visible) before = structuredClone(game);
    }
    try {
      run(command);
    } catch (error) {
      if (error instanceof GameCommandError) return { ok: false, error: { ru: error.ru, en: error.en } };
      throw error;
    }
    if (before && position) {
      botActions.push({
        position, before, after: structuredClone(game),
        combatEvents: combatEvents.slice(indexes[0]),
        resourceEvents: resourceEvents.slice(indexes[1]),
        movementEvents: movementEvents.slice(indexes[2]),
        events: notifications.slice(indexes[3]),
      });
    }
    return { ok: true };
  }

  return { state: game, events, exec };
}

const PROMOTION_JOKES: Record<Faction, { ru: string; en: string }[]> = {
  lorgoshki: [
    { ru: "Зарплата та же, ожидания ×2.", en: "Same salary, twice the expectations." },
    { ru: "Теперь можно говорить «это не мой скоуп».", en: "Now allowed to say \"that's out of my scope\"." },
    { ru: "В LinkedIn уже 200 поздравлений от незнакомцев.", en: "200 congratulations on LinkedIn from total strangers." },
    { ru: "Вместо прибавки — титул и пицца в пятницу.", en: "Instead of a raise: a new title and Friday pizza." },
  ],
  robots: [
    { ru: "Changelog: исправлены мелкие ошибки.", en: "Changelog: minor bug fixes." },
    { ru: "Перезагрузка прошла успешно. Почти.", en: "Reboot successful. Mostly." },
    { ru: "Новая версия, старые баги — теперь с анимацией.", en: "New version, same bugs — now animated." },
    { ru: "Лицензионное соглашение принято без чтения.", en: "License agreement accepted without reading." },
  ],
};

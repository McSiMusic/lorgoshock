import type { Base, BotAction, Cable, CombatEvent, CourierEvent, DeliveryItem, Faction, GameCommand, GameEvent, GameState, IncomeEvent, MovementEvent, PulseEvent, ResourceEvent, Tile, Unit, UnitKind } from "./model";
import { AI_STRATEGIES, CAPTURE_BONUS_TOKENS, CITY_EFFECT_TURNS, COFFEE_THROW_DAMAGE, DELIVERY_ITEMS, FRAMEWORK_AREA, UNIT_BY_TIER, UNIT_DEFINITIONS, UNIT_NAMES_EN } from "./model";
import { hash, makeIdentity } from "./names";
import { STARLINKEDIN_BRANCH, TECHNOLOGIES, researchCost } from "./technologies";
import {
  attackRange,
  availableTechnologyLevels,
  bridgeAxis,
  buildCables,
  cableCut,
  cablesAt,
  canAttack,
  canCounterattack,
  canStrikeAt,
  strikeHits,
  canEnter,
  canHarvest,
  canInfect,
  canMoveTo,
  canReboot,
  canSecurityCheck,
  canThrowAt,
  orderBlocker,
  roversNear,
  sabotagedCityAt,
  cityIncome,
  isUnitVisibleTo,
  captureExtremes,
  captureBonusRoll,
  captureBonusZone,
  captureRoll,
  captureZone,
  isStopInZone,
  SECURITY_CHECK_RADIUS,
  cityCapacity,
  cityOccupancy,
  damage,
  retaliation as retaliationDamage,
  expandResourceArea,
  gridDistance,
  healingAmount,
  hireCost,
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
import { currentTutorialStep, isTutorialCommand, tutorialGate } from "./tutorial";

/** Commands that change a running game. START and RESUME create a state and are handled by the caller. */
export type PlayCommand = Exclude<GameCommand, { type: "START" } | { type: "RESUME" } | { type: "START_TUTORIAL" }>;

export type EngineEvents = {
  combatEvents: CombatEvent[];
  /** Notable log entries for toasts. */
  events: GameEvent[];
  resourceEvents: ResourceEvent[];
  incomeEvents: IncomeEvent[];
  movementEvents: MovementEvent[];
  courierEvents: CourierEvent[];
  /** Scan waves (security audits, spotted viruses) for the map. */
  pulseEvents: PulseEvent[];
  botActions: BotAction[];
};

/** UI-only event id counters. They are not part of the game state; the worker keeps them across messages. */
export type EventIds = { combat: number; income: number; movement: number; courier?: number; pulse?: number };

export type EngineOptions = {
  /** Record before/after snapshots of visible bot actions for the UI replay. Off in headless runs. */
  recordBotActions?: boolean;
  ids?: EventIds;
  /** Read-only hook for statistics (simulator). Must not change the state. */
  observer?: {
    combat?(attacker: Unit, defender: Unit, dealt: number, counterattack: boolean, lethal: boolean): void;
    delivery?(item: DeliveryItem, delivered: boolean): void;
    stun?(attacker: Unit, target: Unit): void;
    strike?(attacker: Unit, hits: number, xpLost: number, kills: number): void;
    /** A takeover attempt: `attempt` is 1 for the first try. */
    capture?(unit: Unit, base: Base, success: boolean, attempt: number, bonus: boolean): void;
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
  return { combatEvents: [], events: [], resourceEvents: [], incomeEvents: [], movementEvents: [], courierEvents: [], pulseEvents: [], botActions: [] };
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
  const { combatEvents, resourceEvents, incomeEvents, movementEvents, courierEvents, pulseEvents, botActions } = events;
  const pulse = (event: Omit<PulseEvent, "id">) => pulseEvents.push({ id: (ids.pulse = (ids.pulse ?? 0) + 1), ...event });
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
    if (unit.kind === "virus" && cablesAt(game, unit).some((cable) => cable.faction !== unit.faction && !cable.infected)) {
      if (unit.faction === game.playerFaction) {
        logEvent(game, `${unit.name.ru} подключается к вражескому кабелю: заразить можно на следующем ходу.`,
          `${unit.name.en} taps into an enemy cable: it can infect it next turn.`);
      }
    }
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
    game.deliveries = game.deliveries.filter((entry) => entry.unitId !== unit.id);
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

    const retaliation = canCounterattack(game, defender, distance) ? retaliationDamage(attacker, defender, game) : 0;
    if (retaliation > 0) {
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

  function recordAttack(attacker: Unit, defender: Unit, counterattack: boolean, lethal: boolean, item?: "stun" | "framework"): void {
    const visible = (unit: Unit) => unit.faction === game.playerFaction
      || Boolean(game.tiles[unit.y * game.size + unit.x]?.explored);
    if (visible(attacker) && visible(defender)) {
      const advance = lethal && !counterattack && !item && gridDistance(attacker, defender) === 1;
      combatEvents.push({ id: ++ids.combat, attacker: { ...attacker }, defender: { ...defender }, counterattack, lethal, advance, ...(item ? { item } : {}) });
    }
  }

  /** Chatbot: instead of damage the target skips its next turn ("Your call is very important to us"). */
  function stunUnit(chatbot: Unit, target: Unit): boolean {
    if (chatbot.kind !== "chatbot" || !canAttack(game, chatbot, target)) return false;
    target.stun = "stunned";
    target.moved = true;
    target.attacked = true;
    chatbot.attacked = true;
    chatbot.moved = true;
    options.observer?.stun?.(chatbot, target);
    recordAttack(chatbot, target, false, false, "stun");
    const visible = chatbot.faction === game.playerFaction || target.faction === game.playerFaction || Boolean(game.tiles[chatbot.y * game.size + chatbot.x]?.explored);
    if (visible) {
      const joke = STUN_JOKES[hash(`${game.seed}:${chatbot.id}:${target.id}:${game.turn}`) % STUN_JOKES.length];
      const text = [`${chatbot.name.ru} дозвонился. На линии — ${target.name.ru}: оглушение, следующий ход пропущен. ${joke.ru}`,
        `${chatbot.name.en} gets through to ${target.name.en}: stunned, the next turn is skipped. ${joke.en}`] as const;
      if (target.faction === game.playerFaction) notify(...text);
      else logEvent(game, ...text);
    }
    return true;
  }

  /** Framework: a 3×3 strike around any tile 1–3 away. Full damage in the centre, half on the ring, −1 XP to every enemy hit. */
  function frameworkStrike(framework: Unit, at: { x: number; y: number }): boolean {
    if (!canStrikeAt(game, framework, at)) return false;
    framework.attacked = true;
    framework.moved = true;
    const hits = strikeHits(game, framework, at);
    const kills = hits.filter((hit) => hit.damage >= hit.unit.hp).length;
    options.observer?.strike?.(framework, hits.length, hits.reduce((sum, hit) => sum + hit.xpLoss, 0), kills);
    const ownStrike = framework.faction === game.playerFaction;
    const seenBefore = new Set(hits.filter((hit) => isUnitVisibleTo(game, game.playerFaction, hit.unit)).map((hit) => hit.unit.id));
    const seen = (unit: Unit) => seenBefore.has(unit.id);
    // One shot lands on the chosen tile and a wave rolls over the 3×3 zone: drawn when the player sees either end.
    if (ownStrike || isUnitVisibleTo(game, game.playerFaction, framework) || game.tiles[at.y * game.size + at.x]?.explored) {
      pulse({ x: at.x, y: at.y, radius: FRAMEWORK_AREA, kind: "strike", found: [...seenBefore], from: { x: framework.x, y: framework.y } });
    }
    for (const hit of hits) {
      const { unit } = hit;
      recordAttack(framework, unit, false, hit.damage >= unit.hp, "framework");
      unit.hp -= hit.damage;
      unit.xp = Math.max(0, unit.xp - hit.xpLoss);
      const visible = seen(unit);
      if (visible) {
        logEvent(game, `${unit.name.ru} под ударом ${framework.name.ru}: −${hit.damage} HP${hit.xpLoss ? ", −1 опыт" : ""}.`,
          `${unit.name.en} is hit by ${framework.name.en}: −${hit.damage} HP${hit.xpLoss ? ", −1 XP" : ""}.`);
      }
      if (unit.hp <= 0) {
        removeUnit(unit);
        if (visible) notifyDeath(unit);
      }
    }
    if (!hits.length) {
      if (ownStrike) notify("Фреймворк вышел, но его никто не установил.", "The framework shipped, but nobody installed it.");
    } else if (ownStrike || hits.some((hit) => hit.unit.faction === game.playerFaction)) {
      const joke = FRAMEWORK_JOKES[hash(`${game.seed}:${framework.id}:${game.turn}:strike`) % FRAMEWORK_JOKES.length];
      const hidden = hits.filter((hit) => !seen(hit.unit)).length;
      notify(`${framework.name.ru} выпускает новую версию: задето ${hits.length}${hidden ? ` (в тумане — ${hidden})` : ""}. ${joke.ru}`,
        `${framework.name.en} ships a new version: ${hits.length} hit${hidden ? ` (${hidden} in the fog)` : ""}. ${joke.en}`);
    }
    return true;
  }

  function moveUnit(unit: Unit, x: number, y: number): boolean {
    if (!canMoveTo(game, unit, { x, y })) return false;
    const range = movementRange(game, unit);
    const path = shortestPath(game, unit, { x, y }, range);
    if (!path?.length) return false;
    let steps = path.slice(0, range);
    // A hidden enemy virus on the way stops the move in front of it and is revealed.
    const blockedAt = steps.findIndex((step) => game.units.some((other) => other.x === step.x && other.y === step.y
      && other.faction !== unit.faction && !isUnitVisibleTo(game, unit.faction, other)));
    const blocker = blockedAt >= 0 ? game.units.find((other) => other.x === steps[blockedAt].x && other.y === steps[blockedAt].y) : undefined;
    if (blocker) {
      steps = steps.slice(0, blockedAt);
      // Back off to the last tile where the unit may stand (other units can be passed through, not stood on).
      while (steps.length && (unitAt(steps[steps.length - 1].x, steps[steps.length - 1].y) || !canEnter(game, unit, steps[steps.length - 1]))) steps.pop();
      blocker.revealed = true;
    }
    const from = { x: unit.x, y: unit.y };
    const originExplored = game.tiles[from.y * game.size + from.x]?.explored;
    const visibleBefore = isUnitVisibleTo(game, game.playerFaction, unit);
    if (steps.length) {
      const destination = steps[steps.length - 1];
      const oldBase = baseAt(unit.x, unit.y);
      if (oldBase?.capture?.unitId === unit.id) delete oldBase.capture;
      game.coffeeBreaks = game.coffeeBreaks.filter((coffee) => coffee.unitId !== unit.id);
      game.coinVisits = game.coinVisits.filter((visit) => visit.unitId !== unit.id);
      unit.x = destination.x;
      unit.y = destination.y;
      // A spotted virus hides again once it leaves its tile.
      delete unit.revealed;
    }
    unit.moved = true;
    const seen = isUnitVisibleTo(game, game.playerFaction, unit);
    if (steps.length && (unit.faction === game.playerFaction || (seen && game.tiles[unit.y * game.size + unit.x]?.visible))) {
      logEvent(game, `${unit.name.ru} исследует клетку ${unit.x}, ${unit.y}.`, `${unit.name.en} explores tile ${unit.x}, ${unit.y}.`);
    }
    if (blocker && (unit.faction === game.playerFaction || blocker.faction === game.playerFaction)) {
      pulse({ x: blocker.x, y: blocker.y, radius: 1, kind: "spotted", found: [blocker.id] });
      const joke = VIRUS_FOUND_JOKES[hash(`${game.seed}:${blocker.id}:${game.turn}:found`) % VIRUS_FOUND_JOKES.length];
      notify(unit.faction === game.playerFaction ? `${unit.name.ru} натыкается на вирус! ${joke.ru}` : `${unit.name.ru} заметил ваш вирус ${blocker.name.ru}. Он виден, пока не сдвинется.`,
        unit.faction === game.playerFaction ? `${unit.name.en} bumps into a virus! ${joke.en}` : `${unit.name.en} spotted your virus ${blocker.name.en}. It stays visible until it moves.`);
    }
    if (steps.length) claimPosition(unit);
    refreshVisibility();
    // The opponent's move is animated when any part of its path is in sight: the map fades it into or out of the fog.
    if (steps.length && unit.faction === game.botFaction
      && ((originExplored && visibleBefore) || steps.some((step) => isUnitVisibleTo(game, game.playerFaction, { ...unit, x: step.x, y: step.y })))) {
      movementEvents.push({ id: ++ids.movement, unitId: unit.id, from, to: { x: unit.x, y: unit.y }, path: steps });
    }
    return true;
  }

  /** INFECT: a virus that has waited a turn on an enemy cable infects every enemy cable through its tile. */
  function infect(unit: Unit): boolean {
    if (!canInfect(game, unit)) return false;
    const infected = cablesAt(game, unit).filter((cable) => cable.faction !== unit.faction && !cable.infected);
    for (const cable of infected) cable.infected = { faction: unit.faction, turn: game.turn };
    unit.moved = true;
    unit.attacked = true;
    const percent = Math.round(cableCut(game, unit.faction) * 100);
    for (const cable of infected) {
      const [a, b] = cable.baseIds.map((id) => game.bases.find((base) => base.id === id)!);
      if (unit.faction === game.playerFaction) {
        notify(`${unit.name.ru} заражает кабель «${a.name.ru}» — «${b.name.ru}»: доход обеих компаний −${percent}%.`,
          `${unit.name.en} infects the ${a.name.en} — ${b.name.en} cable: both companies' income −${percent}%.`);
      } else if (cable.faction === game.playerFaction) {
        notify(`Кабель «${a.name.ru}» — «${b.name.ru}» заражён: доход обеих компаний −${percent}%. Ваш кабель очень важен для нас. Перезагрузите его с любой клетки кабеля.`,
          `The ${a.name.en} — ${b.name.en} cable is infected: both companies' income −${percent}%. Your cable is very important to us. Reboot it from any of its tiles.`);
      }
    }
    // StarLinkedIn 3: the short circuit hits whoever stands on the cable right away (and again every Robots' turn).
    shortCircuit(unit.faction, infected);
    return true;
  }

  /** REBOOT: a unit on its side's infected cable clears the infection of every own cable through that tile. */
  function reboot(unit: Unit): boolean {
    if (!canReboot(game, unit)) return false;
    const cleared = cablesAt(game, unit).filter((cable) => cable.faction === unit.faction && cable.infected);
    const ours = cleared.filter((cable) => cable.infected?.faction === game.playerFaction);
    for (const cable of cleared) delete cable.infected;
    const city = sabotagedCityAt(game, unit);
    if (city) {
      const thrower = city.usb?.faction ?? city.capacityCut?.faction;
      delete city.usb;
      delete city.capacityCut;
      if (thrower === game.playerFaction) {
        notify(`«${city.name.ru}» откатила изменения: флешку отформатировали, опенспейс вернули.`,
          `${city.name.en} rolled back the changes: the USB stick is formatted, the open space is back.`);
      }
    }
    unit.moved = true;
    unit.attacked = true;
    if (unit.faction === game.playerFaction || game.tiles[unit.y * game.size + unit.x]?.visible) {
      // A green wave runs from the rebooter along each cleared cable (or lights the rebooted company).
      const cells = cleared.length
        ? cleared.flatMap((cable) => {
          const [a, b] = cable.baseIds.map((id) => game.bases.find((base) => base.id === id)!);
          return [{ x: a.x, y: a.y }, ...cable.cells.map((cell) => ({ x: cell.x, y: cell.y })), { x: b.x, y: b.y }];
        })
        : city ? [{ x: city.x, y: city.y }] : [];
      pulse({ x: unit.x, y: unit.y, radius: 0, kind: "reboot", found: [], cells });
      notify(`${unit.name.ru}: «А вы пробовали выключить и включить?» ${cleared.length ? "Кабель снова работает." : "Компания снова работает."}`,
        `${unit.name.en}: "Have you tried turning it off and on again?" ${cleared.length ? "The cable works again." : "The company works again."}`);
    }
    // The infector learns its sabotage is over even without seeing who fixed it.
    for (const cable of ours) {
      const [a, b] = cable.baseIds.map((id) => game.bases.find((base) => base.id === id)!);
      notify(`Противник перезагрузил кабель «${a.name.ru}» — «${b.name.ru}»: доход его компаний восстановлен. Вирус на кабеле может заразить его снова в свой ход.`,
        `The enemy rebooted the ${a.name.en} — ${b.name.en} cable: their income is back. A virus still on the cable can infect it again on its turn.`);
    }
    return true;
  }

  /** SECURITY_CHECK (security team 3): reveals enemy viruses within 3 tiles; they stay visible until they move. */
  function securityCheck(unit: Unit): boolean {
    if (!canSecurityCheck(game, unit)) return false;
    const found = game.units.filter((other) => other.kind === "virus" && other.faction !== unit.faction
      && gridDistance(other, unit) <= SECURITY_CHECK_RADIUS);
    for (const virus of found) {
      virus.revealed = true;
      // An exposed virus must be seen: its tile is uncovered for the auditor's side even if it was in the fog.
      if (unit.faction === game.playerFaction) {
        const tile = tileAt(virus.x, virus.y);
        if (tile) tile.explored = true;
      } else {
        revealForBot(game, { x: virus.x, y: virus.y, radius: 0 });
      }
    }
    unit.moved = true;
    unit.attacked = true;
    if (isUnitVisibleTo(game, game.playerFaction, unit)) {
      pulse({ x: unit.x, y: unit.y, radius: SECURITY_CHECK_RADIUS, kind: "security", found: found.map((virus) => virus.id) });
    }
    if (unit.faction === game.playerFaction) {
      notify(found.length ? `${unit.name.ru} проводит проверку безопасности: найдено вирусов — ${found.length}. Пароль «123456» не прошёл.`
        : `${unit.name.ru} проводит проверку безопасности: всё чисто. Можно снова клеить пароль на монитор.`,
      found.length ? `${unit.name.en} runs a security audit: viruses found — ${found.length}. "123456" didn't pass.`
        : `${unit.name.en} runs a security audit: all clear. Back to sticky-note passwords.`);
    } else if (found.some((virus) => virus.faction === game.playerFaction)) {
      notify("Проверка безопасности противника раскрыла ваш вирус. Он виден, пока не сдвинется.",
        "An enemy security audit exposed your virus. It stays visible until it moves.");
    }
    return true;
  }

  /** StarLinkedIn 3: at the start of the robots' turn enemy units on infected cable tiles take damage. */
  function infrastructureBlackout(faction: Faction): void {
    shortCircuit(faction, game.cables, faction);
  }

  /** StarLinkedIn 3 damage to enemy units on `cables` infected by `faction` (`turnOf`: at the start of whose turn). */
  function shortCircuit(faction: Faction, cables: Cable[], turnOf?: Faction): void {
    if (faction !== "robots" || game.tech[faction][STARLINKEDIN_BRANCH] < 3) return;
    const hit = new Set<string>();
    for (const cable of cables) {
      if (cable.infected?.faction !== faction) continue;
      for (const cell of cable.cells) {
        const victim = unitAt(cell.x, cell.y);
        if (victim && victim.faction !== faction) hit.add(victim.id);
      }
    }
    for (const victim of game.units.filter((unit) => hit.has(unit.id))) {
      const dealt = Math.min(victim.hp, BLACKOUT_DAMAGE);
      victim.hp -= dealt;
      const visible = victim.faction === game.playerFaction || Boolean(game.tiles[victim.y * game.size + victim.x]?.explored);
      if (visible) {
        logEvent(game, `Короткое замыкание на заражённом кабеле: ${victim.name.ru} теряет ${dealt} HP.`, `Short circuit on an infected cable: ${victim.name.en} loses ${dealt} HP.`);
        pulse({ x: victim.x, y: victim.y, radius: 0, kind: "shock", found: [victim.id], amount: dealt, ...(turnOf ? { turnOf } : {}) });
      }
      if (victim.hp <= 0) {
        removeUnit(victim);
        if (visible) notifyDeath(victim);
      }
    }
  }

  /** ORDER: a Lorgoshki unit orders a courier delivery; tokens are paid now, the item arrives next turn. */
  function order(unit: Unit, item: DeliveryItem): void {
    const blocker = orderBlocker(game, unit, item);
    if (blocker) throw new GameCommandError(ORDER_ERRORS[blocker].ru, ORDER_ERRORS[blocker].en);
    const cost = DELIVERY_ITEMS[item].cost;
    game.tokens.lorgoshki -= cost;
    game.deliveries.push({ id: game.nextDeliveryId++, unitId: unit.id, item, cost, arriveTurn: game.turn + 1 });
    if (unit.faction === game.playerFaction) {
      logEvent(game, `${unit.name.ru} заказывает ${ITEM_NAMES[item].ru} (−${cost} токенов): курьер приедет на следующем ходу.`,
        `${unit.name.en} orders ${ITEM_NAMES[item].en} (−${cost} tokens): the courier arrives next turn.`);
    } else if (isUnitVisibleTo(game, game.playerFaction, unit)) {
      // The Robots player hears about the order (not what was ordered): a rover within 2 tiles intercepts it.
      notify(`${unit.name.ru} что-то заказал${unit.gender === "female" ? "а" : ""}: курьер приедет на следующем ходу. Ровер в радиусе 2 перехватит заказ.`,
        `${unit.name.en} ordered something: the courier arrives next turn. A rover within 2 tiles intercepts it.`);
    } else {
      notify("Лоргошки что-то заказали: курьер уже в пути. Ровер в радиусе 2 от получателя перехватит заказ.",
        "The Lorgoshki ordered something: a courier is on the way. A rover within 2 tiles of the recipient intercepts it.");
    }
  }

  /** Nearest free land tile to a unit (where the courier stops); the unit's own tile if none is free. */
  function courierStop(unit: Unit): { x: number; y: number } {
    let best: { x: number; y: number } | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const tile of game.tiles) {
      const distance = gridDistance(tile, unit);
      if (distance === 0 || distance >= bestDistance || (tile.terrain === "water" && !tile.bridge) || unitAt(tile.x, tile.y) || baseAt(tile.x, tile.y)) continue;
      best = { x: tile.x, y: tile.y };
      bestDistance = distance;
    }
    return best ?? { x: unit.x, y: unit.y };
  }

  /** Start of a side's turn: its due courier deliveries arrive, unless an enemy rover is within 2 tiles of the recipient. */
  function deliverOrders(faction: Faction): void {
    const due = game.deliveries.filter((entry) => entry.arriveTurn <= game.turn
      && game.units.some((unit) => unit.id === entry.unitId && unit.faction === faction));
    if (!due.length) return;
    game.deliveries = game.deliveries.filter((entry) => !due.includes(entry));
    for (const entry of due) {
      const unit = game.units.find((candidate) => candidate.id === entry.unitId)!;
      const rover = roversNear(game, unit.faction, unit)[0];
      const visible = unit.faction === game.playerFaction || Boolean(game.tiles[unit.y * game.size + unit.x]?.visible);
      const from = courierStop(unit);
      if (visible) courierEvents.push({ id: (ids.courier = (ids.courier ?? 0) + 1), unitId: unit.id, from, to: { x: unit.x, y: unit.y }, item: entry.item, failed: Boolean(rover) });
      options.observer?.delivery?.(entry.item, !rover);
      if (rover) {
        const joke = COURIER_FAIL_JOKES[hash(`${game.seed}:${entry.id}:fail`) % COURIER_FAIL_JOKES.length];
        if (unit.faction === game.playerFaction) {
          notify(`Доставка сорвалась: ровер рядом с ${unit.name.ru} забрал заказ, ${entry.cost} токенов сгорели. ${joke.ru}`,
            `Delivery failed: a rover next to ${unit.name.en} took the order, ${entry.cost} tokens are gone. ${joke.en}`);
        } else if (rover.faction === game.playerFaction) {
          notify(`${rover.name.ru} перехватывает доставку противника: «${ITEM_NAMES[entry.item].ru}» теперь наш.`,
            `${rover.name.en} intercepts an enemy delivery: the ${ITEM_NAMES[entry.item].en} is ours now.`);
        }
        continue;
      }
      if (entry.item === "medkit") {
        const healed = Math.min(UNIT_DEFINITIONS[unit.kind].maxHp - unit.hp, Math.ceil(UNIT_DEFINITIONS[unit.kind].maxHp / 2));
        unit.hp += healed;
        if (visible) {
          logEvent(game, `Курьер привёз ${unit.name.ru} аптечку: +${healed} HP. Чаевые не включены.`,
            `A courier brought ${unit.name.en} a med kit: +${healed} HP. Tip not included.`);
        }
      } else {
        unit.item = entry.item;
        if (unit.faction === game.playerFaction) {
          notify(`Курьер привёз ${unit.name.ru} ${ITEM_NAMES[entry.item].ru}. ${ITEM_HINTS[entry.item].ru}`,
            `A courier brought ${unit.name.en} ${ITEM_NAMES[entry.item].en}. ${ITEM_HINTS[entry.item].en}`);
        }
      }
    }
  }

  /** THROW: a held item flies up to 3 tiles. Coffee hits a unit for 2 (no counterattack); a USB stick or capacity cut lands in a company. */
  function throwItem(unit: Unit, x: number, y: number): boolean {
    if (!canThrowAt(game, unit, { x, y }) || !unit.item) return false;
    const item = unit.item;
    delete unit.item;
    unit.attacked = true;
    unit.moved = true;
    if (item === "icedCoffee") {
      const target = unitAt(x, y)!;
      const dealt = Math.min(target.hp, COFFEE_THROW_DAMAGE);
      const lethal = dealt >= target.hp;
      options.observer?.combat?.(unit, target, dealt, false, lethal);
      const visible = unit.faction === game.playerFaction || target.faction === game.playerFaction || Boolean(game.tiles[unit.y * game.size + unit.x]?.explored);
      if (visible && (unit.faction === game.playerFaction || game.tiles[unit.y * game.size + unit.x]?.explored) && (target.faction === game.playerFaction || game.tiles[y * game.size + x]?.explored)) {
        combatEvents.push({ id: ++ids.combat, attacker: { ...unit }, defender: { ...target }, counterattack: false, lethal, advance: false, item: "icedCoffee" });
      }
      target.hp -= dealt;
      if (visible) logEvent(game, `${unit.name.ru} метает айс-латте в ${target.name.ru}: −${dealt} HP. Лёд был лишним.`, `${unit.name.en} throws an iced latte at ${target.name.en}: −${dealt} HP. The ice was a bit much.`);
      if (target.hp <= 0) {
        removeUnit(target);
        if (visible) notifyDeath(target);
        gainExperience(unit, visible);
      }
      return true;
    }
    const base = baseAt(x, y)!;
    const effect = { faction: unit.faction, turnsLeft: CITY_EFFECT_TURNS };
    if (item === "usb") base.usb = effect;
    else base.capacityCut = effect;
    const text = item === "usb"
      ? { ru: `доход −50% на ${CITY_EFFECT_TURNS} хода. «Нашёл на парковке, вставил — работает».`, en: `income −50% for ${CITY_EFFECT_TURNS} turns. "Found it in the parking lot, plugged it in — works."` }
      : { ru: `вместимость −1 на ${CITY_EFFECT_TURNS} хода. «Мы оптимизировали опенспейс».`, en: `capacity −1 for ${CITY_EFFECT_TURNS} turns. "We optimized the open space."` };
    if (unit.faction === game.playerFaction) {
      notify(`${unit.name.ru} подкидывает в «${base.name.ru}» ${ITEM_NAMES[item].ru}: ${text.ru}`, `${unit.name.en} slips ${ITEM_NAMES[item].en} into ${base.name.en}: ${text.en}`);
    } else if (base.owner === game.playerFaction) {
      notify(`В «${base.name.ru}» подкинули ${ITEM_NAMES[item].ru}: ${text.ru} Юнит на клетке компании может нажать «Перезагрузить».`,
        `Someone slipped ${ITEM_NAMES[item].en} into ${base.name.en}: ${text.en} A unit on the company tile can press Reboot.`);
    }
    return true;
  }

  /** End of a side's turn: thrown effects on its companies tick down (after income, so a USB stick cuts exactly 3 incomes). */
  function tickCityEffects(faction: Faction): void {
    for (const base of game.bases.filter((entry) => entry.owner === faction)) {
      for (const key of ["usb", "capacityCut"] as const) {
        const effect = base[key];
        if (!effect) continue;
        effect.turnsLeft -= 1;
        if (effect.turnsLeft > 0) continue;
        delete base[key];
        if (faction === game.playerFaction || effect.faction === game.playerFaction) {
          logEvent(game, key === "usb" ? `Флешка в «${base.name.ru}» выдохлась: доход снова полный.` : `В «${base.name.ru}» вернули рабочие места: вместимость восстановлена.`,
            key === "usb" ? `The USB stick in ${base.name.en} wore off: full income again.` : `${base.name.en} got its desks back: capacity restored.`);
        }
      }
    }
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

  function completeCapture(base: Base, unit: Unit, stop?: number): boolean {
    if (base.capture?.unitId !== unit.id || base.capture.faction !== unit.faction
      || base.capture.readyTurn > game.turn || base.owner === unit.faction
      || unit.x !== base.x || unit.y !== base.y || unit.moved || unit.attacked) return false;
    const attempt = (base.capture.attempts ?? 0) + 1;
    const zone = captureZone(game, base);
    const success = stop === undefined ? captureRoll(game, base) : isStopInZone(zone, stop);
    const bonusZone = captureBonusZone(game, base);
    const bonus = success && (stop === undefined ? captureBonusRoll(game, base) : bonusZone !== null && isStopInZone(bonusZone, stop));
    options.observer?.capture?.(unit, base, success, attempt, bonus);
    if (!success) {
      failCapture(base, unit, stop === undefined ? undefined : stop < zone.start ? "low" : "high");
      return true;
    }
    delete base.capture;
    for (const other of game.units) {
      if (other.homeBaseId === base.id && other.faction !== unit.faction) other.homeBaseId = null;
    }
    transferBase(game, base, unit.faction, unit);
    if (unit.faction === game.playerFaction || game.tiles[base.y * game.size + base.x]?.explored) {
      notify(unit.faction === "robots" ? `${unit.name.ru}: сокращение в «${base.name.ru}» завершено.` : `${unit.name.ru} получает оффер от «${base.name.ru}»!`,
        unit.faction === "robots" ? `${unit.name.en} completed the layoff at ${base.name.en}.` : `${unit.name.en} received an offer from ${base.name.en}!`);
    }
    if (bonus) {
      // The bonus strip: a stop right at the edge of "acceptable". Paid on top of the takeover.
      game.tokens[unit.faction] += CAPTURE_BONUS_TOKENS;
      if (unit.faction === game.playerFaction) incomeEvents.push({ id: ++ids.income, x: base.x, y: base.y, amount: CAPTURE_BONUS_TOKENS });
      if (unit.faction === game.playerFaction || game.tiles[base.y * game.size + base.x]?.explored) {
        notify(unit.faction === "robots" ? `Идеальное сокращение: ровно на грани допустимого. Бонус совета директоров +${CAPTURE_BONUS_TOKENS} токена.` : `Идеальный собес: продал себя ровно на грани наглости. Подъёмные +${CAPTURE_BONUS_TOKENS} токена.`,
          unit.faction === "robots" ? `Perfect layoff, right at the edge of legal. Board bonus: +${CAPTURE_BONUS_TOKENS} tokens.` : `Perfect interview, right at the edge of cheeky. Signing bonus: +${CAPTURE_BONUS_TOKENS} tokens.`);
      }
    }
    unit.homeBaseId = base.id;
    unit.moved = true;
    unit.attacked = true;
    base.captureResult = { faction: unit.faction, turn: game.turn };
    gainExperience(unit, unit.faction === game.playerFaction || Boolean(game.tiles[base.y * game.size + base.x]?.explored));
    refreshVisibility();
    return true;
  }

  /** "Sell yourself" failed: the action is spent, the unit stays, negotiations go on and the next zone is wider. */
  function failCapture(base: Base, unit: Unit, side?: "low" | "high"): void {
    const extremes = captureExtremes(game, base, unit.faction);
    base.capture!.attempts = (base.capture!.attempts ?? 0) + 1;
    unit.moved = true;
    unit.attacked = true;
    if (unit.faction !== game.playerFaction && !game.tiles[base.y * game.size + base.x]?.explored) return;
    const reason = side ? extremes[side] : undefined;
    if (unit.faction === "robots") {
      notify(`${unit.name.ru}: сокращение в «${base.name.ru}» отложено${reason ? ` — ${reason.ru.toLowerCase()}` : ": совет директоров вернётся к вопросу"}. Попытка — в следующий ход.`,
        `${unit.name.en}: the layoff at ${base.name.en} is postponed${reason ? `: ${reason.en.toLowerCase()}` : "; the board will revisit it"}. Try again next turn.`);
    } else {
      notify(`«${base.name.ru}»: «Мы вам перезвоним»${reason ? `. ${reason.ru}` : ""}. ${unit.name.ru} попробует снова в следующий ход.`,
        `${base.name.en}: "We'll call you back"${reason ? `. ${reason.en}` : ""}. ${unit.name.en} tries again next turn.`);
    }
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
    // A unit that neither moved nor acted this turn rests: it heals as with the Heal action (stunned units are marked as acted).
    for (const unit of game.units.filter((entry) => entry.faction === faction && !entry.moved && !entry.attacked)) {
      const amount = healingAmount(game, unit);
      if (amount <= 0) continue;
      unit.hp += amount;
      if (unit.faction === game.playerFaction || game.tiles[unit.y * game.size + unit.x]?.explored) {
        logEvent(game, `${unit.name.ru} никуда не ходит, отдыхает: +${amount} HP.`, `${unit.name.en} skipped the turn and rested: +${amount} HP.`);
      }
    }
    for (const base of game.bases.filter((entry) => entry.owner === faction)) {
      const amount = cityIncome(game, base);
      game.tokens[faction] += amount;
      if (faction === game.playerFaction) incomeEvents.push({ id: ++ids.income, x: base.x, y: base.y, amount });
    }
    tickCityEffects(faction);
    // Stun wears off at the end of the stunned side's turn; the following turn the unit is immune ("recovering").
    for (const unit of game.units.filter((entry) => entry.faction === faction && entry.stun)) {
      if (unit.stun === "recovering") delete unit.stun;
      else unit.stun = "recovering";
    }
    if (faction === game.playerFaction) {
      game.activeFaction = game.botFaction;
      for (const base of game.bases) delete base.captureResult;
      // The bot's turn starts from what its units and companies see now (as the player's does in refreshVisibility).
      revealForBot(game);
      infrastructureBlackout(game.botFaction);
      deliverOrders(game.botFaction);
      return;
    }
    game.turn += 1;
    game.activeFaction = game.playerFaction;
    logEvent(game, `Начался ход ${game.turn}.`, `Turn ${game.turn} begins.`);
    for (const unit of game.units) {
      // A unit stunned during the bot's turn skips this turn.
      const stunned = unit.stun === "stunned";
      unit.moved = stunned;
      unit.attacked = stunned;
    }
    infrastructureBlackout(game.playerFaction);
    deliverOrders(game.playerFaction);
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
        if (attacker?.kind === "framework") {
          if (!frameworkStrike(attacker, { x: command.x, y: command.y })) {
            throw new GameCommandError("Фреймворк сюда не достанет: нужна клетка на расстоянии 1–3, и юнит в этот ход ещё не атаковал.",
              "The Framework can't reach that: pick a tile 1–3 away, and the unit must not have attacked this turn.");
          }
          break;
        }
        const defender = game.units.find((unit) => unit.x === command.x && unit.y === command.y && unit.faction !== attacker?.faction);
        if (attacker?.kind === "chatbot") {
          if (!defender || !stunUnit(attacker, defender)) {
            throw new GameCommandError("Не дозвониться: цель дальше 2 клеток, не видна, уже оглушена или только пришла в себя.",
              "Can't get through: the target is more than 2 tiles away, out of sight, already stunned or just recovered.");
          }
          break;
        }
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
        if (command.stop !== undefined && (typeof command.stop !== "number" || !Number.isFinite(command.stop) || command.stop < 0 || command.stop > 1)) {
          throw new GameCommandError("Указатель за пределами шкалы.", "The pointer is off the scale.");
        }
        if (!base || !unit || !completeCapture(base, unit, command.stop)) {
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
        buildCables(game);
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
      case "INFECT": {
        const unit = actorUnit(command.unitId);
        if (!unit || !infect(unit)) {
          throw new GameCommandError("Заражение недоступно: вирус должен простоять ход на вражеском незаражённом кабеле и не действовать.",
            "Can't infect: the virus must wait a turn on an uninfected enemy cable without acting.");
        }
        break;
      }
      case "REBOOT": {
        const unit = actorUnit(command.unitId);
        if (!unit || !reboot(unit)) {
          throw new GameCommandError("Перезагрузка недоступна: юнит должен стоять на заражённом кабеле своей стороны и ещё не действовать.",
            "Can't reboot: the unit must stand on an infected cable of its side and not have acted yet.");
        }
        break;
      }
      case "SECURITY_CHECK": {
        const unit = actorUnit(command.unitId);
        if (!unit || !securityCheck(unit)) {
          throw new GameCommandError("Проверка безопасности недоступна: нужна Служба безопасности 3, и юнит в этот ход ещё не ходил и не действовал.",
            "Security audit unavailable: you need Security team 3, and the unit must not have moved or acted this turn.");
        }
        break;
      }
      case "ORDER": {
        const unit = actorUnit(command.unitId);
        if (!unit || !(command.item in DELIVERY_ITEMS)) throw new GameCommandError("Заказ недоступен.", "The order is unavailable.");
        order(unit, command.item);
        break;
      }
      case "THROW": {
        const unit = actorUnit(command.unitId);
        if (!unit || !throwItem(unit, command.x, command.y)) {
          throw new GameCommandError("Бросок недоступен: нужен предмет в руках, цель в радиусе 3, и юнит ещё не атаковал.",
            "Can't throw: you need an item in hand, a target within 3 tiles, and the unit must not have attacked yet.");
        }
        break;
      }
      case "AI_MEMORY": {
        const { memory } = command;
        const counters = [memory.since, memory.threatTurns, memory.calmTurns, memory.switches];
        if (!(AI_STRATEGIES[actor] as readonly string[]).includes(memory.strategy) || !counters.every((value) => Number.isInteger(value) && value >= 0)) {
          throw new GameCommandError("Неизвестная стратегия ИИ.", "Unknown AI strategy.");
        }
        game.ai = { ...game.ai, [actor]: { ...memory } };
        break;
      }
      case "TUTORIAL_NEXT": {
        // Checked and counted by the tutorial gate in exec(); only a scripted grant changes anything.
        const grant = currentTutorialStep(game)?.grant;
        if (grant) {
          game.tokens[actor] += grant;
          logEvent(game, `Грант по обучению: +${grant} токенов.`, `Tutorial grant: +${grant} tokens.`);
        }
        break;
      }
      case "END_TURN":
        if (actor === game.playerFaction && game.pendingProgress?.length) {
          throw new GameCommandError("Дождитесь, пока звёзды долетят до компании.", "Wait for the stars to reach the company.");
        }
        endTurn(actor);
        break;
    }
  }

  /** Where the camera should look for a bot action, mirroring the old performBotAction call sites. */
  function focusOf(command: PlayCommand): { position: { x: number; y: number }; destination?: { x: number; y: number }; mover?: Unit } | null {
    if ("unitId" in command && command.type !== "MOVE") {
      const unit = actorUnit(command.unitId);
      if (unit && !isUnitVisibleTo(game, game.playerFaction, unit)) return null;
    }
    switch (command.type) {
      case "MOVE": {
        // Whether the player sees the mover is decided after the move too: a unit walking out of the fog is a step of
        // the replay (or it pops up and vanishes), one that stays unseen (a hidden virus, the fog) is not.
        const unit = actorUnit(command.unitId);
        return unit ? { position: { x: unit.x, y: unit.y }, destination: { x: command.x, y: command.y }, mover: unit } : null;
      }
      case "ATTACK": case "HEAL": case "CAPTURE": case "COFFEE": case "COLLECT_COINS": case "PROMOTE":
      case "INFECT": case "REBOOT": case "SECURITY_CHECK": case "ORDER": case "THROW": {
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
    const indexes = [combatEvents.length, resourceEvents.length, movementEvents.length, notifications.length, pulseEvents.length] as const;
    const moverSeenBefore = focus?.mover ? isUnitVisibleTo(game, game.playerFaction, focus.mover) : true;
    if (focus) {
      const originVisible = moverSeenBefore && Boolean(game.tiles[focus.position.y * game.size + focus.position.x]?.explored);
      const visible = originVisible || Boolean(focus.destination && game.tiles[focus.destination.y * game.size + focus.destination.x]?.explored);
      if (!originVisible && focus.destination) position = { ...focus.destination };
      if (visible) before = structuredClone(game);
    }
    const tutorialError = tutorialGate(game, command);
    if (tutorialError) return { ok: false, error: tutorialError };
    const countsForTutorial = isTutorialCommand(game, command);
    try {
      run(command);
    } catch (error) {
      if (error instanceof GameCommandError) return { ok: false, error: { ru: error.ru, en: error.en } };
      throw error;
    }
    if (countsForTutorial && game.tutorial) game.tutorial = { ...game.tutorial, step: game.tutorial.step + 1 };
    const moverSeen = !focus?.mover || moverSeenBefore || isUnitVisibleTo(game, game.playerFaction, focus.mover);
    if (before && position && moverSeen) {
      botActions.push({
        position, before, after: structuredClone(game),
        combatEvents: combatEvents.slice(indexes[0]),
        resourceEvents: resourceEvents.slice(indexes[1]),
        movementEvents: movementEvents.slice(indexes[2]),
        pulseEvents: pulseEvents.slice(indexes[4]),
        events: notifications.slice(indexes[3]),
      });
    }
    return { ok: true };
  }

  return { state: game, events, exec };
}

/** StarLinkedIn 3 damage to enemy units on infected cable tiles (raised from 2 by the author: the blackout must hurt). */
const BLACKOUT_DAMAGE = 5;

const ITEM_NAMES: Record<DeliveryItem, { ru: string; en: string }> = {
  icedCoffee: { ru: "айс-латте", en: "an iced latte" },
  usb: { ru: "заражённую флешку", en: "an infected USB stick" },
  capacityCut: { ru: "приказ об оптимизации", en: "an optimization memo" },
  medkit: { ru: "аптечку", en: "a med kit" },
};

const ITEM_HINTS: Record<Exclude<DeliveryItem, "medkit">, { ru: string; en: string }> = {
  icedCoffee: { ru: "Можно метнуть во врага в радиусе 3: −2 HP без ответного удара.", en: "Throw it at an enemy within 3 tiles: −2 HP, no counterattack." },
  usb: { ru: "Подкинь во вражескую компанию в радиусе 3: доход −50% на 3 хода.", en: "Slip it into an enemy company within 3 tiles: income −50% for 3 turns." },
  capacityCut: { ru: "Подкинь во вражескую компанию в радиусе 3: вместимость −1 на 3 хода.", en: "Slip it into an enemy company within 3 tiles: capacity −1 for 3 turns." },
};

const ORDER_ERRORS: Record<"faction" | "locked" | "pending" | "holding" | "tokens", { ru: string; en: string }> = {
  faction: { ru: "Курьеров заказывают только Лоргошки — и только в свой ход.", en: "Only Lorgoshki order couriers, and only on their turn." },
  locked: { ru: "Этот заказ откроется веткой «Доставка».", en: "This order is unlocked by the Delivery branch." },
  pending: { ru: "Курьер уже в пути к этому юниту: один заказ за раз.", en: "A courier is already on its way to this unit: one order at a time." },
  holding: { ru: "Руки заняты: сначала используй то, что уже привезли.", en: "Hands are full: use what was already delivered first." },
  tokens: { ru: "Не хватает токенов на заказ.", en: "Not enough tokens for the order." },
};

const STUN_JOKES: { ru: string; en: string }[] = [
  { ru: "«Ваш звонок очень важен для нас».", en: "\"Your call is very important to us.\"" },
  { ru: "«Оставайтесь на линии, вам ответит первый освободившийся оператор».", en: "\"Please hold, the next available agent will be with you shortly.\"" },
  { ru: "«Для связи с оператором нажмите 0». Оператора нет.", en: "\"Press 0 to speak to an agent.\" There is no agent." },
  { ru: "«Опишите проблему одним словом». Не получилось.", en: "\"Describe your issue in one word.\" It didn't work." },
];

const FRAMEWORK_JOKES: { ru: string; en: string }[] = [
  { ru: "Вчерашний опыт устарел.", en: "Yesterday's experience is deprecated." },
  { ru: "В вакансиях уже требуют пять лет опыта в нём.", en: "Job posts already ask for five years of it." },
  { ru: "Документация будет позже.", en: "Docs coming soon." },
];

const COURIER_FAIL_JOKES: { ru: string; en: string }[] = [
  { ru: "Курьер ушёл в стартап.", en: "The courier left for a startup." },
  { ru: "Статус заказа: «Передан в службу доставки». Навсегда.", en: "Order status: \"Handed to the carrier.\" Forever." },
  { ru: "Курьер не нашёл подъезд и сдался.", en: "The courier couldn't find the entrance and gave up." },
];

const VIRUS_FOUND_JOKES: { ru: string; en: string }[] = [
  { ru: "Подозрительный файл в общей папке.", en: "A suspicious file in the shared folder." },
  { ru: "«Срочно: обновите пароль» — письмо было не от IT.", en: "\"Urgent: update your password\" wasn't from IT." },
  { ru: "Флешка с надписью «Зарплаты 2026» оказалась не той.", en: "The USB stick labeled \"Salaries 2026\" wasn't what it seemed." },
  { ru: "Антивирус проснулся впервые с 2019 года.", en: "The antivirus woke up for the first time since 2019." },
];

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

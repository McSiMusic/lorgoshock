/**
 * The scripted tutorial: a hand-built 8×8 game per faction, a list of steps, and the enemy's moves by turn.
 * It runs on the ordinary engine: the only difference is the gate below, which accepts nothing but the current step's command,
 * and the worker, which plays the scripted enemy turn instead of the AI. Pure and deterministic.
 */
import type { EngineSession, PlayCommand } from "./engine";
import type { Base, Faction, GameState, Terrain, Tile, Unit, UnitKind } from "./model";
import { UNIT_DEFINITIONS } from "./model";
import { makeIdentity } from "./names";
import { buildCables, revealAround, revealForBot } from "./rules";
import { claimCityTerritory } from "./territory";

type Localized = { ru: string; en: string };
type Point = { x: number; y: number };

/** A UI element the coach points at (`data-tutorial` attribute in GameShell). */
export type TutorialUi = "end-turn" | "capture" | "promote" | "coffee" | "tech" | "security" | "reboot" | "order" | "throw" | "bridge" | "infect" | `hire:${UnitKind}` | `harvest`;

export type TutorialStep = {
  text: Localized;
  /** What to highlight: a map tile and/or a UI element. */
  target?: { tile?: Point; ui?: TutorialUi };
  /** The command that completes the step; an info step has none and goes on with TUTORIAL_NEXT. */
  expect?: Partial<PlayCommand> & { type: PlayCommand["type"] };
  /** Refusal text for any other command (defaults to a generic one). */
  hint?: Localized;
  /** Tokens the player gets when this info step is read (a scripted grant: the tutorial's economy is otherwise real). */
  grant?: number;
};

export type TutorialScript = {
  steps: TutorialStep[];
  /** The enemy's commands after the player's END_TURN of the given turn (the worker adds the enemy's END_TURN). */
  enemy: Record<number, PlayCommand[]>;
};

const SEED = "tutorial";
const SIZE = 8;
const PLAYER_HOME: Point = { x: 1, y: 6 };
const STARTUP: Point = { x: 3, y: 6 };
const ENEMY_HOME: Point = { x: 6, y: 4 };
/** Robots only: a Lorgoshki branch on this side of the river; its cable to their home company is the virus's target. */
const ENEMY_BRANCH: Point = { x: 3, y: 3 };
const COFFEE: Point = { x: 2, y: 4 };
const MOUNTAIN: Point = { x: 2, y: 5 };
/** A mountain by the river: from it the far bank (and the rival's company) comes into view. */
const RIVER_MOUNTAIN: Point = { x: 4, y: 5 };
const FOREST: Point = { x: 0, y: 7 };
const FOREST_2: Point = { x: 0, y: 6 };
const BRIDGE: Point = { x: 5, y: 4 };
/** Where the first enemy stands when it attacks the unit on the mountain. */
const ATTACKER: Point = { x: 3, y: 4 };
const NEXT_TO_ATTACKER: Point = { x: 3, y: 5 };
/** Lorgoshki: the infected cable tile between the home company and the startup. */
const CABLE_TILE: Point = { x: 2, y: 6 };
/** Robots: the first tile of the Lorgoshki cable (branch → home). */
const ENEMY_CABLE_TILE: Point = { x: 3, y: 2 };
/** Robots: the virus's stop on the way from the farm to the cable. */
const VIRUS_STOP: Point = { x: 1, y: 4 };

/** x → across, y → down. `.` plain, `f` forest, `m` mountain, `w` water, `g` geese, `c` coffee shop. */
const MAP = [
  "..f....m",
  ".....w..",
  ".....w..",
  ".....w..",
  "..c..w..",
  "..m.mw..",
  "f....wg.",
  "f....w.f",
];

const TERRAIN: Record<string, Terrain> = { ".": "plain", g: "plain", c: "plain", f: "forest", m: "mountain", w: "water" };

function buildTiles(): Tile[] {
  return MAP.flatMap((row, y) => [...row].map((cell, x): Tile => ({
    x, y, terrain: TERRAIN[cell], geese: cell === "g", poi: cell === "c" ? "coffee" : null, poiClaimed: false, explored: false, visible: false,
  })));
}

function unit(id: string, faction: Faction, kind: UnitKind, at: Point, homeBaseId: string, extra: Partial<Unit> = {}): Unit {
  return {
    id, ...makeIdentity(SEED, id, faction, kind, []), ...at, faction, kind, homeBaseId,
    hp: UNIT_DEFINITIONS[kind].maxHp, xp: 0, moved: false, attacked: false, ...extra,
  };
}

const NAMES: Record<string, Localized> = {
  "home-player:lorgoshki": { ru: "Коворкинг «Надежда»", en: "Hope Coworking" },
  "home-player:robots": { ru: "Ферма «Эффективность»", en: "Efficiency Farm" },
  "home-bot:robots": { ru: "Дата-центр «Оптимум»", en: "Optimum Data Center" },
  "home-bot:lorgoshki": { ru: "Кофейный стартап «Пивот»", en: "Pivot Coffee Startup" },
  "branch:lorgoshki": { ru: "Филиал «Аджайл»", en: "Agile Branch" },
  startup: { ru: "Гаражный стартап", en: "Garage Startup" },
};

/**
 * The tutorial game for `faction`. It starts like a real game: fog, one unit standing in the home company, 7 tokens, no technologies.
 * The enemy's units already wait in the fog; the scripted enemy moves them.
 */
export function createTutorialGame(faction: Faction): GameState {
  const enemy: Faction = faction === "lorgoshki" ? "robots" : "lorgoshki";
  const base = (id: string, at: Point, owner: Faction | null, key: string, rank = 1): Base =>
    ({ id, name: NAMES[key], ...at, owner, rank, progress: 0, resourceRange: 3 });
  const bases: Base[] = [
    base("home-player", PLAYER_HOME, faction, `home-player:${faction}`),
    // The rival has played a few turns already: level 2, room for its three units.
    base("home-bot", ENEMY_HOME, enemy, `home-bot:${enemy}`, 2),
    base("startup", STARTUP, null, "startup"),
  ];
  if (faction === "robots") bases.push(base("branch", ENEMY_BRANCH, enemy, "branch:lorgoshki"));

  const units = faction === "lorgoshki" ? [
    unit("p1", "lorgoshki", "junior", PLAYER_HOME, "home-player"),
    // e1 is a bit battered already: after the counterattack on the mountain one strike finishes it.
    unit("e1", "robots", "workerBot", { x: 4, y: 2 }, "home-bot", { hp: 8 }),
    unit("e2", "robots", "virus", { x: 4, y: 7 }, "home-bot"),
    unit("e3", "robots", "workerBot", { x: 7, y: 5 }, "home-bot"),
  ] : [
    unit("p1", "robots", "workerBot", PLAYER_HOME, "home-player"),
    unit("e1", "lorgoshki", "junior", { x: 4, y: 2 }, "home-bot", { hp: 8 }),
    unit("e3", "lorgoshki", "junior", { x: 2, y: 2 }, "branch"),
    unit("e4", "lorgoshki", "junior", { x: 7, y: 5 }, "home-bot"),
  ];

  const state: GameState = {
    seed: SEED,
    size: SIZE,
    playerFaction: faction,
    botFaction: enemy,
    turn: 1,
    activeFaction: faction,
    territoryVersion: 1,
    tokens: { lorgoshki: 7, robots: 7 },
    tiles: buildTiles(),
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
    tutorial: { faction, step: 0 },
    status: "running",
  };
  buildCables(state);
  for (const city of bases) if (city.owner !== null) claimCityTerritory(state, city);
  revealAround(state);
  // The scripted enemy knows the whole map: its moves are fixed, the fog only matters for the player.
  state.botExplored = "1".repeat(SIZE * SIZE);
  revealForBot(state);
  return state;
}

/** Id of the unit of `kind` hired on `turn` (the engine numbers hires per turn from 1). */
const HIRED = (faction: Faction, kind: UnitKind, turn: number) => `${faction}-${kind}-${turn}-1`;

const L = (ru: string, en: string): Localized => ({ ru, en });
const END_TURN: TutorialStep = { text: L("Завершай ход.", "End the turn."), target: { ui: "end-turn" }, expect: { type: "END_TURN" } };

const J2 = HIRED("lorgoshki", "junior", 1);

const LORGOSHKI: TutorialScript = {
  steps: [
    // Turn 1: the basics.
    { text: L("Привет! Ты играешь за Лоргошков — команду уставших оптимистов. Цель — захватить последнюю компанию Роботов. Где она, пока не видно: карта в тумане, и он рассеивается вокруг твоих юнитов и компаний.",
      "Hi! You lead the Lorgoshki, a team of tired optimists. Your goal: take over the Robots' last company. Where it is, nobody knows yet: the map is fogged, and the fog clears around your units and companies.") },
    { text: L("Это твой единственный джуниор, он стоит в вашей компании. Выбери его и шагни на подсвеченную клетку: юниты ходят на одну клетку, в том числе по диагонали.",
      "This is your only junior, standing in your company. Select them and step onto the highlighted tile: units move one tile, diagonals included."),
      target: { tile: CABLE_TILE }, expect: { type: "MOVE", unitId: "p1", ...CABLE_TILE } },
    { text: L("Компания освободилась — теперь в ней можно нанимать. Нажми на неё и найми второго джуниора за 2 токена. Новичок выйдет на работу со следующего хода: онбординг.",
      "The company is free now, so you can hire there. Tap it and hire a second junior for 2 tokens. The newcomer starts next turn: onboarding."),
      target: { tile: PLAYER_HOME, ui: "hire:junior" }, expect: { type: "HIRE", baseId: "home-player", kind: "junior" } },
    { text: L("На сегодня всё. Нажми «Завершить ход»: компании принесут токены, потом походят Роботы.",
      "That's it for today. Press End Turn: your companies bring tokens, then the Robots move."),
      target: { ui: "end-turn" }, expect: { type: "END_TURN" } },
    // Turn 2: startup, mountain view, resources.
    { text: L("Впереди гаражный стартап. Свободную компанию можно захватить: шагни в неё, и начнутся переговоры.",
      "Ahead is a garage startup. A free company can be taken over: step in and negotiations begin."),
      target: { tile: STARTUP }, expect: { type: "MOVE", unitId: "p1", ...STARTUP } },
    { text: L("Переговоры начались. Оффер будет готов на следующем ходу, если джуниор останется на месте. Ждать звонка — тоже работа.",
      "Negotiations have started. The offer is ready next turn if the junior stays put. Waiting for a callback is a job too."),
      target: { tile: STARTUP } },
    { text: L("Новичка — на гору. С горы видно на 3 клетки, а не на одну.", "Send the newcomer up the mountain. From a mountain you see 3 tiles, not 1."),
      target: { tile: MOUNTAIN }, expect: { type: "MOVE", unitId: J2, ...MOUNTAIN } },
    { text: L("Туман отступил — и вот робот. Он идёт к нам. Ничего, у нас есть план. И кофе.",
      "The fog lifted, and there's a robot. It's coming our way. Fine: we have a plan. And coffee."),
      target: { tile: { x: 4, y: 3 } } },
    { text: L("Пока есть время, растим компанию. Собери подсвеченный лес за 2 токена: +1 к прогрессу. Доход и место даёт только новый уровень, а до 2-го нужно 2 прогресса. Так что в игре либо качай компанию до уровня целиком, либо держи токены про запас — вдруг что-то случится.",
      "While there's time, grow the company. Gather the highlighted forest for 2 tokens: +1 progress. Only a new level brings income and room, and level 2 takes 2 progress. So in a real game either level the company up in one go or keep the tokens in reserve: you never know what happens next."),
      target: { tile: FOREST, ui: "harvest" }, expect: { type: "HARVEST", ...FOREST, baseId: "home-player" } },
    END_TURN,
    // Turn 3: takeover, grant, cover.
    { text: L("Оффер готов. Выбери джуниора на стартапе, нажми «Принять оффер» и останови указатель в зелёной зоне. Сегодня она на всю шкалу — повезло.",
      "The offer is ready. Select the junior on the startup, press Accept Offer and stop the pointer in the green zone. Today it's the whole scale: lucky you."),
      target: { tile: STARTUP, ui: "capture" }, expect: { type: "CAPTURE", baseId: "startup", unitId: "p1" } },
    { text: L("Бизнес-ангел впечатлился захватом и перевёл грант: +25 токенов. В настоящей игре так не бывает, но обучение — особый случай. Потратим с умом.",
      "A business angel liked the takeover and sent a grant: +25 tokens. This never happens in a real game, but the tutorial is special. Spend it wisely."),
      grant: 25 },
    { text: L("Робот подошёл к горе. Гора, лес и своя компания дают укрытие: защита ×1,5 — меньше урона и сильнее ответ. Пусть новичок стоит там.",
      "The robot has reached the mountain. Mountains, forests and your own company give cover: defense ×1.5 — less damage, a harder answer. Let the newcomer stay there."),
      target: { tile: MOUNTAIN } },
    { ...END_TURN, text: L("Завершай ход и смотри, как работает укрытие.", "End the turn and watch the cover work.") },
    // Turn 4: strike, promotion, coffee, security.
    { text: L("Укрытие сработало: робот снял всего 3 HP и сам получил сдачи. Пора добить.",
      "Cover worked: the robot knocked off only 3 HP and got hit back. Time to finish it."), target: { tile: ATTACKER } },
    { text: L("Выбери джуниора на стартапе и встань рядом с роботом.", "Select the junior on the startup and step next to the robot."),
      target: { tile: NEXT_TO_ATTACKER }, expect: { type: "MOVE", unitId: "p1", ...NEXT_TO_ATTACKER } },
    { text: L("Нажми на робота. Перед ударом видно урон и ответный удар. Раненый робот этот созвон не переживёт.",
      "Tap the robot. Before the strike you see the damage and the counterattack. A wounded robot won't survive this call."),
      target: { tile: ATTACKER }, expect: { type: "ATTACK", unitId: "p1", ...ATTACKER } },
    { text: L("Победитель занимает клетку врага. Захват и победа дали опыт — хватает на повышение. Нажми значок над юнитом: Мидл сильнее, а повышение ещё и лечит.",
      "The winner takes the enemy's tile. The takeover and the win gave experience: enough for a promotion. Tap the badge above the unit: a middle is stronger, and promotion heals too."),
      target: { tile: ATTACKER, ui: "promote" }, expect: { type: "PROMOTE", unitId: "p1" } },
    { text: L("Новичок заслужил кофе. Отправь его в кофейню: награду можно забрать со следующего хода.",
      "The newcomer has earned a coffee. Send them to the coffee shop: the reward is ready next turn."),
      target: { tile: COFFEE }, expect: { type: "MOVE", unitId: J2, ...COFFEE } },
    { text: L("Роботы любят вирусы: те невидимы и режут доход по кабелям между компаниями. Открой технологии и изучи «Подозрительную активность» в ветке «Служба безопасности».",
      "Robots love viruses: invisible, they cut income along the cables between companies. Open Technologies and research Suspicious Activity in the Security team branch."),
      target: { ui: "tech" }, expect: { type: "RESEARCH", branch: 2 } },
    END_TURN,
    // Turn 5: coffee and the virus hunt.
    { text: L("Видишь «!» над юнитами? В радиусе 3 клеток вирус. А кабель между компаниями уже заражён: их доход урезан вдвое.",
      "See the \"!\" above your units? A virus is within 3 tiles. And the cable between your companies is already infected: their income is cut in half."),
      target: { tile: CABLE_TILE } },
    { text: L("Сначала кофе. Выбери джуниора в кофейне и возьми «Скорость»: он будет ходить на две клетки. Навсегда. Кофе-брейк занимает весь ход.",
      "Coffee first. Select the junior at the coffee shop and take Speed: they'll move two tiles. Forever. A coffee break takes the whole turn."),
      target: { tile: COFFEE, ui: "coffee" }, expect: { type: "COFFEE", unitId: J2, reward: "movement" } },
    { text: L("Охота на вирус. В технологиях изучи второй уровень Службы безопасности — «Пеленгатор».",
      "Virus hunt. In Technologies, research the second Security level: Direction Finder."),
      target: { ui: "tech" }, expect: { type: "RESEARCH", branch: 2 } },
    { text: L("И третий — «Проверку безопасности»: она раскрывает вирусы рядом. Грант уходит по назначению.",
      "And the third, Security Audit: it reveals nearby viruses. The grant goes where it should."),
      target: { ui: "tech" }, expect: { type: "RESEARCH", branch: 2 } },
    { text: L("Выбери мидла и нажми «Проверка». Это его действие на ход.",
      "Select the middle and press Audit. That's their action for the turn."),
      target: { tile: ATTACKER, ui: "security" }, expect: { type: "SECURITY_CHECK", unitId: "p1" } },
    { ...END_TURN, text: L("Попался! Вирус виден, пока не сдвинется. Завершай ход — займёмся им завтра.", "Gotcha! The virus stays visible until it moves. End the turn: we'll deal with it tomorrow.") },
    // Turn 6: the virus dies, scouting, courier.
    { text: L("Мидл, на гору — рядом с вирусом.", "Middle, up the mountain, next to the virus."),
      target: { tile: MOUNTAIN }, expect: { type: "MOVE", unitId: "p1", ...MOUNTAIN } },
    { text: L("Ударь вирус. У него 1 HP — без шансов.", "Hit the virus. It has 1 HP: no chance."),
      target: { tile: CABLE_TILE }, expect: { type: "ATTACK", unitId: "p1", ...CABLE_TILE } },
    { text: L("Быстрого джуниора — на гору у реки: две клетки за ход, а с горы видно на тот берег.",
      "Send the speedy junior to the mountain by the river: two tiles per turn, and from there you can see the far bank."),
      target: { tile: RIVER_MOUNTAIN }, expect: { type: "MOVE", unitId: J2, ...RIVER_MOUNTAIN } },
    { text: L("Вот она — последняя компания Роботов. И охранник рядом.", "There it is: the Robots' last company. With a guard next to it."),
      target: { tile: ENEMY_HOME } },
    { text: L("Закажи джуниору курьера с айс-латте: кнопка «Заказать». Курьер приедет на следующем ходу, латте можно бросить во врага.",
      "Order a courier with an iced latte for the junior: the Order button. It arrives next turn, and the latte can be thrown at an enemy."),
      target: { tile: RIVER_MOUNTAIN, ui: "order" }, expect: { type: "ORDER", unitId: J2, item: "icedCoffee" } },
    END_TURN,
    // Turn 7: reboot, bridge, latte, into the company.
    { text: L("Вирус удалён, но кабель всё ещё заражён, а мидл как раз стоит на нём. Нажми «Перезагрузить»: а вы пробовали выключить и включить?",
      "The virus is gone, but the cable is still infected, and the middle is standing right on it. Press Reboot: have you tried turning it off and on again?"),
      target: { tile: CABLE_TILE, ui: "reboot" }, expect: { type: "REBOOT", unitId: "p1" } },
    { text: L("Курьер привёз латте. Нужен мост: выбери воду у горы и нажми «Построить мост» (5 токенов).",
      "The courier brought the latte. Now a bridge: select the water by the mountain and press Build Bridge (5 tokens)."),
      target: { tile: BRIDGE, ui: "bridge" }, expect: { type: "BUILD_BRIDGE", ...BRIDGE, baseId: "home-player" } },
    { text: L("По мосту — прямо в компанию Роботов. Две клетки — как раз хватит.", "Across the bridge, straight into the Robots' company. Two tiles: just enough."),
      target: { tile: ENEMY_HOME }, expect: { type: "MOVE", unitId: J2, ...ENEMY_HOME } },
    { text: L("Брось латте в охранника: кнопка «Бросить», затем нажми на робота. 4 урона без ответа.",
      "Throw the latte at the guard: the Throw button, then tap the robot. 4 damage, no counter."),
      target: { tile: { x: 7, y: 5 }, ui: "throw" }, expect: { type: "THROW", unitId: J2, x: 7, y: 5 } },
    { ...END_TURN, text: L("Завершай ход. Переговоры начались — главное, продержаться.", "End the turn. Negotiations are on: just hold out.") },
    // Turn 8: the finale.
    { text: L("Финал. Выбери джуниора в компании Роботов и нажми «Принять оффер» — это их последняя компания.",
      "The finale. Select the junior in the Robots' company and press Accept Offer: it's their last company."),
      target: { tile: ENEMY_HOME, ui: "capture" }, expect: { type: "CAPTURE", baseId: "home-bot", unitId: J2 } },
  ],
  enemy: {
    1: [{ type: "MOVE", unitId: "e1", x: 4, y: 3 }],
    2: [{ type: "MOVE", unitId: "e1", ...ATTACKER }],
    3: [{ type: "ATTACK", unitId: "e1", ...MOUNTAIN }, { type: "MOVE", unitId: "e2", ...CABLE_TILE }],
    4: [{ type: "INFECT", unitId: "e2" }],
    7: [{ type: "ATTACK", unitId: "e3", ...ENEMY_HOME }],
  },
};

const R2 = HIRED("robots", "workerBot", 1);
const VIRUS = HIRED("robots", "virus", 3);
const ROVER = HIRED("robots", "rover", 4);

const ROBOTS: TutorialScript = {
  steps: [
    // Turn 1: the basics.
    { text: L("Добро пожаловать в отдел Роботов. Задача квартала — оптимизировать последнюю компанию Лоргошков. Где она, пока не видно: карта в тумане, и он рассеивается вокруг твоих юнитов и компаний.",
      "Welcome to the Robots department. This quarter's objective: optimize the Lorgoshki's last company. Where it is, nobody knows yet: the map is fogged, and the fog clears around your units and companies.") },
    { text: L("Это твой единственный рабочий робот, он стоит на ферме. Выбери его и шагни на подсвеченную клетку: юниты ходят на одну клетку, в том числе по диагонали.",
      "This is your only worker robot, standing on the farm. Select it and step onto the highlighted tile: units move one tile, diagonals included."),
      target: { tile: CABLE_TILE }, expect: { type: "MOVE", unitId: "p1", ...CABLE_TILE } },
    { text: L("Ферма освободилась — теперь на ней можно производить. Нажми на неё и выпусти второго робота за 3 токена. Он включится со следующего хода.",
      "The farm is free now, so it can produce. Tap it and build a second robot for 3 tokens. It powers on next turn."),
      target: { tile: PLAYER_HOME, ui: "hire:workerBot" }, expect: { type: "HIRE", baseId: "home-player", kind: "workerBot" } },
    { text: L("План на ход выполнен. Нажми «Завершить ход»: компании принесут токены, потом походят Лоргошки.",
      "Turn plan complete. Press End Turn: your companies bring tokens, then the Lorgoshki move."),
      target: { ui: "end-turn" }, expect: { type: "END_TURN" } },
    // Turn 2: startup, mountain view, resources.
    { text: L("Впереди гаражный стартап. Свободную компанию можно поглотить: шагни в неё, и запустится процедура.",
      "Ahead is a garage startup. A free company can be absorbed: step in and the procedure starts."),
      target: { tile: STARTUP }, expect: { type: "MOVE", unitId: "p1", ...STARTUP } },
    { text: L("Процедура запущена. Завершить её можно на следующем ходу, если робот останется на месте.",
      "The procedure has started. It can be completed next turn if the robot stays put."), target: { tile: STARTUP } },
    { text: L("Второго робота — на гору: оттуда сенсоры видят на 3 клетки, а не на одну.", "Second robot: up the mountain. From there its sensors see 3 tiles, not 1."),
      target: { tile: MOUNTAIN }, expect: { type: "MOVE", unitId: R2, ...MOUNTAIN } },
    { text: L("На горизонте Лоргошки: один идёт к нам, другой сидит у своего филиала. Их филиал связан кабелем с главной компанией — запомни.",
      "Lorgoshki on the horizon: one is coming our way, another sits by their branch. That branch is linked by cable to their main company: remember that."),
      target: { tile: { x: 4, y: 3 } } },
    { text: L("Ресурсы растят компанию. Собери подсвеченный лес за 2 токена: +1 к прогрессу. Одно дерево уровня не даёт — до 2-го нужно 2 прогресса. Поэтому либо качай компанию до уровня целиком, либо держи токены про запас: вдруг что-то случится. Второй лес соберём на следующем ходу.",
      "Resources grow your company. Gather the highlighted forest for 2 tokens: +1 progress. One tree doesn't make a level: level 2 takes 2 progress. So either level the company up in one go or keep the tokens in reserve, just in case. We'll gather the second forest next turn."),
      target: { tile: FOREST, ui: "harvest" }, expect: { type: "HARVEST", ...FOREST, baseId: "home-player" } },
    END_TURN,
    // Turn 3: takeover, budget, virus.
    { text: L("Процедура готова. Выбери робота на стартапе, нажми кнопку захвата и останови указатель в зелёной зоне. Сегодня она на всю шкалу.",
      "The procedure is ready. Select the robot on the startup, press the takeover button and stop the pointer in the green zone. Today it's the whole scale."),
      target: { tile: STARTUP, ui: "capture" }, expect: { type: "CAPTURE", baseId: "startup", unitId: "p1" } },
    { text: L("Совет директоров одобрил бюджет: +25 токенов. В настоящей игре так не бывает — разовая акция для обучения.",
      "The board approved a budget: +25 tokens. This never happens in a real game: a one-off for the tutorial."), grant: 25 },
    { text: L("Главное оружие Роботов — вирус: Лоргошки его не видят, а он режет доход по их кабелям. Открой технологии и изучи «Кабельный саботаж» в ветке StarLinkedIn.",
      "The Robots' main weapon is the virus: the Lorgoshki can't see it, and it cuts income along their cables. Open Technologies and research Cable Sabotage in the StarLinkedIn branch."),
      target: { ui: "tech" }, expect: { type: "RESEARCH", branch: 1 } },
    { text: L("Чтобы выпускать больше юнитов, развивай компании: каждая держит на 1 юнита больше своего уровня. Собери второй лес — ферма дорастёт до 2 уровня, и места станет больше.",
      "To build more units, grow your companies: each keeps one unit more than its level. Gather the second forest: the farm reaches level 2 and gets more room."),
      target: { tile: FOREST_2, ui: "harvest" }, expect: { type: "HARVEST", ...FOREST_2, baseId: "home-player" } },
    { text: L("Ферма выросла. Нажми на неё и выпусти вирус за 6 токенов.", "The farm has grown. Tap it and build a virus for 6 tokens."),
      target: { tile: PLAYER_HOME, ui: "hire:virus" }, expect: { type: "HIRE", baseId: "home-player", kind: "virus" } },
    { text: L("Лоргошок подошёл к горе. Гора, лес и своя компания дают укрытие: защита ×1,5 — меньше урона и сильнее ответ. Пусть робот стоит там.",
      "A Lorgosh has reached the mountain. Mountains, forests and your own company give cover: defense ×1.5 — less damage, a harder answer. Let the robot stay there."),
      target: { tile: MOUNTAIN } },
    { ...END_TURN, text: L("Завершай ход и смотри, как работает укрытие.", "End the turn and watch the cover work.") },
    // Turn 4: strike, firmware update, rover.
    { text: L("Укрытие сработало: урон меньше, а Лоргошок получил сдачи. Добиваем.", "Cover worked: less damage, and the Lorgosh got hit back. Let's finish it."),
      target: { tile: ATTACKER } },
    { text: L("Выбери робота на стартапе и встань рядом с Лоргошком.", "Select the robot on the startup and step next to the Lorgosh."),
      target: { tile: NEXT_TO_ATTACKER }, expect: { type: "MOVE", unitId: "p1", ...NEXT_TO_ATTACKER } },
    { text: L("Нажми на Лоргошка. Перед ударом виден урон и ответный удар. Оптимизация штата.",
      "Tap the Lorgosh. Before the strike you see the damage and the counterattack. Headcount optimization."),
      target: { tile: ATTACKER }, expect: { type: "ATTACK", unitId: "p1", ...ATTACKER } },
    { text: L("Захват и победа дали опыт — доступно обновление прошивки. Нажми значок над роботом: v2 сильнее, а обновление ещё и чинит.",
      "The takeover and the win gave experience: a firmware update is available. Tap the badge above the robot: v2 is stronger, and the update repairs it too."),
      target: { tile: ATTACKER, ui: "promote" }, expect: { type: "PROMOTE", unitId: "p1" } },
    { text: L("Вирус ходит на две клетки. Веди его к кабелю Лоргошков: сначала на подсвеченную клетку.",
      "The virus moves two tiles. Lead it to the Lorgoshki cable: first onto the highlighted tile."),
      target: { tile: VIRUS_STOP }, expect: { type: "MOVE", unitId: VIRUS, ...VIRUS_STOP } },
    { text: L("Стартап свободен — выпусти там ровера за 5 токенов. Ровер срывает доставки Лоргошков в радиусе 2 клеток.",
      "The startup is free: build a rover there for 5 tokens. A rover ruins Lorgoshki deliveries within 2 tiles."),
      target: { tile: STARTUP, ui: "hire:rover" }, expect: { type: "HIRE", baseId: "startup", kind: "rover" } },
    { text: L("Робота с горы — в кофейню. Награду выдадут со следующего хода. Даже роботам нужен кофе. Для смазки.",
      "The robot on the mountain: to the coffee shop. The reward is ready next turn. Even robots need coffee. For lubrication."),
      target: { tile: COFFEE }, expect: { type: "MOVE", unitId: R2, ...COFFEE } },
    END_TURN,
    // Turn 5: rover vs courier, virus on the cable.
    { text: L("Лоргошок у филиала заказал курьера с латте — хочет бросить его в нас. Курьер приедет в начале их хода.",
      "The Lorgosh by the branch ordered a courier with a latte: they want to throw it at us. The courier arrives at the start of their turn."),
      target: { tile: { x: 2, y: 3 } } },
    { text: L("Поставь ровера на гору: до Лоргошка будет 2 клетки — доставка сорвётся.", "Put the rover on the mountain: it'll be 2 tiles from the Lorgosh, and the delivery will fail."),
      target: { tile: MOUNTAIN }, expect: { type: "MOVE", unitId: ROVER, ...MOUNTAIN } },
    { text: L("Кофе готов. Выбери робота в кофейне и возьми «Скорость»: две клетки за ход навсегда.",
      "Coffee's ready. Select the robot at the coffee shop and take Speed: two tiles per turn, forever."),
      target: { tile: COFFEE, ui: "coffee" }, expect: { type: "COFFEE", unitId: R2, reward: "movement" } },
    { text: L("Вирус — на кабель Лоргошков. Заразить его можно, если простоять на нём ход.", "Virus: onto the Lorgoshki cable. It can infect it after standing there for a turn."),
      target: { tile: ENEMY_CABLE_TILE }, expect: { type: "MOVE", unitId: VIRUS, ...ENEMY_CABLE_TILE } },
    { text: L("Открой технологии и изучи «Влагозащиту IP68» в ветке «Конструкция»: +0,5 к защите всех роботов.",
      "Open Technologies and research IP68 Water Resistance in the Construction branch: +0.5 defense for all robots."),
      target: { ui: "tech" }, expect: { type: "RESEARCH", branch: 0 } },
    END_TURN,
    // Turn 6: infection, scouting.
    { text: L("Доставка сорвалась — ровер своё дело знает.", "The delivery failed: the rover knows its job."), target: { tile: MOUNTAIN } },
    { text: L("Вирус простоял на кабеле ход. Выбери его и нажми «Заразить»: доход обеих компаний Лоргошков урезан вдвое.",
      "The virus has sat on the cable for a turn. Select it and press Infect: both Lorgoshki companies lose half their income."),
      target: { tile: ENEMY_CABLE_TILE, ui: "infect" }, expect: { type: "INFECT", unitId: VIRUS } },
    { text: L("Быстрого робота — на гору у реки: две клетки за ход, а с горы видно на тот берег.",
      "Send the speedy robot to the mountain by the river: two tiles per turn, and from there you can see the far bank."),
      target: { tile: RIVER_MOUNTAIN }, expect: { type: "MOVE", unitId: R2, ...RIVER_MOUNTAIN } },
    { text: L("Вот она — последняя компания Лоргошков.", "There it is: the Lorgoshki's last company."), target: { tile: ENEMY_HOME } },
    END_TURN,
    // Turn 7: bridge, into the company.
    { text: L("Нужен мост. Выбери воду у горы и нажми «Построить мост» (5 токенов).", "Now a bridge. Select the water by the mountain and press Build Bridge (5 tokens)."),
      target: { tile: BRIDGE, ui: "bridge" }, expect: { type: "BUILD_BRIDGE", ...BRIDGE, baseId: "home-player" } },
    { text: L("По мосту — прямо в компанию Лоргошков. Две клетки — как раз хватит.", "Across the bridge, straight into the Lorgoshki company. Two tiles: just enough."),
      target: { tile: ENEMY_HOME }, expect: { type: "MOVE", unitId: R2, ...ENEMY_HOME } },
    { text: L("У Лоргошков есть ещё филиал. Шагни в него роботом v2: побеждает тот, у кого останутся компании.",
      "The Lorgoshki also have a branch. Step into it with the v2: whoever keeps a company wins."),
      target: { tile: ENEMY_BRANCH }, expect: { type: "MOVE", unitId: "p1", ...ENEMY_BRANCH } },
    { ...END_TURN, text: L("Завершай ход. Обе процедуры запущены — главное, продержаться.", "End the turn. Both procedures are running: just hold out.") },
    // Turn 8: the finale.
    { text: L("Сначала филиал. Выбери робота v2 в филиале Лоргошков и нажми кнопку захвата.",
      "The branch first. Select the v2 in the Lorgoshki branch and press the takeover button."),
      target: { tile: ENEMY_BRANCH, ui: "capture" }, expect: { type: "CAPTURE", baseId: "branch", unitId: "p1" } },
    { text: L("Финал. Выбери робота в компании Лоргошков и нажми кнопку захвата — это их последняя компания.",
      "The finale. Select the robot in the Lorgoshki company and press the takeover button: it's their last company."),
      target: { tile: ENEMY_HOME, ui: "capture" }, expect: { type: "CAPTURE", baseId: "home-bot", unitId: R2 } },
  ],
  enemy: {
    1: [{ type: "MOVE", unitId: "e1", x: 4, y: 3 }],
    2: [{ type: "MOVE", unitId: "e1", ...ATTACKER }],
    3: [{ type: "ATTACK", unitId: "e1", ...MOUNTAIN }],
    4: [{ type: "MOVE", unitId: "e3", x: 2, y: 3 }, { type: "ORDER", unitId: "e3", item: "icedCoffee" }],
  },
};

export const TUTORIALS: Record<Faction, TutorialScript> = { lorgoshki: LORGOSHKI, robots: ROBOTS };

/** The current step, or null when the game is not a tutorial or the script is over (free play). */
export function currentTutorialStep(state: Pick<GameState, "tutorial">): TutorialStep | null {
  if (!state.tutorial) return null;
  return TUTORIALS[state.tutorial.faction].steps[state.tutorial.step] ?? null;
}

function matches(expect: NonNullable<TutorialStep["expect"]>, command: PlayCommand): boolean {
  return Object.entries(expect).every(([key, value]) => (command as Record<string, unknown>)[key] === value);
}

/** Commands of the player's turn in a tutorial that the script checks (not internal ones, not the enemy's turn). */
export function isTutorialCommand(state: GameState, command: PlayCommand): boolean {
  return Boolean(state.tutorial) && state.status === "running" && state.activeFaction === state.playerFaction
    && command.type !== "RESOURCE_ARRIVED" && command.type !== "AI_MEMORY" && currentTutorialStep(state) !== null;
}

const GENERIC_HINT = L("В обучении сейчас нужно другое действие — смотри подсказку вверху.", "The tutorial needs a different action now: see the tip at the top.");

/** Refusal for a command the current step does not expect; null when the command may run. */
export function tutorialGate(state: GameState, command: PlayCommand): Localized | null {
  if (command.type === "TUTORIAL_NEXT" && !isTutorialCommand(state, command)) return L("Сейчас не обучение.", "This is not a tutorial step.");
  if (!isTutorialCommand(state, command)) return null;
  const step = currentTutorialStep(state)!;
  if (!step.expect) return command.type === "TUTORIAL_NEXT" ? null : L("Сначала прочитай подсказку и нажми «Далее».", "Read the tip first and press Next.");
  return matches(step.expect, command) ? null : step.hint ?? GENERIC_HINT;
}

/** The scripted enemy turn: plays the commands for the current turn (the caller ends the enemy turn). Returns false if one was refused. */
export function playTutorialEnemyTurn(session: EngineSession): boolean {
  const state = session.state;
  if (!state.tutorial) return true;
  const commands = TUTORIALS[state.tutorial.faction].enemy[state.turn] ?? [];
  return commands.every((command) => session.exec(command).ok);
}

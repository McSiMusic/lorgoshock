import type { Base, Faction, GameState, Terrain, Tile, Unit, UnitKind } from "./model";
import { UNIT_DEFINITIONS } from "./model";
import { makeIdentity } from "./names";
import { buildCables, revealAround, revealForBot } from "./rules";
import { claimCityTerritory } from "./territory";

/**
 * Debug scenarios: ready-made 8×8 positions that put one mechanic on screen right away (a security audit's wave,
 * a rover's zone, units walking out of the fog, healing, takeover badges, every building), so it can be checked
 * without playing a whole game. Shown in the debug menu of a dev build (or with ?debug=1). A scenario game is
 * marked with `debugScenario` and never overwrites the real save.
 */
type Point = { x: number; y: number };
type Localized = { ru: string; en: string };

export type ScenarioId = "reveal" | "spotted" | "rover" | "fog" | "heal" | "capture" | "captureLevels" | "buildings" | "framework" | "cable" | "terrain";

export type Scenario = { id: ScenarioId; title: Localized; hint: Localized; create: () => GameState };

const SIZE = 8;
const TERRAIN: Record<string, Terrain> = { ".": "plain", f: "forest", m: "mountain", w: "water" };
const NAMES: Localized[] = [
  { ru: "Коворкинг «Отладка»", en: "Debug Coworking" },
  { ru: "Дата-центр «Тест»", en: "Test Data Center" },
  { ru: "Стартап «Фича»", en: "Feature Startup" },
  { ru: "Стартап «Хотфикс»", en: "Hotfix Startup" },
  { ru: "Филиал «Рефакторинг»", en: "Refactoring Branch" },
  { ru: "Офис «Легаси»", en: "Legacy Office" },
  { ru: "Офис «Деплой»", en: "Deploy Office" },
];

type BaseSpec = { at: Point; owner: Faction | null; rank?: number };
type UnitSpec = { id: string; faction: Faction; kind: UnitKind; at: Point; home?: number; extra?: Partial<Unit> };

function board(id: ScenarioId, faction: Faction, map: string[], baseSpecs: BaseSpec[], unitSpecs: UnitSpec[], tech: Partial<GameState["tech"]> = {}, revealAll = false): GameState {
  const seed = `debug-${id}`;
  const tiles = map.flatMap((row, y) => [...row].map((cell, x): Tile => ({
    x, y, terrain: TERRAIN[cell] ?? "plain", geese: false, poi: null, poiClaimed: false, explored: false, visible: false,
  })));
  const bases: Base[] = baseSpecs.map((spec, index) => ({
    id: `b${index}`, name: NAMES[index % NAMES.length], ...spec.at, owner: spec.owner, rank: spec.rank ?? 1, progress: 0, resourceRange: 3,
  }));
  const units: Unit[] = unitSpecs.map((spec) => ({
    id: spec.id, ...makeIdentity(seed, spec.id, spec.faction, spec.kind, []), ...spec.at, faction: spec.faction, kind: spec.kind,
    homeBaseId: spec.home === undefined ? null : `b${spec.home}`, hp: UNIT_DEFINITIONS[spec.kind].maxHp, xp: 0, moved: false, attacked: false, ...spec.extra,
  }));
  const state: GameState = {
    seed, size: SIZE, playerFaction: faction, botFaction: faction === "lorgoshki" ? "robots" : "lorgoshki", turn: 3, activeFaction: faction,
    territoryVersion: 1, tokens: { lorgoshki: 30, robots: 30 }, tiles, bases, units,
    tech: { lorgoshki: tech.lorgoshki ?? [0, 0, 0], robots: tech.robots ?? [0, 0, 0] },
    logs: [], nextEventId: 1, coffeeBreaks: [], coinVisits: [], cables: [], deliveries: [], nextDeliveryId: 1,
    status: "running", debugScenario: id,
  };
  buildCables(state);
  for (const base of bases) if (base.owner !== null) claimCityTerritory(state, base);
  if (revealAll) for (const tile of state.tiles) tile.explored = true;
  revealAround(state);
  state.botExplored = "1".repeat(SIZE * SIZE);
  revealForBot(state);
  return state;
}

const OPEN = ["........", "........", "........", "........", "........", "........", "........", "........"];
const HOMES: BaseSpec[] = [{ at: { x: 1, y: 6 }, owner: "lorgoshki", rank: 2 }, { at: { x: 6, y: 1 }, owner: "robots", rank: 2 }];

export const SCENARIOS: Scenario[] = [
  {
    id: "reveal",
    title: { ru: "Проверка безопасности (волна)", en: "Security audit (scan wave)" },
    hint: { ru: "Выбери Сеньора и нажми «Проверка»: волна пройдёт радиус 3 и раскроет два спрятанных вируса.", en: "Select the Senior and press Audit: the wave sweeps radius 3 and exposes two hidden viruses." },
    create: () => board("reveal", "lorgoshki", OPEN, HOMES, [
      { id: "p1", faction: "lorgoshki", kind: "senior", at: { x: 3, y: 4 }, home: 0 },
      { id: "v1", faction: "robots", kind: "virus", at: { x: 5, y: 3 }, home: 1 },
      { id: "v2", faction: "robots", kind: "virus", at: { x: 2, y: 2 }, home: 1 },
      { id: "e1", faction: "robots", kind: "workerBot", at: { x: 6, y: 2 }, home: 1 },
    ], { lorgoshki: [0, 0, 3] }),
  },
  {
    id: "spotted",
    title: { ru: "Наткнуться на вирус", en: "Bump into a virus" },
    hint: { ru: "Джуниор окружён водой — сходи на единственную подсвеченную клетку. Там прячется вирус: красный импульс и тревога.", en: "Water surrounds the Junior: step onto the only highlighted tile. A virus hides there: a red ping and the alarm." },
    create: () => board("spotted", "lorgoshki", ["........", "........", "........", "ww......", "........", "ww......", "........", "........"], HOMES, [
      { id: "p1", faction: "lorgoshki", kind: "junior", at: { x: 0, y: 4 }, home: 0 },
      { id: "v1", faction: "robots", kind: "virus", at: { x: 1, y: 4 }, home: 1 },
      { id: "e1", faction: "robots", kind: "workerBot", at: { x: 6, y: 2 }, home: 1 },
    ]),
  },
  {
    id: "rover",
    title: { ru: "Ровер: зона и превью боя", en: "Rover: zone and attack preview" },
    hint: { ru: "Нажми на ровера — подсветится его зона. Выбери Джуниора: над целями превью «−урон ↩ответ», ровер отвечает больно. Закажи доставку — красные клетки опасны.", en: "Tap the rover: its zone lights up. Select the Junior: targets show “−damage ↩answer”, the rover answers hard. Order a delivery: red tiles are dangerous." },
    create: () => board("rover", "lorgoshki", OPEN, HOMES, [
      { id: "p1", faction: "lorgoshki", kind: "junior", at: { x: 3, y: 4 }, home: 0 },
      { id: "p2", faction: "lorgoshki", kind: "middle", at: { x: 2, y: 5 }, home: 0 },
      { id: "e1", faction: "robots", kind: "rover", at: { x: 4, y: 3 }, home: 1 },
      { id: "e2", faction: "robots", kind: "workerBot", at: { x: 4, y: 5 }, home: 1, extra: { hp: 4 } },
    ], { lorgoshki: [0, 3, 0] }),
  },
  {
    id: "fog",
    title: { ru: "Враги в тумане", en: "Enemies in the fog" },
    hint: { ru: "Заверши ход и смотри: два робота плавно выкатываются из тумана к Сеньору, а не появляются рывком.", en: "End the turn and watch: two robots roll out of the fog towards the Senior instead of popping up." },
    create: () => board("fog", "lorgoshki", OPEN, HOMES, [
      { id: "p1", faction: "lorgoshki", kind: "senior", at: { x: 2, y: 4 }, home: 0 },
      { id: "e1", faction: "robots", kind: "workerBot", at: { x: 4, y: 3 }, home: 1 },
      { id: "e2", faction: "robots", kind: "workerBotV2", at: { x: 4, y: 5 }, home: 1 },
    ]),
  },
  {
    id: "heal",
    title: { ru: "Лечение и отдых", en: "Healing and rest" },
    hint: { ru: "Нажми «Лечение» у Мидла — сердечки. Джуниора не трогай и заверши ход: он отдохнёт сам. Раненый робот вдали подлечится отвёрткой.", en: "Press Heal on the Mid-level: hearts. Leave the Junior alone and end the turn: it rests by itself. The wounded robot far away heals with a screwdriver." },
    create: () => board("heal", "lorgoshki", OPEN, HOMES, [
      { id: "p1", faction: "lorgoshki", kind: "junior", at: { x: 1, y: 6 }, home: 0, extra: { hp: 3 } },
      { id: "p2", faction: "lorgoshki", kind: "middle", at: { x: 3, y: 5 }, home: 0, extra: { hp: 4 } },
      { id: "e1", faction: "robots", kind: "workerBot", at: { x: 6, y: 1 }, home: 1, extra: { hp: 3 } },
    ], {}, true),
  },
  {
    id: "capture",
    title: { ru: "Захват: переговоры и оффер", en: "Takeover: negotiations and offer" },
    hint: { ru: "Над стартапом с Джуниором — готовый оффер, над соседним (робот) — «…» переговоров. Выбери Джуниора и захвати компанию.", en: "Over the startup with the Junior: a ready offer; over the other one (a robot): the “…” of negotiations. Select the Junior and take the company." },
    create: () => {
      const state = board("capture", "lorgoshki", OPEN, [...HOMES, { at: { x: 3, y: 4 }, owner: null }, { at: { x: 5, y: 4 }, owner: null }], [
        { id: "p1", faction: "lorgoshki", kind: "junior", at: { x: 3, y: 4 }, home: 0 },
        { id: "e1", faction: "robots", kind: "workerBot", at: { x: 5, y: 4 }, home: 1 },
      ], {}, true);
      state.bases[2].capture = { unitId: "p1", faction: "lorgoshki", readyTurn: state.turn };
      state.bases[3].capture = { unitId: "e1", faction: "robots", readyTurn: state.turn + 1 };
      return state;
    },
  },
  {
    id: "captureLevels",
    title: { ru: "Захват: три уровня сложности", en: "Takeover: three difficulty levels" },
    hint: { ru: "Три компании Роботов — 1-го, 2-го и 4-го уровня (зоны 30%, 22% и 12%). На каждой стоит Джуниор с готовым оффером: нажми значок над ним и попробуй попасть в зону, а лучше в золотую полоску. Промахнулся — заверши ход и попробуй снова.", en: "Three Robots companies of levels 1, 2 and 4 (zones of 30%, 22% and 12%). A Junior with a ready offer stands on each: tap the badge over it and hit the zone, or better the gold strip. Missed? End the turn and try again." },
    create: () => {
      const state = board("captureLevels", "lorgoshki", OPEN, [
        HOMES[0], HOMES[1],
        { at: { x: 2, y: 3 }, owner: "robots", rank: 1 }, { at: { x: 4, y: 3 }, owner: "robots", rank: 2 }, { at: { x: 6, y: 4 }, owner: "robots", rank: 4 },
      ], [
        { id: "p1", faction: "lorgoshki", kind: "junior", at: { x: 2, y: 3 }, home: 0 },
        { id: "p2", faction: "lorgoshki", kind: "junior", at: { x: 4, y: 3 }, home: 0 },
        { id: "p3", faction: "lorgoshki", kind: "junior", at: { x: 6, y: 4 }, home: 0 },
      ], {}, true);
      ["p1", "p2", "p3"].forEach((unitId, index) => {
        state.bases[2 + index].capture = { unitId, faction: "lorgoshki", readyTurn: state.turn };
      });
      return state;
    },
  },
  {
    id: "buildings",
    title: { ru: "Все здания", en: "Every building" },
    hint: { ru: "Все уровни компаний обеих сторон, стартап и кофейня: фундамент каждого здания должен занимать тайл целиком.", en: "Every company level of both sides, a startup and a coffee shop: each foundation must fill its tile." },
    create: () => {
      const state = board("buildings", "lorgoshki", OPEN, [
        { at: { x: 1, y: 6 }, owner: "lorgoshki", rank: 1 }, { at: { x: 6, y: 1 }, owner: "robots", rank: 1 },
        { at: { x: 3, y: 6 }, owner: "lorgoshki", rank: 2 }, { at: { x: 5, y: 6 }, owner: "lorgoshki", rank: 3 },
        { at: { x: 6, y: 3 }, owner: "robots", rank: 2 }, { at: { x: 6, y: 5 }, owner: "robots", rank: 3 },
        { at: { x: 7, y: 7 }, owner: "lorgoshki", rank: 4 }, { at: { x: 4, y: 1 }, owner: "robots", rank: 4 },
        { at: { x: 3, y: 3 }, owner: null },
      ], [{ id: "p1", faction: "lorgoshki", kind: "junior", at: { x: 1, y: 4 }, home: 0 }], {}, true);
      state.tiles[1 * SIZE + 3] = { ...state.tiles[1 * SIZE + 3], poi: "coffee" };
      return state;
    },
  },
  {
    id: "framework",
    title: { ru: "Фреймворк против группы (за Роботов)", en: "Framework vs a group (as Robots)" },
    hint: { ru: "Выбери Фреймворк — зона удара сразу красная. Нажми на клетку в центре группы Лоргошков: сразу летит снаряд и расходится волна.", en: "Select the Framework: its reach turns red right away. Tap the tile in the middle of the Lorgoshki group: one shot and a wave right away." },
    create: () => board("framework", "robots", OPEN, [{ at: { x: 6, y: 1 }, owner: "robots", rank: 2 }, { at: { x: 1, y: 6 }, owner: "lorgoshki", rank: 2 }], [
      { id: "p1", faction: "robots", kind: "framework", at: { x: 5, y: 2 }, home: 0 },
      { id: "e1", faction: "lorgoshki", kind: "junior", at: { x: 3, y: 3 }, home: 1 },
      { id: "e2", faction: "lorgoshki", kind: "middle", at: { x: 2, y: 3 }, home: 1 },
      { id: "e3", faction: "lorgoshki", kind: "junior", at: { x: 3, y: 4 }, home: 1 },
    ], { robots: [0, 0, 2] }, true),
  },
  {
    id: "cable",
    title: { ru: "Заражённый кабель: короткое замыкание (за Роботов)", en: "Infected cable: short circuit (as Robots)" },
    hint: { ru: "Двое Лоргошков застряли на созвоне с Чат-ботом прямо на своём кабеле. Выбери вирус и нажми «Заразить»: всех на кабеле сразу ударит током (−5 HP). Заверши ход — они всё ещё на созвоне, и в начале твоего хода их ударит снова.", en: "Two Lorgoshki are stuck on a call with the Chatbot right on their cable. Select the virus and press Infect: everyone on the cable gets a shock right away (−5 HP). End the turn: they are still on the call, and at the start of your turn it zaps them again." },
    create: () => {
      const state = board("cable", "robots", OPEN, [{ at: { x: 6, y: 1 }, owner: "robots", rank: 2 }, { at: { x: 1, y: 6 }, owner: "lorgoshki", rank: 2 }, { at: { x: 1, y: 1 }, owner: "lorgoshki", rank: 1 }], [
        { id: "p1", faction: "robots", kind: "virus", at: { x: 1, y: 3 }, home: 0 },
        { id: "p2", faction: "robots", kind: "chatbot", at: { x: 3, y: 4 }, home: 0, extra: { moved: true, attacked: true } },
        { id: "e1", faction: "lorgoshki", kind: "junior", at: { x: 1, y: 4 }, home: 1, extra: { stun: "stunned", moved: true, attacked: true } },
        { id: "e2", faction: "lorgoshki", kind: "middle", at: { x: 1, y: 2 }, home: 1, extra: { stun: "stunned", moved: true, attacked: true } },
      ], { robots: [0, 3, 2] }, true);
      return state;
    },
  },
  {
    id: "terrain",
    title: { ru: "Местность и освоение", en: "Terrain and development" },
    hint: { ru: "Лес и пни после вырубки, горы, карьер Роботов и тропа Лоргошков, вода и воркейшн на матрасе: всё должно стоять на своих тайлах.", en: "Forest and stumps after logging, mountains, the Robots' quarry and the Lorgoshki trail, water and a workation float: everything must sit on its tile." },
    create: () => {
      const state = board("terrain", "lorgoshki", ["........", ".ff.mm..", ".ff.mm..", "........", ".www....", ".www....", "........", "........"], HOMES,
        [{ id: "p1", faction: "lorgoshki", kind: "junior", at: { x: 3, y: 6 }, home: 0 }], {}, true);
      const develop = (x: number, y: number, faction: Faction) => {
        state.tiles[y * SIZE + x] = { ...state.tiles[y * SIZE + x], poiClaimed: true, harvestedBy: faction };
      };
      develop(2, 2, "lorgoshki"); // stumps
      develop(5, 1, "robots"); // quarry
      develop(5, 2, "lorgoshki"); // hiking trail
      develop(2, 5, "lorgoshki"); // workation floats
      develop(3, 4, "robots"); // robots' water development
      return state;
    },
  },
];

export function createScenario(id: ScenarioId): GameState {
  const scenario = SCENARIOS.find((entry) => entry.id === id);
  if (!scenario) throw new Error(`Unknown scenario: ${id}`);
  return scenario.create();
}

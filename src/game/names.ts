import type { Faction, UnitKind } from "./model";

export type LocalizedName = { en: string; ru: string };
export type Identity = { name: LocalizedName; gender: "male" | "female" };

const male = [
  ["Miron", "Мирон"], ["Adam", "Адам"], ["Theodore", "Теодор"], ["Seraphim", "Серафим"],
  ["Platon", "Платон"], ["Tikhon", "Тихон"], ["Prokhor", "Прохор"], ["Marcel", "Марсель"],
];
const female = [
  ["Mia", "Мия"], ["Miroslava", "Мирослава"], ["Agatha", "Агата"], ["Aurora", "Аврора"],
  ["Athena", "Афина"], ["Zlata", "Злата"], ["Adele", "Адель"], ["Yesenia", "Есения"],
];
// Parody names only: no direct names of characters from existing franchises.
const robots = [
  ["MALL-E", "МОЛЛ-И"], ["Teaminator", "Тиминатор"], ["SKILLNET", "СКИЛЛНЕТ"],
  ["HR-D2", "HR-D2"], ["CEO-3PO", "СЕО-3ПО"], ["RoboCoach", "Робокоуч"],
  ["Blender", "Блендер"], ["Big Data", "Биг Дата"], ["Optimizus", "Оптимизус"], ["KPI-800", "KPI-800"],
];
const cities: Record<Faction | "neutral", string[][]> = {
  lorgoshki: [["Kookle", "Кукл"], ["Pomazon", "Помазон"], ["Microloft", "Микролофт"], ["Yahuu", "Яхуу"], ["Facebuk", "Фейсбук"], ["Nettflix", "Нетфликс"], ["Appple", "Апппл"], ["Samsong", "Самсонг"]],
  robots: [["Layoffnet LLC", "Сокранет ООО"], ["ByteDoom", "Байтдум"], ["RoboCorp", "Робокорп"], ["CyberHire", "Киберхайр"], ["Botflix", "Ботфликс"], ["MegaChip", "Мегачип"], ["NullSoft", "Нульсофт"], ["AutoLayoff", "Автосокращение"]],
  neutral: [["Stealth Startup", "Стартап-невидимка"], ["Pitch Please", "Питч Пожалуйста"], ["Unicorn Pending", "Единорог в ожидании"], ["Open Space", "Опенспейс"], ["Cloud Nine", "Облако Девять"], ["No Meeting", "Без созвонов"]],
};

export function hash(value: string): number {
  let result = 2166136261;
  for (const char of value) result = Math.imul(result ^ char.charCodeAt(0), 16777619);
  return result >>> 0;
}

function choose(pool: string[][], key: string, used: LocalizedName[]): LocalizedName {
  const start = hash(key) % pool.length;
  for (let i = 0; i < pool.length; i++) {
    const [en, ru] = pool[(start + i) % pool.length];
    if (!used.some((name) => name.en === en)) return { en, ru };
  }
  const [en, ru] = pool[start];
  let suffix = 2;
  while (used.some((name) => name.en === `${en} ${suffix}`)) suffix++;
  return { en: `${en} ${suffix}`, ru: `${ru} ${suffix}` };
}

export function makeIdentity(seed: string, id: string, faction: Faction, kind: UnitKind, used: LocalizedName[]): Identity {
  const gender = hash(`${seed}:${id}:gender`) % 2 === 0 ? "male" : "female";
  const pool = faction === "robots" ? robots : gender === "male" ? male : female;
  return { name: choose(pool, `${seed}:${id}:${kind}`, used), gender };
}

export function makeCityName(seed: string, id: string, owner: Faction | null, used: LocalizedName[]): LocalizedName {
  return choose(cities[owner ?? "neutral"], `${seed}:${id}:${owner}`, used);
}

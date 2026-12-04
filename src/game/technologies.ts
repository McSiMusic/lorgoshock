import type { Faction } from "./model";

export type Language = "en" | "ru";
export type TechnologyLevel = { name: string; detail: string };
export type TechnologyBranch = { name: string; levels: [TechnologyLevel, TechnologyLevel, TechnologyLevel] };

/** Implemented levels per branch. The tree shows the rest as "coming later". */
export const IMPLEMENTED_TECHNOLOGY_LEVELS: Record<Faction, [number, number, number]> = {
  lorgoshki: [3, 0, 0],
  robots: [3, 0, 0],
};

/** Research cost of the next level: 5, 10, 15 tokens. */
export function researchCost(currentLevel: number): number {
  return (currentLevel + 1) * 5;
}

/** The single source of technology names and descriptions (tree, log, rules). */
export const TECHNOLOGIES: Record<Language, Record<Faction, [TechnologyBranch, TechnologyBranch, TechnologyBranch]>> = {
  ru: {
    lorgoshki: [
      { name: "Нетворкинг", levels: [
        { name: "Уверенное кивание на созвонах", detail: "Кивай так убедительно, будто понял, что такое синергия. Нейтральные компании достаются сразу на 2-м уровне." },
        { name: "Мастерство буллшит-бинго", detail: "Найди «проактивность» и «синергию» в одной вакансии. Открывает найм Мидла." },
        { name: "Продажа себя за x3 от рынка", detail: "В резюме ты не преувеличиваешь — ты масштабируешь впечатление. Открывает найм Сеньора." },
      ] },
      { name: "Доставка", levels: [
        { name: "Заражённая флешка", detail: "Скоро: курьер привезёт флешку, которая урежет доход вражеской компании. Пока курьер стоит в пробке." },
        { name: "Снижение вместимости", detail: "Скоро: доставка, после которой во вражеской компании станет на одно рабочее место меньше. «Мы оптимизировали опенспейс»." },
        { name: "Доставка хилок", detail: "Скоро: курьер привезёт аптечку прямо на передовую. Чаевые не включены." },
      ] },
      { name: "Служба безопасности", levels: [
        { name: "Подозрительная активность", detail: "Скоро: юнит предупреждает, если в радиусе 3 есть вирус. Безопасник уже проверяет ваши флешки." },
        { name: "Пеленгатор", detail: "Скоро: у каждого юнита видно точное расстояние до ближайшего вируса." },
        { name: "Проверка безопасности", detail: "Скоро: юнит может показать вирусы в радиусе 3 до конца хода. Пароль «123456» больше не пройдёт." },
      ] },
    ],
    robots: [
      { name: "Конструкция", levels: [
        { name: "Влагозащита IP68", detail: "Теперь латте можно проливать с уверенностью. +1 к защите роботов." },
        { name: "Жидкостное охлаждение", detail: "Можно работать сверхурочно и не перегреваться. Открывает найм рабочего робота v2." },
        { name: "Титановый экзоскелет", detail: "Корпус, который переживёт три реорганизации. Открывает найм рабочего робота v3." },
      ] },
      { name: "StarLinkedIn", levels: [
        { name: "Кабельный саботаж", detail: "Скоро: найм вируса, заражённый кабель урезает доход связанных компаний на 50%. Пока робот только выразительно смотрит на роутер." },
        { name: "Дальний доступ", detail: "Скоро: заражённый кабель урезает доход на 75%." },
        { name: "Отключение инфраструктуры", detail: "Скоро: юниты противника на заражённых кабелях получают урон в начале хода роботов." },
      ] },
      { name: "Соцсети", levels: [
        { name: "Чат-бот поддержки", detail: "Скоро: «Ваш звонок очень важен для нас». Открывает чат-бота, который оглушает врагов." },
        { name: "Фреймворк недели", detail: "Скоро: новый JS-фреймворк обесценивает знания всех в радиусе удара. Открывает Фреймворк." },
        { name: "Алгоритмический апокалипсис", detail: "Эффект ещё обсуждается на созвоне. Алгоритм пока занят рекомендациями вебинаров." },
      ] },
    ],
  },
  en: {
    lorgoshki: [
      { name: "Networking", levels: [
        { name: "Confident nodding on calls", detail: "Nod as if you understand synergy. Neutral companies start at level 2." },
        { name: "Buzzword bingo mastery", detail: "Spot 'proactive' and 'synergy' in one job ad. Unlocks hiring Mid-levels." },
        { name: "Sell yourself at 3× market rate", detail: "It's not exaggeration, it's scaling your personal brand. Unlocks hiring Seniors." },
      ] },
      { name: "Delivery", levels: [
        { name: "Infected USB stick", detail: "Coming soon: a courier delivers a USB stick that cuts a rival company's income. The courier is stuck in traffic." },
        { name: "Capacity cut", detail: "Coming soon: a delivery that leaves a rival company one seat short. \"We optimized the open space.\"" },
        { name: "First-aid delivery", detail: "Coming soon: a courier brings a med kit straight to the front line. Tip not included." },
      ] },
      { name: "Security team", levels: [
        { name: "Suspicious activity", detail: "Coming soon: a unit warns you when a virus is within 3 tiles. Security is already checking your USB sticks." },
        { name: "Direction finder", detail: "Coming soon: every unit shows the exact distance to the nearest virus." },
        { name: "Security audit", detail: "Coming soon: a unit can reveal viruses within 3 tiles until the end of the turn. \"123456\" won't pass anymore." },
      ] },
    ],
    robots: [
      { name: "Construction", levels: [
        { name: "IP68 waterproofing", detail: "Spill your latte with confidence. +1 defense for robots." },
        { name: "Liquid cooling", detail: "Overtime without overheating. Unlocks hiring Worker bot v2." },
        { name: "Titanium exoskeleton", detail: "A shell that survives three reorgs. Unlocks hiring Worker bot v3." },
      ] },
      { name: "StarLinkedIn", levels: [
        { name: "Cable sabotage", detail: "Coming soon: hire viruses; an infected cable cuts the income of linked companies by 50%. For now the robot just glares at the router." },
        { name: "Remote access", detail: "Coming soon: an infected cable cuts income by 75%." },
        { name: "Infrastructure blackout", detail: "Coming soon: rival units on infected cables take damage at the start of the robots' turn." },
      ] },
      { name: "Social networks", levels: [
        { name: "Support chatbot", detail: "Coming soon: \"Your call is very important to us.\" Unlocks a chatbot that stuns enemies." },
        { name: "Framework of the week", detail: "Coming soon: a new JS framework devalues everyone's skills in the blast area. Unlocks the Framework." },
        { name: "Algorithmic apocalypse", detail: "The effect is still being discussed on a call. The algorithm is busy recommending webinars." },
      ] },
    ],
  },
};

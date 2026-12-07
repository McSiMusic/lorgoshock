import type { Faction } from "./model";

export type Language = "en" | "ru";
export type TechnologyLevel = { name: string; detail: string };
export type TechnologyBranch = { name: string; levels: [TechnologyLevel, TechnologyLevel, TechnologyLevel] };

/** Implemented levels per branch. The tree shows the rest as "coming later". */
export const IMPLEMENTED_TECHNOLOGY_LEVELS: Record<Faction, [number, number, number]> = {
  lorgoshki: [3, 3, 3],
  robots: [3, 3, 2],
};

/** Robots' cable sabotage branch (virus, income cut). */
export const STARLINKEDIN_BRANCH = 1;
/** Lorgoshki's courier delivery branch (USB stick, capacity cut, medkit). */
export const DELIVERY_BRANCH = 1;
/** Robots' social networks branch (chatbot, framework). */
export const SOCIAL_BRANCH = 2;
/** Lorgoshki's security team branch (virus detection). */
export const SECURITY_BRANCH = 2;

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
        { name: "Заражённая флешка", detail: "Курьер привозит флешку (5 токенов). Брось её во вражескую компанию в радиусе 3: доход −50% на 3 её хода. «Нашёл на парковке, вставил — работает»." },
        { name: "Снижение вместимости", detail: "Курьер привозит приказ об «оптимизации» (5 токенов). Брось во вражескую компанию в радиусе 3: вместимость −1 на 3 её хода. «Мы оптимизировали опенспейс»." },
        { name: "Доставка хилок", detail: "Курьер привозит аптечку (4 токена): получатель сразу восстанавливает половину здоровья, не тратя действие. Чаевые не включены." },
      ] },
      { name: "Служба безопасности", levels: [
        { name: "Подозрительная активность", detail: "Над юнитом появляется «!», если в радиусе 3 клеток есть вирус. Безопасник уже проверяет ваши флешки." },
        { name: "Пеленгатор", detail: "Вместо «!» у юнита видно точное расстояние до ближайшего вируса (в клетках). Осталось сравнить показания и найти его." },
        { name: "Проверка безопасности", detail: "Вместо хода: юнит, который ещё не ходил, раскрывает вирусы в радиусе 3: они видны, пока не сдвинутся. Пароль «123456» больше не пройдёт." },
      ] },
    ],
    robots: [
      { name: "Конструкция", levels: [
        { name: "Влагозащита IP68", detail: "Теперь латте можно проливать с уверенностью. +0,5 к защите роботов." },
        { name: "Жидкостное охлаждение", detail: "Можно работать сверхурочно и не перегреваться. Открывает найм рабочего робота v2." },
        { name: "Титановый экзоскелет", detail: "Корпус, который переживёт три реорганизации. Открывает найм рабочего робота v3." },
      ] },
      { name: "StarLinkedIn", levels: [
        { name: "Кабельный саботаж", detail: "Открывает найм вируса. Заражённый кабель урезает доход обеих связанных компаний на 50%. Have you tried turning it off and on again?" },
        { name: "Дальний доступ", detail: "Заражённый кабель урезает доход связанных компаний на 75%. VPN больше не спасает." },
        { name: "Отключение инфраструктуры", detail: "Юниты противника на клетках кабеля получают 5 урона в момент заражения и потом в начале каждого хода роботов, пока кабель заражён. Короткое замыкание — тоже обратная связь." },
      ] },
      { name: "Соцсети", levels: [
        { name: "Чат-бот поддержки", detail: "Открывает найм Чат-бота: вместо удара оглушает врага в радиусе 2, и тот пропускает ход. «Ваш звонок очень важен для нас. Оставайтесь на линии»." },
        { name: "Фреймворк недели", detail: "Открывает найм Фреймворка: бьёт по зоне 3×3 на дистанции до 3 (в центре сильнее), каждый задетый враг теряет 1 опыт. Вчерашний синьор сегодня снова джун." },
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
        { name: "Infected USB stick", detail: "A courier brings a USB stick (5 tokens). Throw it into a rival company within 3 tiles: income −50% for 3 of its turns. \"Found it in the parking lot, plugged it in — works.\"" },
        { name: "Capacity cut", detail: "A courier brings an \"optimization\" memo (5 tokens). Throw it into a rival company within 3 tiles: capacity −1 for 3 of its turns. \"We optimized the open space.\"" },
        { name: "First-aid delivery", detail: "A courier brings a med kit (4 tokens): the recipient instantly restores half its health without spending its action. Tip not included." },
      ] },
      { name: "Security team", levels: [
        { name: "Suspicious activity", detail: "A \"!\" appears above a unit when a virus is within 3 tiles. Security is already checking your USB sticks." },
        { name: "Direction finder", detail: "Instead of \"!\", each unit shows the exact distance to the nearest virus (in tiles). Now compare the readings and find it." },
        { name: "Security audit", detail: "Instead of moving: a unit that has not moved yet reveals viruses within 3 tiles: they stay visible until they move. \"123456\" won't pass anymore." },
      ] },
    ],
    robots: [
      { name: "Construction", levels: [
        { name: "IP68 waterproofing", detail: "Spill your latte with confidence. +0.5 defense for robots." },
        { name: "Liquid cooling", detail: "Overtime without overheating. Unlocks hiring Worker bot v2." },
        { name: "Titanium exoskeleton", detail: "A shell that survives three reorgs. Unlocks hiring Worker bot v3." },
      ] },
      { name: "StarLinkedIn", levels: [
        { name: "Cable sabotage", detail: "Unlocks hiring viruses. An infected cable cuts the income of both linked companies by 50%. Have you tried turning it off and on again?" },
        { name: "Remote access", detail: "An infected cable cuts the income of linked companies by 75%. The VPN won't save them." },
        { name: "Infrastructure blackout", detail: "Rival units on the cable's tiles take 5 damage the moment it is infected, then at the start of every robots' turn while it stays infected. A short circuit is feedback too." },
      ] },
      { name: "Social networks", levels: [
        { name: "Support chatbot", detail: "Unlocks the Support chatbot: instead of hitting, it stuns an enemy within 2 tiles, who skips a turn. \"Your call is very important to us. Please stay on the line.\"" },
        { name: "Framework of the week", detail: "Unlocks the Framework: strikes a 3×3 area up to 3 tiles away (harder in the center), every enemy hit loses 1 XP. Yesterday's senior is a junior again." },
        { name: "Algorithmic apocalypse", detail: "The effect is still being discussed on a call. The algorithm is busy recommending webinars." },
      ] },
    ],
  },
};

import { GRADE_LINE } from "../game/model";
import { unitPortraitPath } from "../game/unitArt";

type Language = "en" | "ru";

const SPEC_URL = "https://github.com/McSiMusic/lorgoshock/blob/main/docs/design/update-2-spec.md";

const CONTENT = {
  en: {
    eyebrow: "THE FIELD GUIDE · 01",
    title: "Win the talent war.",
    intro: "Build a thriving company, explore the map, and outplay the rival corporation. Every turn is a chance to grow, recruit, or make a bold move.",
    mapSizes: "MAP SIZES · 8×8 · 16×16 · 24×24",
    roadmap: "The rival AI now picks a strategy for the game and changes course when things go sideways. Coming next: a balance pass. Not in the game yet — the roadmap is still in a sync meeting.",
    roadmapLink: "Spec (in Russian)",
    goal: "Your objective",
    goalText: "Take over every rival company. If the opponent loses its last company, the game is yours. Neutral startups are useful stepping stones, but not required for victory.",
    turn: "A turn at a glance",
    steps: ["Explore the fog with your units.", "Gather nearby resources to grow companies.", "Train a team and research technology.", "End your turn. The rival corporation moves next."],
    capture: "From first hello to takeover",
    captureSteps: [
      ["01", "Arrive", "Move a unit onto a neutral startup or rival company."],
      ["02", "Negotiate", "Stay on the tile until your next turn. Leaving cancels the takeover."],
      ["03", "Make it official", "Select the unit and press Accept Offer (Lorgoshki) or Layoff (Robots). It must not move or attack that turn."],
      ["04", "Sell yourself", "Press Start and tap anywhere to stop the pointer in the green zone: 30% of the scale at level 1, down to 12% at level 4. The thin gold strip at one edge of the zone pays +2 tokens on top of the takeover. A miss means \"We'll call you back\": the action is spent, the unit stays, and next turn the zone is 6% wider (up to 60%). The AI rolls the chance a typical player has: a 30% zone is about 66%."],
    ],
    companies: "Grow your company",
    companyText: "Gather resources inside your company’s territory. Each company starts at level 1; progress costs 2, 3, then 4 to reach levels 2–4. Capacity is level + 1. A captured startup claims free tiles within 3×3; expand once to claim free tiles within 5×5 for 10 tokens. Tiles already claimed by any company stay with it. Capturing a rival company transfers its territory. Select a company to see its border; rival borders are red.",
    ranks: ["2 tokens / turn", "3 tokens / turn", "4 tokens / turn", "5 tokens / turn"],
    rankLabel: "LEVEL",
    rankCapacity: "units",
    resources: "Turn the map into momentum",
    resourceText: "Each resource can be gathered once. Spend tokens to add progress to a nearby company.",
    resourceRows: [
      ["Forest", "forest-complete.png", "2 tokens", "+1 progress"],
      ["Geese", "poi-geese.png", "2 tokens", "+1 progress"],
      ["Mountain", "mountain-complete.png", "5 tokens", "+2 progress"],
      ["Water", "water-a.png", "7 tokens", "+3 progress"],
    ],
    robotWater: "Robots dry only the water tile they actually harvest; unharvested water stays water.",
    units: "Build your team",
    unitText: "Companies train units up to their capacity (company level + 1). Higher grades are unlocked by research: Networking 2 and 3 open Mid-level and Senior hiring, Construction 2 and 3 — Worker bot v2 and v3. New hires can act from your next turn. Units earn 1 XP for defeating an enemy (counterattacks count), taking over a company or a coffee break. With 2 XP a unit can be promoted to the second grade, with 3 more — to the third. A promotion restores full health of the new grade and does not spend the unit's action.",
    unitNames: ["Junior", "Mid-level", "Senior", "Worker bot v1", "Worker bot v2", "Worker bot v3"],
    battle: "Plan each move",
    battleText: "Units can move and attack once per turn. Attacking first ends that unit’s movement; moving first still allows one attack. Healing, collecting coins, choosing a coffee bonus, and taking over a company use the unit’s action. A wounded unit that neither moves nor acts all turn rests and heals as if it pressed Heal. End Turn lights up when everyone is done; if someone can still act, it asks first. Combat works like in The Battle of Polytopia: the attacker's attack and the target's defense (both scaled by remaining health) split the blow — damage = attack share × attack × 4.5, at least 1. A surviving defender in range strikes back with its defense, not its attack: sturdy units answer hard. A Junior needs two hits on a v1 robot, three on a v2, four on a v3; a Senior takes out a Junior in one. The rover hits weakly but punishes anyone who attacks it (4 damage dealt, 7 back to a Junior). Forests, mountains and your own company multiply defense by 1.5 (the shield icon): less damage taken, a harder answer. Before you attack, a tag over each target in range shows −damage and ↩counterattack; a red ↩ with a skull means the answer would finish your unit. HP is the number under each unit.",
    fogText: "Units reveal nearby tiles; mountains extend a unit’s sight. Explored areas remain known, but only nearby areas stay visible. The rival AI plays by the same fog: it only knows what it has explored.",
    tech: "Research and adapt",
    techText: "Research costs 5, 10, then 15 tokens per branch level. Lorgoshki Networking: neutral companies are taken over at level 2, then Mid-level and Senior hiring. Robot Construction: +0.5 defense (IP68), then Worker bot v2 and v3. Robot StarLinkedIn: virus hiring with a 50% income cut, then 75%, then 5 damage to enemies on a cable when it is infected and every turn after. Lorgoshki Security: a “!” when a virus is within 3 tiles, then the distance to the nearest one, then a security check. Lorgoshki Delivery: couriers can bring a USB stick, then a capacity cut, then a med kit. Robot Social networks: Support chatbot hiring, then the Framework; level 3 is still being discussed on a call.",
    sabotage: "Cables and viruses",
    cables: "Cables",
    cablesText: "Each side's cities are linked by the shortest land cables around mountains (N−1 for N cities). Your cables are always visible; enemy ones on explored tiles. An infected cable cuts the income of the cities at its ends by 50% (75% with StarLinkedIn 2); several infected cables don't stack.",
    virus: "Robot virus",
    virusText: "Invisible to the enemy outside its own city; can't attack or enter other companies. Ends its move on an enemy cable, waits a turn, then Infect — and again if the cable gets rebooted while it stays. Your own hidden virus is drawn translucent. Anyone who walks into it stops one tile short and exposes it; an exposed virus hides again only after it moves. It can also take coffee (no XP) and blet-coins.",
    delivery: "Couriers and rovers",
    order: "Order a courier",
    orderText: "Couriers aren't hired — Lorgoshki order them for a unit, for tokens, without spending its action. The parcel arrives at the start of your next turn: iced coffee (3), USB stick (5, Delivery 1), capacity cut (5, Delivery 2) or med kit (4, Delivery 3 — heals half of max HP on arrival). One order per unit; it holds one item to throw. Tip not included.",
    throwItem: "Throw it",
    throwText: "Throwing works like an attack: up to 3 tiles, after moving, spends the action. Iced coffee deals 4 damage to a visible enemy, no counterattack. A USB stick cuts a rival company's income by 50% (doesn't stack with a cable), a capacity cut takes 1 off its capacity — both for 3 of its turns. The owner can stand on the company and press Reboot to clear them early; a takeover clears them too.",
    social: "Chatbots and frameworks",
    chatbot: "Support chatbot",
    chatbotText: "Robots, Social networks 1 (6 tokens, 9 HP, moves 2). Instead of hitting, it stuns an enemy within 2 tiles: no damage, no counterattack, and the target skips its next turn. The turn after that it can't be stunned again. A takeover in progress waits a turn. \"Your call is very important to us.\"",
    framework: "Framework of the week",
    frameworkText: "Robots, Social networks 2 (8 tokens, 9 HP, attack 2.5). Strikes a 3×3 area around any tile 1–3 away — fog included, someone may be hiding there. Full damage in the centre, half (at least 1) around it, and every enemy hit loses 1 XP (grades stay). Own units are safe, no counterattack. Select it and the reach lights up red: tap a tile and the strike goes there — one shot lands and a wave rolls over the zone.",
    rover: "Robot rover",
    roverText: "A slow armored robot (5 tokens, 14 HP, attack 1, defense 3), hired right away. Weak attack, hard counterattack. Any Lorgoshki delivery whose recipient is within 2 tiles of a rover is ruined, and the tokens burn — even if the rover is out of sight. Known rover zones turn red while you order, and a selected enemy rover shows its zone right away (your own shows it faintly once it has moved). The Robots hear about every order, though not what was ordered.",
    security: "Fixing it",
    securityText: "Stand on your infected cable and press Reboot — have you tried turning it off and on again? Works after moving, spends the action. Lorgoshki Security warns about viruses nearby, then shows the distance, and its check exposes viruses within 3 tiles — a scan wave rolls out, and their tiles come out of the fog.",
    extras: "Small stops, big advantages",
    coffee: "Coffee shops",
    coffeeText: "Wait until the next turn, then choose a bonus: +8 tokens, reveal a radius of 4 around the shop, permanent double movement for that unit, or +1 XP (not on the top grade).",
    treasury: "Blet-coins",
    treasuryText: "Hold the tile until next turn, then collect +7 tokens. The unit spends its action.",
    bridge: "Bridges",
    bridgeText: "Spend 5 tokens to bridge one water tile between land. A bridge occupies one tile and is traversable along its direction.",
    close: "Ready to play?",
    back: "BACK TO THE GAME",
  },
  ru: {
    eyebrow: "ПУТЕВОДИТЕЛЬ · 01",
    title: "Выиграй битву за таланты.",
    intro: "Развивай успешные компании, исследуй карту и переиграй корпорацию-соперника. Каждый ход — шанс вырасти, нанять команду или рискнуть.",
    mapSizes: "РАЗМЕРЫ КАРТЫ · 8×8 · 16×16 · 24×24",
    roadmap: "ИИ соперника теперь выбирает стратегию партии и меняет курс, когда что-то идёт не так. Дальше в планах: настройка баланса. В игре этого пока нет — роадмап ещё на созвоне.",
    roadmapLink: "Спецификация",
    goal: "Твоя цель",
    goalText: "Захвати все компании соперника. Если у врага не осталось компаний — ты победил. Свободные стартапы помогают расти, но для победы захватывать их необязательно.",
    turn: "Как проходит ход",
    steps: ["Исследуй туман войны своими юнитами.", "Собирай ресурсы рядом с компаниями.", "Нанимай команду и изучай технологии.", "Заверши ход — затем действует корпорация-соперник."],
    capture: "От первого знакомства до захвата",
    captureSteps: [
      ["01", "Прибудь", "Перемести юнита в свободный стартап или компанию соперника."],
      ["02", "Веди переговоры", "Останься на клетке до следующего хода. Если уйти — захват отменится."],
      ["03", "Заключи сделку", "Выбери юнита и нажми «Принять оффер» (Лоргошки) или «Сокращение» (Роботы). В этот ход нельзя двигаться или атаковать."],
      ["04", "Продай себя", "Нажми «Начать» и тапни в любое место, чтобы остановить указатель в зелёной зоне: 30% шкалы на 1-м уровне компании, до 12% на 4-м. Тонкая золотая полоска у края зоны даёт ещё +2 токена к захвату. Промах — «Мы вам перезвоним»: действие потрачено, юнит остаётся, в следующий ход зона шире на 6% (до 60%). ИИ бросает шанс обычного игрока: в зону 30% — около 66%."],
    ],
    companies: "Развивай компанию",
    companyText: "Собирай ресурсы на территории компании. Для уровней 2–4 нужно 2, 3 и 4 очка прогресса; вместимость равна уровню + 1. Захваченный стартап занимает свободные клетки в области 3×3; за 10 токенов можно один раз занять свободные клетки в области 5×5. Уже занятые клетки остаются у прежней компании, даже вражеской. При захвате вражеской компании её территория переходит новому владельцу. При выборе компании видна её граница; вражеская граница красная.",
    ranks: ["2 токена / ход", "3 токена / ход", "4 токена / ход", "5 токенов / ход"],
    rankLabel: "УРОВЕНЬ",
    rankCapacity: "юнита",
    resources: "Преврати карту в преимущество",
    resourceText: "Каждый ресурс можно собрать один раз. Потрать токены, чтобы повысить прогресс ближайшей компании.",
    resourceRows: [
      ["Лес", "forest-complete.png", "2 токена", "+1 прогресс"],
      ["Гуси", "poi-geese.png", "2 токена", "+1 прогресс"],
      ["Горы", "mountain-complete.png", "5 токенов", "+2 прогресса"],
      ["Вода", "water-a.png", "7 токенов", "+3 прогресса"],
    ],
    robotWater: "Роботы осушают только тот водный тайл, который они действительно собрали. Остальная вода остаётся водой.",
    units: "Собери команду",
    unitText: "Компания нанимает юнитов в пределах вместимости (уровень компании + 1). Старшие грейды открывают исследования: Нетворкинг 2 и 3 — найм Мидла и Сеньора, Конструкция 2 и 3 — рабочих роботов v2 и v3. Новички смогут действовать со следующего хода. Юнит получает 1 опыт за победу над врагом (ответный удар тоже считается), захват компании или кофе-брейк. С 2 опытом юнита можно повысить до второго грейда, ещё с 3 — до третьего. Повышение восстанавливает всё здоровье нового грейда и не тратит действие.",
    unitNames: ["Джуниор", "Мидл", "Сеньор", "Робот v1", "Робот v2", "Робот v3"],
    battle: "Планируй каждый ход",
    battleText: "Юнит может переместиться и атаковать по одному разу за ход. Атака до движения лишает его перемещения; после движения он всё ещё может атаковать. Лечение, сбор монет, кофе-бонус и захват компании расходуют действие. Раненый юнит, который весь ход не двигался и не действовал, отдыхает и лечится, как от кнопки «Лечение». Кнопка «Завершить ход» светится, когда все отработали; если кто-то ещё может действовать, она сначала переспросит. Бой — как в The Battle of Polytopia: атака нападающего и защита цели (обе пропорциональны оставшемуся здоровью) делят удар между собой — урон = доля атаки × атака × 4,5, не меньше 1. Выживший защитник в радиусе отвечает своей защитой, а не атакой: крепкие юниты отвечают больно. Джуниор валит робота v1 за два удара, v2 — за три, v3 — за четыре; Сеньор убивает Джуниора с одного. Ровер бьёт слабо, но наказывает напавшего (Джуниор наносит 4 и получает 7 в ответ). Лес, горы и своя компания умножают защиту на 1,5 (значок щита): меньше урона и сильнее ответ. Перед атакой над каждой целью в радиусе видно «−урон» и «↩ответ»; красный ↩ с черепом — ответ добьёт твоего юнита. HP — число под юнитом.",
    fogText: "Юниты открывают местность рядом с собой; с горы обзор увеличивается. Исследованные области остаются известными, но видны только клетки рядом с твоими силами. ИИ соперника играет в том же тумане: он знает только то, что сам разведал.",
    tech: "Исследуй и адаптируйся",
    techText: "Исследования стоят 5, 10 и 15 токенов за уровни ветки. Нетворкинг Лоргошков: нейтральные компании достаются на 2-м уровне, затем найм Мидла и Сеньора. Конструкция Роботов: +0,5 к защите (IP68), затем роботы v2 и v3. StarLinkedIn Роботов: найм вируса и урезание дохода на 50%, затем 75%, затем 5 урона врагам на кабеле в момент заражения и каждый ход после. Служба безопасности Лоргошков: «!» при вирусе в радиусе 3, затем расстояние до ближайшего, затем проверка безопасности. Доставка Лоргошков: курьер может привезти флешку, затем «оптимизацию» вместимости, затем аптечку. Соцсети Роботов: найм Чат-бота, затем Фреймворка; уровень 3 ещё обсуждают на созвоне.",
    sabotage: "Кабели и вирусы",
    cables: "Кабели",
    cablesText: "Города одной стороны связаны кратчайшими сухопутными кабелями в обход гор (N−1 на N городов). Свои кабели видны всегда, вражеские — на исследованных клетках. Заражённый кабель урезает доход городов на его концах на 50% (75% со StarLinkedIn 2); несколько заражений не складываются.",
    virus: "Вирус Роботов",
    virusText: "Невидим для противника вне своего города, не атакует и не заходит в чужие компании. Заканчивает ход на вражеском кабеле, ждёт ход и нажимает «Заразить» — и снова, если кабель перезагрузили, а вирус остался на месте. Своего скрытого вируса ты видишь полупрозрачным. Кто наступит на вирус, останавливается за клетку до него и обнаруживает его; обнаруженный вирус прячется снова, только сдвинувшись с места. Ещё берёт кофе (кроме опыта) и blet-коины.",
    delivery: "Курьеры и роверы",
    order: "Заказ курьера",
    orderText: "Курьеров не нанимают: Лоргошки заказывают их для юнита за токены, действие при этом не тратится. Посылка приходит в начале следующего хода: айс-кофе (3), флешка (5, Доставка 1), «оптимизация» вместимости (5, Доставка 2) или аптечка (4, Доставка 3 — сразу лечит половину макс. HP). Один заказ на юнита; в руках — один предмет для броска. Чаевые не включены.",
    throwItem: "Бросок",
    throwText: "Бросок — как атака: до 3 клеток, можно после движения, тратит действие. Айс-кофе наносит 4 урона видимому врагу без ответного удара. Флешка урезает доход вражеской компании на 50% (с кабелем не складывается), «оптимизация» снижает её вместимость на 1 — оба на 3 её хода. Владелец может встать на компанию и нажать «Перезагрузить», чтобы снять их раньше; захват тоже снимает эффекты.",
    social: "Чат-боты и фреймворки",
    chatbot: "Чат-бот поддержки",
    chatbotText: "Роботы, Соцсети 1 (6 токенов, 9 HP, движение 2). Вместо удара оглушает врага в радиусе 2: без урона и ответного удара, цель пропускает следующий ход. Ход после этого её нельзя оглушить снова. Начатый захват ждёт ход. «Ваш звонок очень важен для нас».",
    framework: "Фреймворк недели",
    frameworkText: "Роботы, Соцсети 2 (8 токенов, 9 HP, атака 2,5). Бьёт по зоне 3×3 вокруг любой клетки на дистанции 1–3 — даже в тумане, вдруг там кто-то есть. В центре полный урон, вокруг половина (не меньше 1), и каждый задетый враг теряет 1 опыт (грейд остаётся). Своих не задевает, ответного удара нет. Выбери его — зона удара подсветится красным: нажми на клетку, и удар полетит туда: один снаряд, и по зоне расходится волна.",
    rover: "Ровер Роботов",
    roverText: "Медленный бронированный робот (5 токенов, 14 HP, атака 1, защита 3), нанимается сразу. Бьёт слабо, отвечает больно. Доставка Лоргошков, чей получатель в радиусе 2 от ровера, срывается, а токены сгорают — даже если ровера не видно. Известные зоны роверов краснеют, пока открыт заказ, а выбранный чужой ровер сразу показывает свою зону (свой — бледно, когда уже сходил). Роботы узнают о каждом заказе, но не о том, что заказано.",
    security: "Как чинить",
    securityText: "Встань на свой заражённый кабель и нажми «Перезагрузить» — пробовали выключить и включить? Можно после движения, тратит действие. Служба безопасности Лоргошков предупреждает о вирусе рядом, затем показывает расстояние, а её проверка обнаруживает вирусы в радиусе 3: расходится волна, и их клетки выходят из тумана.",
    extras: "Остановки с бонусом",
    coffee: "Кофейни",
    coffeeText: "Дождись следующего хода и выбери бонус: +8 токенов, обзор радиусом 4 вокруг кофейни, постоянное удвоение скорости юнита или +1 опыт (кроме последнего грейда).",
    treasury: "Blet-коины",
    treasuryText: "Останься на клетке до следующего хода и забери +7 токенов. Юнит потратит действие.",
    bridge: "Мосты",
    bridgeText: "За 5 токенов построй мост на одной водной клетке между участками суши. Мост занимает один тайл и проходим вдоль своей оси.",
    close: "Готов к игре?",
    back: "ВЕРНУТЬСЯ В ИГРУ",
  },
} as const;

export default function RulesContent({ language, assetPrefix = "./", onClose }: { language: Language; assetPrefix?: string; onClose?: () => void }) {
  const content = CONTENT[language];
  return (
    <article className="rules-content">
      <header className="rules-hero">
        <div>
          <div className="rules-eyebrow">{content.eyebrow}</div>
          <h1>{content.title}</h1>
          <p>{content.intro}</p>
          <div className="rules-map-sizes">{content.mapSizes}</div>
          <p className="rules-roadmap">{content.roadmap} <a href={SPEC_URL} target="_blank" rel="noopener noreferrer">{content.roadmapLink} ↗</a></p>
        </div>
        <div className="rules-hero-art" aria-hidden="true">
          <img src={`${assetPrefix}game-art/units/mobile-lorgo-junior-woman.png`} alt="" />
          <span>VS</span>
          <img src={`${assetPrefix}game-art/units/mobile-robot-worker-v1.png`} alt="" />
        </div>
      </header>

      <section className="rules-objective">
        <span className="rules-section-index">MISSION</span>
        <div><h2>{content.goal}</h2><p>{content.goalText}</p></div>
        <span className="rules-target" aria-hidden="true">◎</span>
      </section>

      <section className="rules-section">
        <div className="rules-section-heading"><span>01</span><div><h2>{content.turn}</h2></div></div>
        <ol className="rules-turn-steps">{content.steps.map((step, index) => <li key={step}><span>0{index + 1}</span>{step}</li>)}</ol>
      </section>

      <section className="rules-section">
        <div className="rules-section-heading"><span>02</span><div><h2>{content.capture}</h2></div></div>
        <div className="rules-capture-steps">{content.captureSteps.map(([number, title, detail]) =>
          <div className="rules-capture-step" key={number}><span>{number}</span><h3>{title}</h3><p>{detail}</p></div>)}</div>
      </section>

      <section className="rules-section">
        <div className="rules-section-heading"><span>03</span><div><h2>{content.companies}</h2><p>{content.companyText}</p></div></div>
        <div className="rules-ranks">{content.ranks.map((income, index) =>
          <div className="rules-rank" key={income}><span>{content.rankLabel} 0{index + 1}</span><strong>✦ × {index + 2}</strong><small>{income}</small><small>{index + 2} {content.rankCapacity}</small></div>)}</div>
      </section>

      <section className="rules-section">
        <div className="rules-section-heading"><span>04</span><div><h2>{content.resources}</h2><p>{content.resourceText}</p></div></div>
        <div className="rules-resources">{content.resourceRows.map(([name, image, cost, progress]) =>
          <div className="rules-resource" key={name}><img src={`${assetPrefix}game-art/world/${image}`} alt="" /><strong>{name}</strong><span>{cost}</span><small>{progress}</small></div>)}</div>
        <p className="rules-note"><span>ROBOT WORKS</span>{content.robotWater}</p>
      </section>

      <section className="rules-section rules-split">
        <div className="rules-feature-card">
          <div className="rules-section-heading"><span>05</span><div><h2>{content.units}</h2><p>{content.unitText}</p></div></div>
          <div className="rules-unit-strip">{[
            ...GRADE_LINE.lorgoshki, ...GRADE_LINE.robots,
          ].map((kind, index) => <div key={kind}><img src={`${assetPrefix}${unitPortraitPath({ kind, gender: "female" })}`} alt="" /><span>{content.unitNames[index]}</span></div>)}</div>
        </div>
        <div className="rules-feature-card rules-battle-card">
          <div className="rules-section-heading"><span>06</span><div><h2>{content.battle}</h2><p>{content.battleText}</p></div></div>
          <p className="rules-note">{content.fogText}</p>
        </div>
      </section>

      <section className="rules-section rules-split">
        <div className="rules-feature-card">
          <div className="rules-section-heading"><span>07</span><div><h2>{content.tech}</h2><p>{content.techText}</p></div></div>
          <div className="rules-tech-costs"><span>RESEARCH</span><strong>5</strong><i>→</i><strong>10</strong><i>→</i><strong>15</strong><small>TOKENS</small></div>
        </div>
        <div className="rules-feature-card">
          <div className="rules-section-heading"><span>08</span><div><h2>{content.extras}</h2></div></div>
          <div className="rules-extra"><strong>{content.coffee}</strong><p>{content.coffeeText}</p></div>
          <div className="rules-extra"><strong>{content.treasury}</strong><p>{content.treasuryText}</p></div>
          <div className="rules-extra"><strong>{content.bridge}</strong><p>{content.bridgeText}</p></div>
        </div>
      </section>

      <section className="rules-section">
        <div className="rules-section-heading"><span>09</span><div><h2>{content.sabotage}</h2></div></div>
        <div className="rules-extra"><strong>{content.cables}</strong><p>{content.cablesText}</p></div>
        <div className="rules-extra"><strong>{content.virus}</strong><p>{content.virusText}</p></div>
        <div className="rules-extra"><strong>{content.security}</strong><p>{content.securityText}</p></div>
      </section>

      <section className="rules-section">
        <div className="rules-section-heading"><span>10</span><div><h2>{content.delivery}</h2></div></div>
        <div className="rules-extra"><strong>{content.order}</strong><p>{content.orderText}</p></div>
        <div className="rules-extra"><strong>{content.throwItem}</strong><p>{content.throwText}</p></div>
        <div className="rules-extra"><strong>{content.rover}</strong><p>{content.roverText}</p></div>
      </section>

      <section className="rules-section">
        <div className="rules-section-heading"><span>11</span><div><h2>{content.social}</h2></div></div>
        <div className="rules-extra"><strong>{content.chatbot}</strong><p>{content.chatbotText}</p></div>
        <div className="rules-extra"><strong>{content.framework}</strong><p>{content.frameworkText}</p></div>
      </section>
      <footer className="rules-cta">
        <span>{content.close}</span>
        {onClose
          ? <button type="button" onClick={onClose}>{content.back} <span aria-hidden="true">↗</span></button>
          : <a href={assetPrefix}>{content.back} <span aria-hidden="true">↗</span></a>}
      </footer>
    </article>
  );
}

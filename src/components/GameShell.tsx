"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Provider, useDispatch, useSelector } from "react-redux";
import { DEFAULT_MAP_SIZE, DELIVERY_ITEMS, DELIVERY_ORDER, GRADE_LINE, MAP_SIZES, UNIT_BY_TIER, UNIT_DEFINITIONS, UNIT_NAMES_EN, type BotAction, type CombatEvent, type CourierEvent, type DeliveryItem, type Faction, type GameCommand, type GameEvent, type GameState, type IncomeEvent, type MovementEvent, type PulseEvent, type ResourceEvent, type UnitKind } from "../game/model";
import { COMBAT_DURATION, RESOURCE_DURATION, TRANSFORMATION_DURATION } from "../game/animation";
import { LEGACY_SAVE_KEYS, SAVE_KEY, savedGameSchema } from "../game/save";
import { SCENARIOS, createScenario, type ScenarioId } from "../game/scenarios";
import { TECHNOLOGIES } from "../game/technologies";
import { captureBonusZone, captureExtremes, captureZone, canStrikeAt, strikeArea, strikePreview, strikeTargets, attackRange, bridgeAxis, cableCut, cablesAt, canAttack, canThrowAt, orderBlocker, roversNear, sabotagedCityAt, throwTargets, isDeliveryUnlocked, canHarvest, canInfect, canMoveTo, canPromote, canReboot, canSecurityCheck, cityCapacity, cityIncome, cityOccupancy, effectiveAttack, hasUnitAction, healingAmount, hireCost, incomeCut, isExplored, isUnitUnlocked, isUnitVisibleTo, nearestVirusDistance, nextGrade, securityLevel, virusWarning, xpToPromote, progressToNextRank, resourceCity as findResourceCity, resourceCost, resourceProgress } from "../game/rules";
import { unitPortraitPath } from "../game/unitArt";
import { makeStore, resetState, setError, syncState, type AppDispatch, type RootState } from "../state/store";
import MapView from "./MapView";
import TechnologyTree from "./TechnologyTree";
import RulesContent from "./RulesContent";
import LandingDiorama from "./LandingDiorama";
import CaptureMinigame, { type CaptureAttempt } from "./CaptureMinigame";
import TutorialCoach from "./TutorialCoach";
import { currentTutorialStep } from "../game/tutorial";
import { soundCues, type SoundCue } from "../audio/cues";
import { playCues, setSoundEnabled, SOUND_STORAGE_KEY } from "../audio/sfx";

/** Courier item texts (nested maps do not fit TEXT's flat string record). */
const COURIER_TEXT = {
  en: {
    itemNames: { icedCoffee: "Iced latte", usb: "USB stick", capacityCut: "Optimization memo", medkit: "Med kit" },
    itemEffects: { icedCoffee: "throw: −2 HP, range 3", usb: "company income −50% · 3 turns", capacityCut: "capacity −1 · 3 turns", medkit: "+half HP on arrival" },
    throwLabels: { icedCoffee: "THROW COFFEE", usb: "SLIP THE USB STICK", capacityCut: "SLIP THE MEMO" },
  },
  ru: {
    itemNames: { icedCoffee: "Айс-латте", usb: "Флешка", capacityCut: "Приказ об оптимизации", medkit: "Аптечка" },
    itemEffects: { icedCoffee: "бросок: −2 HP, дальность 3", usb: "доход компании −50% · 3 хода", capacityCut: "вместимость −1 · 3 хода", medkit: "+половина HP при доставке" },
    throwLabels: { icedCoffee: "МЕТНУТЬ КОФЕ", usb: "ПОДКИНУТЬ ФЛЕШКУ", capacityCut: "ПОДКИНУТЬ ПРИКАЗ" },
  },
} as const;

/** Item icons for the courier panel (the same PNGs as on the map). */
const COURIER_ITEM_ART: Record<DeliveryItem, string> = {
  icedCoffee: "iced-latte.png", usb: "icon-usb.png", capacityCut: "icon-capacity-cut.png", medkit: "icon-medkit.png",
};

type Language = "en" | "ru";
type Panel = "tech" | "log" | "rules" | null;
type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
};

const TEXT: Record<Language, Record<string, string>> = {
  en: {
    chooseFaction: "Choose your team", lorgoshki: "Lorgoshki", robots: "Robots", mapSize: "MAP SIZE",
    quick: "Quick", career: "Career", large: "Large", start: "START GAME",
    installApp: "INSTALL APP", installHelp: "On iPhone/iPad, use Share → Add to Home Screen. Otherwise, open the browser menu and choose Install app or Add to Home screen.",
    resume: "RESUME GAME", saveError: "Unable to access the saved game in this browser.", invalidSave: "The saved game is invalid or from an unsupported version.",
    turn: "TURN", yourTurn: "YOUR TURN", opponentTurn: "OPPONENT'S TURN", leave: "EXIT", yourTeam: "YOUR TEAM", rival: "RIVAL ROBOTS",
    neutral: "UNCLAIMED STARTUP", fog: "UNDISCOVERED", tip: "Select a unit, then choose a highlighted tile to move. Click your company to train units.",
    openTech: "TECHNOLOGY", openLog: "LOG", emptyLog: "No events yet.", endTurn: "END TURN", city: "COMPANY", train: "TRAIN A UNIT IN YOUR COMPANY",
    level: "LEVEL", perTurn: "PER TURN", garrison: "Units here", expand: "EXPAND RESOURCE AREA TO 5×5",
    expanded: "RESOURCE AREA EXPANDED", resourceArea: "Resource area", research: "RESEARCH", branchDone: "COMPLETED",
    tokens: "TOKENS", close: "CLOSE", ready: "READY FOR ACTION", spent: "ACTION USED", unit: "UNIT",
    revealMap: "REVEAL MAP", revealMapHint: "Debug: reveal the map without changing visibility rules",
    opponent: "OPPONENT", neutralCity: "Unclaimed startup", empty: "Select a unit, company, or resource on the map.",
    resource: "GATHER RESOURCE", moveHere: "MOVE HERE", coffee: "Coffee break", coffeeText: "Choosing a bonus ends this unit's turn.",
    bonus: "TOKEN BONUS", heal: "HEAL", balcony: "CLIMB TO BALCONY", wifi: "CONNECT TO WI-FI", scouting: "Reveal radius 4", speed: "PERMANENT SPEED", collectCoins: "COLLECT BLET-COINS", robotCoffee: "Thermal latte: choosing a bonus ends this unit's turn.", next: "NEW GAME", won: "The rival has no companies left.",
    lost: "You have no companies left. Try a new strategy.", statusWin: "VICTORY", statusLost: "SESSION ENDED",
    cityHint: "Training happens here. Select a highlighted resource to gather it.", expandedMessage: "This company claimed available tiles within 5×5.",
    cityFull: "Company capacity is full.", selectGarrison: "SELECT A UNIT",
    cityContested: "Company is being captured. Training and resource gathering are unavailable.",
    cityResources: "Click a resource inside the company border to gather it.",
    cityOccupied: "Move the unit out before training.",
    progress: "company progress", resourceTokens: "tokens",
    acceptOffer: "ACCEPT OFFER", layoff: "LAYOFF",
    negotiations: "NEGOTIATIONS IN PROGRESS", negotiationsHint: "Stay on this company until your next turn. Then select this unit to finish the takeover.",
    captureZone: "zone {w}%, attempt {n}",
    captureReady: "OFFER READY — TAKE OVER NOW", captureReadyHint: "The takeover is ready: press the bright button and stop the pointer in the green zone.",
    captureActionSpent: "OFFER READY — UNIT ACTION SPENT", captureActionSpentHint: "This unit already acted this turn (a missed attempt counts too). Try again next turn: the zone will be wider after a miss.",
    rules: "RULES", rulesTitle: "HOW TO PLAY", rulesSubtitle: "A field guide to Lorgoshock", rulesHint: "Open the game rules",
    forest: "Forest", geese: "Geese", mountain: "Mountain", water: "Water",
    forestHuman: "Turn trees into office decor and potted ficuses.", forestRobot: "Turn trees into pulp for 500-page NDAs.",
    geeseHuman: "Domesticate the goose for the team.", geeseRobot: "Cybernetically upgrade the goose into a robogoose.",
    mountainHuman: "Build hiking trails for the team.", mountainRobot: "Open lithium quarries for the machines.",
    waterHuman: "Organize a workation by the sea.", waterRobot: "Drain the water to cool data centers.",
    expandForResource: "Try expanding a company's resource area to reach this tile.",
    mountainVision: "A unit on a mountain reveals terrain within radius 3.", bridge: "BUILD BRIDGE", bridgeHint: "Build a bridge across one water tile for 5 tokens. Its direction is chosen automatically.", gathered: "Already gathered.",
    unavailable: "COMING LATER",
    builtBridge: "Bridge built.",
    resourceProgress: "PROGRESS", resourceAlternative: "TOKENS INSTEAD",
    aiFallback: "Unable to complete that action. Check the unit's range, terrain, and token cost.",
    playerCount: "COMPANIES", army: "UNITS", income: "INCOME",
    endConfirmTitle: "Not everyone clocked in", endConfirmText: "Units that can still act: {n}. Those who didn't move will rest and heal. End the turn anyway?", endConfirmYes: "END TURN", endConfirmNo: "BACK TO WORK",
    tutorialOfferTitle: "First day on the job?", tutorialOfferText: "A short scripted game teaches the basics: moving, fighting, takeovers, technologies and your side's tricks. About five minutes.",
    tutorialYes: "YES, ONBOARD ME", tutorialNo: "STRAIGHT TO WORK", tutorialButton: "Tutorial", tutorialForLorgo: "Tutorial for the Lorgoshki", tutorialForRobots: "Tutorial for the Robots",
    tutorialWonTitle: "Probation passed", tutorialWonText: "You know the basics. The real market is tougher: the rival plays on its own now.", tutorialPlay: "PLAY A REAL GAME",
    welcomeTitle: "Your mission, should HR approve", welcomeText: "Explore, collect resources and grow your companies. Capture the rival's last company to win. Keep your team alive: even robots dislike surprise layoffs.",
    startupTitle: "UNCLAIMED STARTUP", startupDetail: "An independent garage startup. Move a unit here, survive until the next turn, then accept the offer or perform a layoff to take it over.",
    enemyCompany: "RIVAL COMPANY", enemyCompanyDetail: "The rival owns this company. Defeat any defender, then hold it until the next turn to take it over.",
    treasureTitle: "BLET-COINS", treasureDetail: "Move a unit here and wait until next turn. Click the coin icon to collect +7 tokens instead of moving.",
    coffeeTitle: "COFFEE SHOP", coffeeDetail: "Move a unit here and wait until next turn to choose a coffee-break bonus.",
    attackStat: "ATK", rangeStat: "RANGE",
    xp: "XP", topGrade: "TOP GRADE", noGrades: "NO GRADES", promote: "PROMOTE", firmware: "FIRMWARE UPDATE", hpTo: "HP to", requires: "Requires", experience: "+1 XP", experienceSmall: "toward promotion",
    promoteReady: "Ready for a promotion", promoteReadyRobot: "Firmware update available", promoteHint: "A promotion restores full health and does not spend the unit's action — you can even promote right after an attack.",
    introTitle: "Experience and grades", introText: "Units earn experience for defeating enemies (counterattacks count), taking over companies and coffee breaks. Enough experience → a promotion button: Junior → Mid-level → Senior. A promotion fully heals the unit and does not spend its action. Same salary, twice the expectations.",
    introRobotText: "Robots earn experience for defeating enemies (counterattacks count), takeovers and coffee breaks. Enough experience → a firmware update: v1 → v2 → v3. The update fully repairs the robot and does not spend its action. Changelog: minor bug fixes.",
    infect: "INFECT CABLE", infectHint: "Spends the virus's action: both linked companies lose {p}% income until someone reboots the cable.",
    infectWaiting: "Tapped into an enemy cable: the infection is ready next turn. Don't move.",
    reboot: "REBOOT CABLE", rebootHint: "Have you tried turning it off and on again? Clears the infection; spends the unit's action.",
    securityCheck: "SECURITY AUDIT", securityHint: "Reveals viruses within 3 tiles: they stay visible until they move. Spends the unit's action.",
    securitySpent: "The unit has already acted this turn.",
    virusNear: "Virus within 3 tiles!", virusDistance: "Nearest virus: {n} tiles", noVirusNear: "No viruses within 3 tiles", noVirus: "No viruses on the map",
    virusHidden: "Invisible to the enemy outside your companies", virusRevealed: "Spotted! Visible until it moves",
    incomeCut: "income −{p}%: infected cable",
    cablesTitle: "Cables",
    cablesText: "Cables link your companies along the shortest land route. A robot virus can infect a cable: both linked companies lose income. Any of your units can clear it with \"Reboot\" from any tile of the cable. The security team helps find the invisible virus. Your cable is very important to us.",
    cablesRobotText: "Cables link companies of one side. With StarLinkedIn 1 you can hire a virus: outside your companies the enemy can't see it. Wait a turn on an enemy cable, then infect it: both linked companies lose 50% income. If an enemy bumps into the virus, it stays visible until it moves.",
    gotIt: "GOT IT",
    order: "ORDER DELIVERY", orderTitle: "Courier · arrives next turn, the order costs no action",
    orderPending: "Courier on the way", orderHolding: "Hands full", orderTokens: "Not enough tokens",
    roverWarning: "A rover is within 2 tiles: the delivery will fail and the tokens burn. Red tiles are known rover zones.",
    roverZoneHint: "Red tiles: this rover's zone. A Lorgoshki delivery landing there is taken, the tokens burn.",
    inTransit: "Courier on the way: {item}. Arrives next turn.", holding: "In hand: {item}",
    throwHint: "Tap a highlighted target within 3 tiles.", noThrowTarget: "No target within 3 tiles", throwSpent: "Already attacked this turn",
    usbEffect: "income −50%: USB stick ({n} turns left)", capacityEffect: "capacity −1 ({n} turns left)",
    effectRebootHint: "Put a unit on the company tile and press Reboot.", rebootCity: "REBOOT COMPANY", rebootCityHint: "Have you tried turning it off and on again? Removes the USB stick and the capacity cut; spends the unit's action.",
    deliveryTitle: "Courier delivery",
    deliveryText: "Couriers aren't hired — they're ordered. Pick a unit and tap Order delivery: the courier arrives next turn. A robot rover within 2 tiles of the recipient takes the order and the tokens burn — red tiles show known rover zones. Tip not included.",
    deliveryRobotText: "Lorgoshki order couriers: iced coffee to throw, USB sticks and capacity cuts for your companies. Your rover ruins any delivery within 2 tiles of it. A unit on a sabotaged company tile can press Reboot.",
    stunnedShort: "STUNNED", stunnedLine: "Stunned: skips this turn. \"Your call is very important to us.\"",
    recoveringLine: "Back on the line: can't be stunned again this turn.",
    chatbotHint: "Tap a highlighted enemy within 2 tiles: it skips its next turn. No damage, no counterattack.",
    chatbotNoTarget: "Nobody to call within 2 tiles (a stunned or just recovered unit doesn't pick up).", chatbotSpent: "The line is busy: the chatbot already called this turn.",
    strikeHint: "3×3 zone: centre up to −{c}, edge less, −1 XP each.",
    strikeAim: "Red tiles are in reach: tap one to aim, fog included.", strikeSpent: "Already released this turn",
    strikeConfirm: "Tap the same tile again to strike.", strikeFog: "Nobody visible in the zone — someone may be hiding in the fog.",
    strikeTargets: "In the zone: {list}.",
    socialTitle: "Social networks",
    captureTitle: "Sell yourself",
    captureText: "A takeover is now a quick test: stop the pointer in the green zone. Miss, and you hear \"We'll call you back\": the unit stays, the action is spent, and next turn the zone is wider. Bigger companies have narrower zones. Stop on the thin gold strip at the zone's edge for +2 tokens.",
    captureRobotText: "A layoff is now a quick test: stop the pointer in the green zone. Too few cut and the shareholders frown; too many and the lawyers call. A miss spends the action; next turn the zone is wider. Bigger companies have narrower zones. The thin gold strip at the zone's edge pays a +2 token bonus.",
    socialText: "Robots have a support chatbot and a framework of the week. The chatbot stuns a unit within 2 tiles: it skips its next turn (then can't be stunned for a turn). The framework hits a 3×3 area up to 3 tiles away and knocks 1 XP off everyone hit. Both are fragile: 6 HP.",
    socialRobotText: "Your chatbot stuns an enemy within 2 tiles — no damage, it just skips a turn. Your framework strikes any tile within 3, fog included: full damage in the centre, less around it, and −1 XP to every enemy hit. Keep both out of melee: 6 HP.",
  },
  ru: {
    chooseFaction: "Выбери команду", lorgoshki: "Лоргошки", robots: "Роботы", mapSize: "РАЗМЕР КАРТЫ",
    quick: "Быстрая", career: "Карьера", large: "Большая", start: "НАЧАТЬ ИГРУ",
    installApp: "УСТАНОВИТЬ ПРИЛОЖЕНИЕ", installHelp: "На iPhone/iPad нажми «Поделиться» → «На экран Домой». В других браузерах открой меню и выбери «Установить приложение» или «Добавить на главный экран».",
    resume: "ПРОДОЛЖИТЬ ИГРУ", saveError: "Не удалось получить доступ к сохранению в браузере.", invalidSave: "Сохранение повреждено или создано неподдерживаемой версией.",
    turn: "ХОД", yourTurn: "ТВОЯ ОЧЕРЕДЬ", opponentTurn: "ХОД СОПЕРНИКА", leave: "ВЫЙТИ", yourTeam: "ТВОЯ КОМАНДА", rival: "РОБОТЫ-СОПЕРНИКИ",
    neutral: "СВОБОДНЫЙ СТАРТАП", fog: "НЕ ИССЛЕДОВАНО", tip: "Выбери юнита, затем нажми на подсвеченную клетку. Нажми на компанию, чтобы тренировать юнитов.",
    openTech: "ТЕХНОЛОГИИ", openLog: "ЖУРНАЛ", emptyLog: "Событий пока нет.", endTurn: "ЗАВЕРШИТЬ ХОД", city: "КОМПАНИЯ", train: "ТРЕНИРОВКА ЮНИТА В КОМПАНИИ",
    level: "УРОВЕНЬ", perTurn: "ЗА ХОД", garrison: "Юнитов здесь", expand: "РАСШИРИТЬ ОБЛАСТЬ РЕСУРСОВ ДО 5×5",
    expanded: "ОБЛАСТЬ РЕСУРСОВ РАСШИРЕНА", resourceArea: "Область ресурсов", research: "ИЗУЧИТЬ", branchDone: "ИЗУЧЕНО",
    tokens: "ТОКЕНОВ", close: "ЗАКРЫТЬ", ready: "ГОТОВ К ДЕЙСТВИЮ", spent: "ДЕЙСТВИЕ ИСПОЛЬЗОВАНО", unit: "ЮНИТ",
    revealMap: "ОТКРЫТЬ КАРТУ", revealMapHint: "Отладка: открыть карту, не меняя правила видимости",
    opponent: "СОПЕРНИК", neutralCity: "Свободный стартап", empty: "Выбери юнита, компанию или ресурс на карте.",
    resource: "СОБРАТЬ РЕСУРС", moveHere: "ПЕРЕЙТИ СЮДА", coffee: "Кофе-брейк", coffeeText: "Выбор бонуса завершает ход этого юнита.",
    bonus: "БОНУС ТОКЕНОВ", heal: "ЛЕЧЕНИЕ", balcony: "ПОДНЯТЬСЯ НА БАЛКОН", wifi: "ПОДКЛЮЧИТЬСЯ К WI-FI", scouting: "Открыть радиус 4", speed: "СКОРОСТЬ НАВСЕГДА", collectCoins: "СОБРАТЬ BLET-КОИНЫ", robotCoffee: "Термолатте: выбор бонуса завершает ход этого юнита.", next: "НОВАЯ ИГРА", won: "У соперника не осталось компаний.",
    lost: "У тебя не осталось компаний. Попробуй другую стратегию.", statusWin: "ПОБЕДА", statusLost: "ИГРА ЗАВЕРШЕНА",
    cityHint: "Тренировка проходит здесь. Выбери подсвеченный ресурс, чтобы собрать его.", expandedMessage: "Компания заняла доступные клетки в области 5×5.",
    cityFull: "Вместимость компании исчерпана.", selectGarrison: "ВЫБРАТЬ ЮНИТА",
    cityContested: "Компанию захватывают. Обучение и сбор ресурсов недоступны.",
    cityResources: "Нажми на ресурс в пределах компании, чтобы собрать его.",
    cityOccupied: "Выведи юнита из компании перед тренировкой.",
    progress: "прогресса компании", resourceTokens: "токенов",
    acceptOffer: "ПРИНЯТЬ ОФФЕР", layoff: "СОКРАЩЕНИЕ",
    negotiations: "ИДУТ ПЕРЕГОВОРЫ", negotiationsHint: "Останься в этой компании до следующего хода. Затем выбери юнита и заверши захват.",
    captureZone: "зона {w}%, попытка {n}",
    captureReady: "ОФФЕР ГОТОВ — ЗАХВАТИТЬ", captureReadyHint: "Захват готов: нажми яркую кнопку и останови указатель в зелёной зоне.",
    captureActionSpent: "ОФФЕР ГОТОВ — ЮНИТ УЖЕ ДЕЙСТВОВАЛ", captureActionSpentHint: "Юнит уже действовал в этот ход (промах тоже считается). Попробуй в следующий ход: после промаха зона шире.",
    rules: "ПРАВИЛА", rulesTitle: "КАК ИГРАТЬ", rulesSubtitle: "Путеводитель по Lorgoshock", rulesHint: "Открыть правила игры",
    forest: "Лес", geese: "Гуси", mountain: "Горы", water: "Вода",
    forestHuman: "Вырубить деревья для дизайна офиса и фикусов.", forestRobot: "Переработать деревья в целлюлозу для 500-страничных NDA.",
    geeseHuman: "Одомашнить гуся для команды.", geeseRobot: "Кибернетизировать гуся и превратить его в робогуся.",
    mountainHuman: "Открыть хайк-тропы для команды.", mountainRobot: "Открыть литиевые карьеры для машин.",
    waterHuman: "Устроить воркейшн у моря.", waterRobot: "Осушить водоём для охлаждения дата-центров.",
    expandForResource: "Попробуй расширить область ресурсов компании, чтобы добраться до этой клетки.",
    mountainVision: "Юнит на горе открывает местность в радиусе 3 клеток.", bridge: "ПОСТРОИТЬ МОСТ", bridgeHint: "Мост за 5 токенов занимает одну водную клетку. Направление выбирается автоматически.", gathered: "Ресурс уже собран.",
    unavailable: "ПОЗЖЕ",
    builtBridge: "Мост построен.",
    resourceProgress: "ПРОГРЕСС", resourceAlternative: "ВМЕСТО ПРОГРЕССА",
    aiFallback: "Не удалось выполнить действие. Проверь дальность, тип местности и стоимость в токенах.",
    playerCount: "КОМПАНИИ", army: "ЮНИТЫ", income: "ДОХОД",
    endConfirmTitle: "Не все отработали смену", endConfirmText: "Ещё могут действовать: {n}. Кто никуда не ходил, отдохнёт и подлечится. Всё равно завершить ход?", endConfirmYes: "ЗАВЕРШИТЬ ХОД", endConfirmNo: "ВЕРНУТЬСЯ К РАБОТЕ",
    tutorialOfferTitle: "Первый рабочий день?", tutorialOfferText: "Короткая скриптованная партия научит основам: ходить, драться, захватывать компании, изучать технологии и пользоваться фишками своей стороны. Минут пять.",
    tutorialYes: "ДА, ОНБОРДИНГ", tutorialNo: "СРАЗУ В РАБОТУ", tutorialButton: "Обучение", tutorialForLorgo: "Обучение за Лоргошков", tutorialForRobots: "Обучение за Роботов",
    tutorialWonTitle: "Испытательный срок пройден", tutorialWonText: "Основы ты знаешь. Настоящий рынок жёстче: дальше соперник играет сам.", tutorialPlay: "НАСТОЯЩАЯ ИГРА",
    welcomeTitle: "Твоя миссия, если HR одобрит", welcomeText: "Исследуй мир, собирай ресурсы и развивай компании. Захвати последнюю компанию соперника, чтобы победить. Береги команду: даже роботы не любят внезапные сокращения.",
    startupTitle: "СВОБОДНЫЙ СТАРТАП", startupDetail: "Независимый стартап в гараже. Поставь сюда юнита, продержись до следующего хода и прими оффер или проведи сокращение, чтобы захватить компанию.",
    enemyCompany: "КОМПАНИЯ СОПЕРНИКА", enemyCompanyDetail: "Эта компания принадлежит сопернику. Победи защитника и удерживай компанию до следующего хода, чтобы её захватить.",
    treasureTitle: "BLET-КОИНЫ", treasureDetail: "Поставь сюда юнита и дождись следующего хода. Нажми на значок монеты: +7 токенов вместо движения.",
    coffeeTitle: "КОФЕЙНЯ", coffeeDetail: "Поставь сюда юнита и дождись следующего хода, чтобы выбрать бонус кофе-брейка.",
    attackStat: "АТАКА", rangeStat: "ДАЛЬНОСТЬ",
    xp: "ОПЫТ", topGrade: "МАКС. ГРЕЙД", noGrades: "БЕЗ ГРЕЙДОВ", promote: "ПОВЫШЕНИЕ", firmware: "ОБНОВИТЬ ПРОШИВКУ", hpTo: "HP до", requires: "Нужно", experience: "+1 ОПЫТ", experienceSmall: "к повышению",
    promoteReady: "Можно повышаться", promoteReadyRobot: "Доступно обновление прошивки", promoteHint: "Повышение полностью лечит и не тратит действие юнита — можно повыситься даже сразу после атаки.",
    introTitle: "Опыт и грейды", introText: "Юниты получают опыт за победу над врагом (ответный удар тоже считается), захват компании и кофе-брейк. Хватает опыта — появляется кнопка повышения: Джуниор → Мидл → Сеньор. Повышение полностью лечит и не тратит действие. Зарплата та же, ожидания ×2.",
    introRobotText: "Роботы получают опыт за победу над врагом (ответный удар тоже считается), захват компании и кофе-брейк. Хватает опыта — доступно обновление прошивки: v1 → v2 → v3. Обновление полностью чинит робота и не тратит действие. Changelog: исправлены мелкие ошибки.",
    infect: "ЗАРАЗИТЬ КАБЕЛЬ", infectHint: "Тратит действие вируса: обе связанные компании теряют {p}% дохода, пока кабель не перезагрузят.",
    infectWaiting: "Вирус подключился к вражескому кабелю: заразить можно на следующем ходу. Не двигайся.",
    reboot: "ПЕРЕЗАГРУЗИТЬ КАБЕЛЬ", rebootHint: "А вы пробовали выключить и включить? Снимает заражение; тратит действие юнита.",
    securityCheck: "ПРОВЕРКА БЕЗОПАСНОСТИ", securityHint: "Раскрывает вирусы в радиусе 3: они видны, пока не сдвинутся. Тратит действие юнита.",
    securitySpent: "Юнит уже действовал в этом ходу.",
    virusNear: "Вирус в радиусе 3 клеток!", virusDistance: "До ближайшего вируса: {n} кл.", noVirusNear: "В радиусе 3 вирусов нет", noVirus: "Вирусов на карте нет",
    virusHidden: "Противник не видит его вне ваших компаний", virusRevealed: "Обнаружен! Виден, пока не сдвинется",
    incomeCut: "доход −{p}%: кабель заражён",
    cablesTitle: "Кабели",
    cablesText: "Кабели соединяют ваши компании кратчайшим путём по суше. Вирус Роботов может заразить кабель — обе связанные компании теряют доход. Любой ваш юнит снимет заражение кнопкой «Перезагрузить» с любой клетки кабеля. Найти невидимый вирус помогает Служба безопасности. Ваш кабель очень важен для нас.",
    cablesRobotText: "Кабели соединяют компании одной стороны. С технологией StarLinkedIn 1 можно нанять вирус: вне своих компаний противник его не видит. Простой ход на вражеском кабеле — и вирус заражает его: обе связанные компании теряют 50% дохода. Если враг наткнётся на вирус, тот виден, пока не сдвинется.",
    gotIt: "ПОНЯТНО",
    order: "ЗАКАЗАТЬ ДОСТАВКУ", orderTitle: "Курьер · приедет на следующем ходу, заказ не тратит действие",
    orderPending: "Курьер уже в пути", orderHolding: "Руки заняты", orderTokens: "Не хватает токенов",
    roverWarning: "Ровер в радиусе 2: доставка сорвётся, токены сгорят. Красные клетки — известные зоны роверов.",
    roverZoneHint: "Красные клетки — зона этого ровера. Доставку Лоргошков сюда перехватят, токены сгорят.",
    inTransit: "Курьер в пути: {item}. Приедет на следующем ходу.", holding: "В руках: {item}",
    throwHint: "Нажми подсвеченную цель в радиусе 3.", noThrowTarget: "Нет цели в радиусе 3", throwSpent: "Уже атаковал в этот ход",
    usbEffect: "доход −50%: флешка (ещё {n} х.)", capacityEffect: "вместимость −1 (ещё {n} х.)",
    effectRebootHint: "Поставь юнита на клетку компании и нажми «Перезагрузить».", rebootCity: "ПЕРЕЗАГРУЗИТЬ КОМПАНИЮ", rebootCityHint: "А вы пробовали выключить и включить? Снимает флешку и «оптимизацию»; тратит действие юнита.",
    deliveryTitle: "Доставка курьером",
    deliveryText: "Курьеров не нанимают — их заказывают. Выбери юнита и нажми «Заказать доставку»: курьер приедет на следующем ходу. Если в радиусе 2 от получателя есть ровер Роботов, он заберёт заказ, а токены сгорят — красные клетки показывают известные зоны роверов. Чаевые не включены.",
    deliveryRobotText: "Лоргошки заказывают курьеров: айс-кофе для броска, флешки и «оптимизацию» для ваших компаний. Ваш ровер срывает любую доставку в радиусе 2. Юнит на клетке пострадавшей компании может нажать «Перезагрузить».",
    stunnedShort: "ОГЛУШЁН", stunnedLine: "Оглушён: пропускает этот ход. «Ваш звонок очень важен для нас».",
    recoveringLine: "Снова на связи: в этот ход его не оглушить.",
    chatbotHint: "Нажми на подсвеченного врага в радиусе 2: он пропустит следующий ход. Без урона и без ответного удара.",
    chatbotNoTarget: "В радиусе 2 некому дозвониться (оглушённый или только пришедший в себя не берёт трубку).", chatbotSpent: "Линия занята: чат-бот уже звонил в этот ход.",
    strikeHint: "Зона 3×3: в центре до −{c}, по краю меньше, −1 опыт каждому.",
    strikeAim: "Красные клетки — в зоне удара: нажми, чтобы прицелиться, туман тоже можно.", strikeSpent: "Уже выпущен в этот ход",
    strikeConfirm: "Нажми на ту же клетку ещё раз, чтобы ударить.", strikeFog: "В зоне никого не видно — в тумане может кто-то прятаться.",
    strikeTargets: "В зоне: {list}.",
    socialTitle: "Соцсети",
    captureTitle: "Продай себя",
    captureText: "Захват — это теперь короткий тест: останови указатель в зелёной зоне. Промах — «Мы вам перезвоним»: юнит остаётся, действие потрачено, а в следующий ход зона шире. Чем крупнее компания, тем уже зона. Тонкая золотая полоска у края зоны — ещё +2 токена.",
    captureRobotText: "Сокращение — это теперь короткий тест: останови указатель в зелёной зоне. Сократил мало — акционеры хмурятся, слишком много — звонят юристы. Промах тратит действие, в следующий ход зона шире. Чем крупнее компания, тем уже зона. Тонкая золотая полоска у края зоны — бонус +2 токена.",
    socialText: "У Роботов есть чат-бот поддержки и фреймворк недели. Чат-бот оглушает юнита в радиусе 2: тот пропускает следующий ход (а потом ход его нельзя оглушить). Фреймворк бьёт по зоне 3×3 на дистанции до 3 и снимает 1 опыт с каждого задетого. Оба хрупкие: 6 HP.",
    socialRobotText: "Ваш чат-бот оглушает врага в радиусе 2 — без урона, тот просто пропускает ход. Фреймворк бьёт в любую клетку в радиусе 3, даже в туман: в центре полный урон, вокруг меньше, и −1 опыт каждому задетому врагу. Держите обоих подальше от ближнего боя: 6 HP.",
  },
};

const UNIT_NAMES: Record<Language, Partial<Record<UnitKind, string>>> = { en: UNIT_NAMES_EN, ru: {} };

/** One-time explanation cards. Stored outside the game state so they never affect determinism. */
const INTROS_KEY = "lorgoshock-intros";
/** Set once the "take the tutorial?" question has been asked: it is offered on the very first game only. */
const TUTORIAL_OFFERED_KEY = "lorgoshock-tutorial-offered";

function createSeed(): string {
  return Math.random().toString(36).slice(2, 8).toUpperCase();
}

function useGame() {
  return useSelector((state: RootState) => state.game.state);
}

function GameApp() {
  const dispatch = useDispatch<AppDispatch>();
  const game = useGame();
  const error = useSelector((state: RootState) => state.game.error);
  const workerRef = useRef<Worker | null>(null);
  const [language, setLanguage] = useState<Language>("en");
  const [soundOn, setSoundOn] = useState(false);
  /** The last state the player saw: sound cues come from the difference to the next one. */
  const shownStateRef = useRef<GameState | null>(null);
  const [faction, setFaction] = useState<Faction>("lorgoshki");
  const [mapSize, setMapSize] = useState(DEFAULT_MAP_SIZE);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [showInstallHelp, setShowInstallHelp] = useState(false);
  const [isInstalled, setIsInstalled] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedCoffeeId, setSelectedCoffeeId] = useState<string | null>(null);
  const [selectedPosition, setSelectedPosition] = useState<{ x: number; y: number } | null>(null);
  const [selectedCityId, setSelectedCityId] = useState<string | null>(null);
  const [selectedResource, setSelectedResource] = useState<{ x: number; y: number; baseId: string } | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [revealMap, setRevealMap] = useState(false);
  const [combatEvents, setCombatEvents] = useState<CombatEvent[]>([]);
  const [resourceEvents, setResourceEvents] = useState<ResourceEvent[]>([]);
  const [incomeEvents, setIncomeEvents] = useState<IncomeEvent[]>([]);
  const [pendingIncome, setPendingIncome] = useState<Record<number, number>>({});
  const incomeArrived = useCallback((id: number, amount: number, complete: boolean) => {
    if (complete) setIncomeEvents((events) => events.filter((event) => event.id !== id));
    setPendingIncome((pending) => {
      if (pending[id] === undefined) return pending;
      const next = { ...pending };
      next[id] -= amount;
      if (next[id] <= 0) delete next[id];
      return next;
    });
  }, []);
  const [movementEvents, setMovementEvents] = useState<MovementEvent[]>([]);
  const [courierEvents, setCourierEvents] = useState<CourierEvent[]>([]);
  const [pulseEvents, setPulseEvents] = useState<PulseEvent[]>([]);
  const [orderOpen, setOrderOpen] = useState(false);
  const [throwMode, setThrowMode] = useState(false);
  const [pendingStrike, setPendingStrike] = useState<{ x: number; y: number } | null>(null);
  const [focusTarget, setFocusTarget] = useState<{ id: number; x: number; y: number } | null>(null);
  const [replaying, setReplaying] = useState(false);
  const replayingRef = useRef(false);
  const arrivedResourcesRef = useRef<number[]>([]);
  const resourceArrived = useCallback((id: number) => {
    setResourceEvents((events) => events.filter((event) => event.id !== id));
    if (replayingRef.current) arrivedResourcesRef.current.push(id);
    else workerRef.current?.postMessage({ type: "RESOURCE_ARRIVED", id } satisfies GameCommand);
  }, []);
  const replayTimerRef = useRef<number | null>(null);
  const focusIdRef = useRef(0);
  const focusArrivalRef = useRef<{ id: number; run: () => void } | null>(null);
  const focusArrived = useCallback((id: number) => {
    if (focusArrivalRef.current?.id !== id) return;
    const { run } = focusArrivalRef.current;
    focusArrivalRef.current = null;
    run();
  }, []);
  const [resultPending, setResultPending] = useState(false);
  const animationsFinished = useCallback(() => { if (!replayingRef.current) setResultPending(false); }, []);
  const [savedGame, setSavedGame] = useState<GameState | null>(null);
  const [storageError, setStorageError] = useState<"saveError" | "invalidSave" | null>(null);
  const [notices, setNotices] = useState<GameEvent[]>([]);
  const dismissNotice = useCallback((id: number) => {
    setNotices((previous) => previous.filter((notice) => notice.id !== id));
  }, []);
  const [welcome, setWelcome] = useState(false);
  const [endConfirm, setEndConfirm] = useState(false);
  /** Debug scenarios menu: in a dev build, or with ?debug=1 in the address. */
  const [debugMenu, setDebugMenu] = useState(false);
  /** Bumped on each debug scenario start: remounts the map so the camera recenters on the player. */
  const [scenarioRun, setScenarioRun] = useState(0);
  useEffect(() => {
    setDebugMenu(process.env.NODE_ENV !== "production" || new URLSearchParams(window.location.search).has("debug"));
  }, []);
  const [tutorialOffer, setTutorialOffer] = useState(false);
  const [intro, setIntro] = useState<"grades" | "cables" | "delivery" | "social" | "capture" | null>(null);
  const [captureGame, setCaptureGame] = useState<CaptureAttempt | null>(null);
  const startingRef = useRef(false);
  const languageRef = useRef(language);
  languageRef.current = language;
  const text = TEXT[language];
  const courierText = COURIER_TEXT[language];
  const unitName = (kind: UnitKind) => UNIT_NAMES[language][kind] ?? UNIT_DEFINITIONS[kind].name;
  const getError = (message?: string, messageEn?: string) => languageRef.current === "en"
    ? messageEn ?? TEXT.en.aiFallback
    : message ?? TEXT.ru.aiFallback;

  useEffect(() => {
    const handleBeforeInstallPrompt = (event: Event) => {
      const promptEvent = event as BeforeInstallPromptEvent;
      if (typeof promptEvent.prompt !== "function") return;
      event.preventDefault();
      setInstallPrompt(promptEvent);
    };
    const handleAppInstalled = () => {
      setIsInstalled(true);
      setInstallPrompt(null);
      setShowInstallHelp(false);
    };

    const standalone = window.matchMedia("(display-mode: standalone)").matches
      || (navigator as Navigator & { standalone?: boolean }).standalone === true;
    setIsInstalled(standalone);
    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    window.addEventListener("appinstalled", handleAppInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
      window.removeEventListener("appinstalled", handleAppInstalled);
    };
  }, []);

  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    let active = true;
    let registration: ServiceWorkerRegistration | null = null;
    const checkForUpdate = () => {
      if (document.visibilityState !== "visible" || !registration) return;
      void registration.update().catch((error: unknown) => {
        console.error("Unable to check for a Lorgoshock update.", error);
      });
    };

    void navigator.serviceWorker.register(new URL("./service-worker.js", document.baseURI), { updateViaCache: "none" })
      .then((result) => {
        if (!active) return;
        registration = result;
        checkForUpdate();
        document.addEventListener("visibilitychange", checkForUpdate);
      })
      .catch((error: unknown) => {
        console.error("Unable to register the Lorgoshock service worker.", error);
      });
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", checkForUpdate);
    };
  }, []);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem("lorgoshock-language");
      if (saved === "en" || saved === "ru") setLanguage(saved);
    } catch {
      setStorageError("saveError");
    }
  }, []);

  // Sound is off until the player turns it on. A saved "on" starts audio at the first tap (browsers need a gesture).
  useEffect(() => {
    let saved: string | null = null;
    try { saved = window.localStorage.getItem(SOUND_STORAGE_KEY); } catch { /* storage unavailable: stay off */ }
    if (saved !== "on") return;
    setSoundOn(true);
    const unlock = () => setSoundEnabled(true);
    window.addEventListener("pointerdown", unlock, { once: true });
    return () => window.removeEventListener("pointerdown", unlock);
  }, []);

  const toggleSound = useCallback(() => {
    setSoundOn((on) => {
      const next = !on;
      setSoundEnabled(next);
      try { window.localStorage.setItem(SOUND_STORAGE_KEY, next ? "on" : "off"); } catch { /* not saved, still works */ }
      return next;
    });
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem("lorgoshock-language", language);
    } catch {
      setStorageError("saveError");
    }
  }, [language]);

  useEffect(() => {
    let restored: GameState | null = null;
    let savePresent = false;
    try {
      for (const key of LEGACY_SAVE_KEYS) window.localStorage.removeItem(key);
      const raw = window.localStorage.getItem(SAVE_KEY);
      if (raw) {
        savePresent = true;
        const parsed = savedGameSchema.safeParse(JSON.parse(raw));
        if (parsed.success) restored = parsed.data;
        else setStorageError("invalidSave");
      }
    } catch (error) {
      savePresent = true;
      setStorageError(error instanceof SyntaxError ? "invalidSave" : "saveError");
    }
    setSavedGame(restored);
    const worker = new Worker(new URL("../game/worker.ts", import.meta.url), { type: "module" });
    workerRef.current = worker;
    worker.onmessage = (event: MessageEvent<{ type: string; state?: GameState; message?: string; messageEn?: string; combatEvents?: CombatEvent[]; resourceEvents?: ResourceEvent[]; incomeEvents?: IncomeEvent[]; movementEvents?: MovementEvent[]; courierEvents?: CourierEvent[]; pulseEvents?: PulseEvent[]; events?: GameEvent[]; botActions?: BotAction[] }>) => {
      if (event.data.type === "STATE" && event.data.state) {
        const state = event.data.state;
        if (state.status !== "running") setResultPending(true);
        if (startingRef.current) {
          setWelcome(true);
          startingRef.current = false;
        }
        try {
          // The tutorial and debug scenarios never overwrite the real saved game.
          if (state.tutorial || state.debugScenario) {
            // nothing to save
          } else if (state.status === "running") {
            window.localStorage.setItem(SAVE_KEY, JSON.stringify(state));
            setSavedGame(state);
          } else {
            window.localStorage.removeItem(SAVE_KEY);
            setSavedGame(null);
          }
          setStorageError(null);
        } catch {
          setStorageError("saveError");
        }
        const steps = event.data.botActions ?? [];
        const stepCombatIds = new Set(steps.flatMap((step) => step.combatEvents.map((item) => item.id)));
        const stepResourceIds = new Set(steps.flatMap((step) => step.resourceEvents.map((item) => item.id)));
        const stepMovementIds = new Set(steps.flatMap((step) => step.movementEvents.map((item) => item.id)));
        const stepNoticeIds = new Set(steps.flatMap((step) => step.events.map((item) => item.id)));
        const stepPulseIds = new Set(steps.flatMap((step) => step.pulseEvents.map((item) => item.id)));
        const appendEvents = (combat: CombatEvent[], resources: ResourceEvent[], movements: MovementEvent[], notices: GameEvent[], pulses: PulseEvent[] = []) => {
          if (pulses.length) setPulseEvents((previous) => [...previous, ...pulses].slice(-20));
          if (combat.length) setCombatEvents((previous) => [...previous, ...combat].slice(-100));
          if (resources.length) setResourceEvents((previous) => [...previous, ...resources].slice(-100));
          if (movements.length) setMovementEvents((previous) => [...previous, ...movements].slice(-100));
          if (notices.length) setNotices((previous) => [...previous, ...notices]);
        };
        const ownCombat = (event.data.combatEvents ?? []).filter((item) => !stepCombatIds.has(item.id));
        const ownMovements = (event.data.movementEvents ?? []).filter((item) => !stepMovementIds.has(item.id));
        const ownResources = (event.data.resourceEvents ?? []).filter((item) => !stepResourceIds.has(item.id));
        const previousShown = shownStateRef.current;
        shownStateRef.current = state;
        // The player's own action (or the end of their turn before the opponent moves).
        if (previousShown && previousShown.seed === state.seed && previousShown.size === state.size
          && previousShown.turn <= state.turn && Boolean(previousShown.tutorial) === Boolean(state.tutorial)) {
          playCues(soundCues(previousShown, steps[0]?.before ?? state, {
            combat: ownCombat, movements: ownMovements, resources: ownResources,
            ...(steps.length ? {} : { income: event.data.incomeEvents, couriers: event.data.courierEvents }),
          }));
        }
        appendEvents(
          (event.data.combatEvents ?? []).filter((item) => !stepCombatIds.has(item.id)),
          (event.data.resourceEvents ?? []).filter((item) => !stepResourceIds.has(item.id)),
          (event.data.movementEvents ?? []).filter((item) => !stepMovementIds.has(item.id)),
          (event.data.events ?? []).filter((item) => !stepNoticeIds.has(item.id)),
          (event.data.pulseEvents ?? []).filter((item) => !stepPulseIds.has(item.id) && !(steps.length && item.turnOf === state.playerFaction)),
        );
        // A short circuit at the start of the player's turn plays once the opponent's replay is over.
        const turnStartPulses = steps.length ? (event.data.pulseEvents ?? []).filter((item) => !stepPulseIds.has(item.id) && item.turnOf === state.playerFaction) : [];
        if (event.data.incomeEvents?.length) {
          const income = event.data.incomeEvents;
          setPendingIncome((previous) => {
            const next = { ...previous };
            income.forEach((entry) => { next[entry.id] = entry.amount; });
            return next;
          });
          setIncomeEvents((previous) => [...previous, ...income]);
        }
        // Couriers come at the start of a turn: show them once the bot's replay (if any) is over.
        const couriers = event.data.courierEvents ?? [];
        const showCouriers = () => { if (couriers.length) setCourierEvents((previous) => [...previous, ...couriers].slice(-20)); };
        if (!steps.length) {
          showCouriers();
          replayingRef.current = false;
          setReplaying(false);
          dispatch(syncState(state));
        } else {
          replayingRef.current = true;
          setReplaying(true);
          let index = 0;
          const next = () => {
            const step = steps[index++];
            if (!step) {
              // Back to the player: start-of-turn income and couriers, then a knock on the door.
              const last = steps[steps.length - 1];
              const turnCues: SoundCue[] = [...soundCues(last.after, state, { income: event.data.incomeEvents, couriers: event.data.courierEvents })];
              if (turnStartPulses.length) turnCues.push({ id: "hit", faction: "robots" }); // the short circuit crackles
              if (state.status === "running") turnCues.push({ id: "yourTurn", faction: state.playerFaction });
              playCues(turnCues);
              replayingRef.current = false;
              setReplaying(false);
              setFocusTarget(null);
              if (state.status !== "running") setResultPending(true);
              dispatch(syncState(state));
              showCouriers();
              if (turnStartPulses.length) setPulseEvents((previous) => [...previous, ...turnStartPulses].slice(-20));
              for (const id of arrivedResourcesRef.current.splice(0)) {
                workerRef.current?.postMessage({ type: "RESOURCE_ARRIVED", id } satisfies GameCommand);
              }
              replayTimerRef.current = null;
              return;
            }
            dispatch(syncState(step.before));
            const focusId = ++focusIdRef.current;
            focusArrivalRef.current = { id: focusId, run: () => {
              dispatch(syncState(step.after));
              appendEvents(step.combatEvents, step.resourceEvents, step.movementEvents, step.events, step.pulseEvents);
              playCues(soundCues(step.before, step.after, { combat: step.combatEvents, movements: step.movementEvents, resources: step.resourceEvents }), { quiet: true });
              const transformed = step.before.bases.some((base) => {
                const after = step.after.bases.find((entry) => entry.id === base.id);
                return after && (after.rank !== base.rank || after.owner !== base.owner);
              });
              const duration = Math.max(300, step.combatEvents.length * COMBAT_DURATION + 80,
                step.resourceEvents.length ? RESOURCE_DURATION : 0, transformed ? TRANSFORMATION_DURATION : 0);
              replayTimerRef.current = window.setTimeout(next, duration);
            } };
            setFocusTarget({ id: focusId, ...step.position });
          };
          next();
        }
      }
      else if (event.data.type === "ERROR") {
        startingRef.current = false;
        replayingRef.current = false;
        arrivedResourcesRef.current = [];
        focusArrivalRef.current = null;
        setReplaying(false);
        dispatch(setError(getError(event.data.message, event.data.messageEn)));
      }
    };
    worker.onerror = (event) => {
      replayingRef.current = false;
      setReplaying(false);
      dispatch(setError(getError(event.message)));
    };
    const query = new URLSearchParams(window.location.search);
    const sharedSeed = query.get("seed");
    const sharedFaction = query.get("faction");
    const sharedSize = Number(query.get("map"));
    if (sharedSeed && !savePresent) {
      startingRef.current = true;
      if (sharedFaction === "robots" || sharedFaction === "lorgoshki") setFaction(sharedFaction);
      if (MAP_SIZES.some((size) => size === sharedSize)) setMapSize(sharedSize);
      worker.postMessage({
        type: "START",
        seed: sharedSeed,
        size: MAP_SIZES.some((size) => size === sharedSize) ? sharedSize : DEFAULT_MAP_SIZE,
        faction: sharedFaction === "robots" ? "robots" : "lorgoshki",
      } satisfies GameCommand);
    }
    return () => {
      if (replayTimerRef.current !== null) window.clearTimeout(replayTimerRef.current);
      replayingRef.current = false;
      worker.terminate();
      workerRef.current = null;
    };
  }, [dispatch]);

  /** "Accept offer" / "Layoff" opens the Sell yourself minigame; its stop is sent with the CAPTURE command. */
  const openCapture = (baseId: string, unitId: string) => {
    const base = game?.bases.find((entry) => entry.id === baseId);
    const unit = game?.units.find((entry) => entry.id === unitId);
    if (!game || !base?.capture || !unit || replayingRef.current) return;
    setCaptureGame({
      baseId, unitId, cityName: base.name, faction: unit.faction, attempt: (base.capture.attempts ?? 0) + 1,
      zone: captureZone(game, base), bonus: captureBonusZone(game, base), extremes: captureExtremes(game, base, unit.faction),
    });
  };
  const closeCapture = useCallback(() => setCaptureGame(null), []);

  const send = (command: GameCommand) => {
    if (replayingRef.current) return;
    if (!workerRef.current) {
      dispatch(setError(text.aiFallback));
      return;
    }
    dispatch(setError(null));
    if (command.type === "END_TURN") {
      replayingRef.current = true;
      setReplaying(true);
      setSelectedId(null);
      setSelectedCoffeeId(null);
      setSelectedPosition(null);
      setSelectedCityId(null);
      setSelectedResource(null);
      setPanel(null);
    }
    if (command.type === "START") startingRef.current = true;
    if (command.type === "RESUME") { startingRef.current = false; setWelcome(false); }
    workerRef.current.postMessage(command);
  };

  const resetForNewGame = () => {
    setCombatEvents([]);
    setResourceEvents([]);
    setIncomeEvents([]);
    setPendingIncome({});
    setMovementEvents([]);
    setPulseEvents([]);
    setNotices([]);
    setResultPending(false);
    setSelectedId(null);
    setSelectedCoffeeId(null);
    setSelectedPosition(null);
    setSelectedCityId(null);
    setSelectedResource(null);
    setPanel(null);
  };

  const markTutorialOffered = () => {
    try {
      window.localStorage.setItem(TUTORIAL_OFFERED_KEY, "1");
    } catch {
      // Without storage the question may come back next time; harmless.
    }
  };

  const startGame = (skipOffer = false) => {
    let offered = true;
    try {
      offered = window.localStorage.getItem(TUTORIAL_OFFERED_KEY) === "1";
    } catch {
      offered = true;
    }
    // The very first game asks whether to take the tutorial; after that, never again (the "?" button stays).
    if (!skipOffer && !offered) {
      markTutorialOffered();
      setTutorialOffer(true);
      return;
    }
    setTutorialOffer(false);
    const safeSeed = createSeed();
    resetForNewGame();
    window.history.replaceState({}, "", `${window.location.pathname}?seed=${encodeURIComponent(safeSeed)}&faction=${faction}&map=${mapSize}`);
    send({ type: "START", seed: safeSeed, size: mapSize, faction });
  };

  const startScenario = (id: ScenarioId) => {
    setTutorialOffer(false);
    resetForNewGame();
    shownStateRef.current = null;
    setScenarioRun((run) => run + 1);
    send({ type: "RESUME", state: createScenario(id) });
  };

  const startTutorial = (tutorialFaction: Faction) => {
    markTutorialOffered();
    setTutorialOffer(false);
    resetForNewGame();
    window.history.replaceState({}, "", window.location.pathname);
    send({ type: "START_TUTORIAL", faction: tutorialFaction });
  };

  const installApp = async () => {
    setShowInstallHelp(false);
    if (!installPrompt) {
      setShowInstallHelp(true);
      return;
    }

    try {
      await installPrompt.prompt();
      const { outcome } = await installPrompt.userChoice;
      setInstallPrompt(null);
      if (outcome === "dismissed") setShowInstallHelp(true);
    } catch (installError) {
      console.error("Unable to prompt for Lorgoshock installation.", installError);
      setShowInstallHelp(true);
    }
  };

  const units = game?.units ?? [];
  const displayedTokens = game ? game.tokens[game.playerFaction] - Object.values(pendingIncome).reduce((sum, amount) => sum + amount, 0) : 0;
  const income = game ? game.bases.filter((base) => base.owner === game.playerFaction)
    .reduce((sum, base) => sum + cityIncome(game, base), 0) : 0;
  const selectedUnit = units.find((unit) => unit.id === selectedId);
  /** Own units that can still do something besides resting (resting heals by itself at the end of the turn). */
  const idleUnits = game && game.activeFaction === game.playerFaction && !replaying
    ? units.filter((unit) => unit.faction === game.playerFaction && hasUnitAction(game, unit, { countHeal: false })) : [];
  const resourceCity = game?.bases.find((base) => base.id === selectedCityId && base.owner === game.playerFaction);
  const availableRecruit = resourceCity && game ? UNIT_BY_TIER[game.playerFaction] : [];
  /** Why a grade cannot be hired yet, e.g. "Requires Networking 2"; null when it is unlocked. */
  const lockReason = (kind: UnitKind): string | null => {
    const unlock = UNIT_DEFINITIONS[kind].unlockTech;
    if (!game || !unlock || isUnitUnlocked(game, game.playerFaction, kind)) return null;
    return `${text.requires}: ${TECHNOLOGIES[language][game.playerFaction][unlock.branch].name} ${unlock.level}`;
  };
  const promotable = selectedUnit && game && selectedUnit.faction === game.playerFaction && canPromote(game, selectedUnit) ? selectedUnit : undefined;
  const promotedKind = promotable ? nextGrade(promotable) : null;
  // First XP of the match: explain grades; first cable the player knows of: explain cables. Once per browser each.
  const firstExperience = Boolean(game?.units.some((unit) => unit.faction === game.playerFaction && unit.xp > 0));
  const firstCable = Boolean(game?.cables.some((cable) => cable.faction === game.playerFaction
    || cable.cells.some((cell) => isExplored(game, game.playerFaction, cell))));
  // Deliveries: Lorgoshki on their first order panel; Robots on their first rover or sabotaged company.
  const firstDelivery = Boolean(game && (game.playerFaction === "lorgoshki" ? orderOpen
    : game.units.some((unit) => unit.faction === game.playerFaction && unit.kind === "rover")
      || game.bases.some((base) => base.owner === game.playerFaction && (base.usb || base.capacityCut))));
  // Social networks: Lorgoshki when they first see a chatbot/framework or get stunned; Robots with their first such unit.
  const firstSocial = Boolean(game && (game.playerFaction === "lorgoshki"
    ? game.units.some((unit) => (unit.faction !== game.playerFaction && (unit.kind === "chatbot" || unit.kind === "framework") && isUnitVisibleTo(game, game.playerFaction, unit))
      || (unit.faction === game.playerFaction && unit.stun))
    : game.units.some((unit) => unit.faction === game.playerFaction && (unit.kind === "chatbot" || unit.kind === "framework"))));
  // Sell yourself: the first ripe takeover of the player.
  const firstCapture = Boolean(game && game.bases.some((base) => base.capture?.faction === game.playerFaction && base.capture.readyTurn <= game.turn));
  const pendingIntro = firstExperience ? "grades" : firstCable ? "cables" : firstDelivery ? "delivery" : firstSocial ? "social" : firstCapture ? "capture" : null;
  useEffect(() => {
    if (!pendingIntro || welcome || intro || game?.tutorial || game?.debugScenario) return;
    for (const key of ["grades", "cables", "delivery", "social", "capture"] as const) {
      if ((key === "grades" && !firstExperience) || (key === "cables" && !firstCable) || (key === "delivery" && !firstDelivery) || (key === "social" && !firstSocial) || (key === "capture" && !firstCapture)) continue;
      try {
        const seen: unknown = JSON.parse(window.localStorage.getItem(INTROS_KEY) ?? "[]");
        const list = Array.isArray(seen) ? seen.filter((entry): entry is string => typeof entry === "string") : [];
        if (list.includes(key)) continue;
        window.localStorage.setItem(INTROS_KEY, JSON.stringify([...list, key]));
      } catch {
        // Without storage the card may repeat in a later game; that is harmless.
      }
      setIntro(key);
      return;
    }
  }, [pendingIntro, firstExperience, firstCable, firstDelivery, firstSocial, firstCapture, welcome, intro, game?.tutorial, game?.debugScenario]);
  // A new selection closes the order card and leaves throw targeting.
  useEffect(() => { setOrderOpen(false); setThrowMode(false); setPendingStrike(null); }, [selectedId]);
  const courierUnit = game && selectedUnit && game.playerFaction === "lorgoshki" && selectedUnit.faction === game.playerFaction && selectedUnit.kind !== "virus" ? selectedUnit : undefined;
  const courierTargets = useMemo(() => (game && courierUnit && throwMode ? throwTargets(game, courierUnit) : []), [game, courierUnit, throwMode]);
  const strikeUnit = game && selectedUnit && selectedUnit.faction === game.playerFaction && selectedUnit.kind === "framework" ? selectedUnit : undefined;
  /** A selected framework that can still release: its reach lights up red right away, no button needed. */
  const strikeReady = Boolean(game && strikeUnit && !strikeUnit.attacked && strikeUnit.stun !== "stunned" && game.status === "running" && game.activeFaction === game.playerFaction);
  // Tiles it can also walk to keep the move highlight: a tap there moves (strike next to you by tapping the enemy).
  const strikeRange = useMemo(() => (game && strikeUnit && strikeReady ? strikeTargets(game, strikeUnit).filter((tile) => !canMoveTo(game, strikeUnit, tile)) : []), [game, strikeUnit, strikeReady]);
  const strikeZone = useMemo(() => (game && strikeReady && pendingStrike ? { center: pendingStrike, cells: strikeArea(game, pendingStrike) } : undefined), [game, strikeReady, pendingStrike]);
  const tutorialStep = game ? currentTutorialStep(game) : null;
  const tutorialTile = !replaying && game?.status === "running" ? tutorialStep?.target?.tile : undefined;
  /** " tutorial-target" on the UI element the coach points at. */
  const tut = (id: string) => (!replaying && tutorialStep?.target?.ui === id ? " tutorial-target" : "");
  const tutorialBranch = tutorialStep?.expect?.type === "RESEARCH" ? (tutorialStep.expect as { branch?: number }).branch : undefined;
  // A selected rover (own, or a visible enemy one) shows its interception zone right away.
  const zoneRover = !game ? undefined : selectedUnit?.kind === "rover" ? selectedUnit
    : !selectedUnit && selectedPosition ? units.find((unit) => unit.kind === "rover" && unit.x === selectedPosition.x && unit.y === selectedPosition.y
      && (revealMap || isUnitVisibleTo(game, game.playerFaction, unit))) : undefined;
  const roverZoneX = zoneRover?.x, roverZoneY = zoneRover?.y;
  const mapOverlay = useMemo(() => ({ roverZones: orderOpen, roverZoneAround: roverZoneX === undefined || roverZoneY === undefined ? undefined : { x: roverZoneX, y: roverZoneY }, throwTargets: courierTargets, strikeRange, strikeZone, tutorialTile }),
    [orderOpen, roverZoneX, roverZoneY, courierTargets, strikeRange, strikeZone, tutorialTile]);
  const orderLock = (item: DeliveryItem): string | null => {
    if (!game || !courierUnit) return null;
    if (!isDeliveryUnlocked(game, item)) return `${text.requires}: ${TECHNOLOGIES[language].lorgoshki[1].name} ${DELIVERY_ITEMS[item].unlockTech?.level}`;
    const blocker = orderBlocker(game, courierUnit, item);
    return blocker === "pending" ? text.orderPending : blocker === "holding" ? text.orderHolding : blocker === "tokens" ? text.orderTokens : null;
  };
  const xpLabel = (unit: { faction: Faction; kind: UnitKind; xp: number }) => {
    // Units outside a grade line (the virus) have no experience at all.
    if (!GRADE_LINE[unit.faction].includes(unit.kind)) return text.noGrades;
    const needed = xpToPromote(unit);
    return needed === null ? text.topGrade : `${text.xp} ${unit.xp}/${needed}`;
  };
  const knownBases = game?.bases.filter((base) => base.owner === game.playerFaction || game.tiles[base.y * game.size + base.x]?.explored) ?? [];
  const enemyBases = knownBases.filter((base) => base.owner === game?.botFaction).length;
  const neutralBases = knownBases.filter((base) => base.owner === null).length;
  const cityUnitCount = resourceCity && game ? cityOccupancy(game, resourceCity) : 0;
  const cityRecruitLimitReached = Boolean(resourceCity && cityUnitCount >= cityCapacity(resourceCity));
  const cityOccupied = Boolean(resourceCity && units.some((unit) => unit.x === resourceCity.x && unit.y === resourceCity.y));
  const resourceTile = selectedResource ? game?.tiles[selectedResource.y * game.size + selectedResource.x] : undefined;
  const resourceBase = selectedResource && game ? game.bases.find((base) => base.id === selectedResource.baseId) : undefined;
  const selectedCaptureBase = selectedUnit && game?.bases.find((base) => base.capture?.unitId === selectedUnit.id
    && base.capture.faction === game.playerFaction);
  const selectedCapture = selectedCaptureBase
    && (selectedCaptureBase.capture?.readyTurn ?? Number.POSITIVE_INFINITY) <= (game?.turn ?? -1)
    ? selectedCaptureBase
    : undefined;
  const coffeeUnit = units.find((unit) => unit.id === (selectedCoffeeId ?? selectedId) && unit.faction === game?.playerFaction);
  const selectedCoffee = game?.coffeeBreaks.find((coffee) => coffee.unitId === coffeeUnit?.id
    && coffee.readyTurn <= game.turn && coffeeUnit.x === coffee.x && coffeeUnit.y === coffee.y);
  const selectedCoins = game?.coinVisits.find((visit) => visit.unitId === selectedId
    && visit.readyTurn <= game.turn && selectedUnit?.x === visit.x && selectedUnit.y === visit.y);
  const inspectedTile = selectedPosition && game ? game.tiles[selectedPosition.y * game.size + selectedPosition.x] : undefined;
  const describedTile = resourceTile ?? (!selectedUnit && !resourceCity && inspectedTile?.explored ? inspectedTile : undefined);
  const bridgeBase = describedTile && game && describedTile.terrain === "water"
    ? game.bases.find((base) => bridgeAxis(game, base, describedTile))
      ?? game.bases.find((base) => base.owner === game.playerFaction && !base.capture)
    : undefined;
  const inspectedBase = inspectedTile && (inspectedTile.explored || revealMap) && game
    ? game.bases.find((base) => base.x === inspectedTile.x && base.y === inspectedTile.y && base.owner !== game.playerFaction)
    : undefined;
  const inspectedEnemy = inspectedTile && (inspectedTile.explored || revealMap) && game
    ? units.find((unit) => unit.x === inspectedTile.x && unit.y === inspectedTile.y && unit.faction !== game.playerFaction
      && (revealMap || isUnitVisibleTo(game, game.playerFaction, unit)))
    : undefined;

  const selectTile = (x: number, y: number) => {
    if (!game) return;
    const tile = game.tiles[y * game.size + x];
    const base = game.bases.find((candidate) => candidate.x === x && candidate.y === y);
    const ownUnit = units.find((unit) => unit.x === x && unit.y === y && unit.faction === game.playerFaction);
    const enemy = units.find((unit) => unit.x === x && unit.y === y && unit.faction !== game.playerFaction && isUnitVisibleTo(game, game.playerFaction, unit));
    const attacker = units.find((unit) => unit.id === selectedId);
    setSelectedCoffeeId(null);
    setSelectedResource(null);
    if (strikeReady && attacker?.kind === "framework" && canStrikeAt(game, attacker, { x, y })) {
      const aimed = pendingStrike?.x === x && pendingStrike.y === y;
      if (aimed || enemy || !canMoveTo(game, attacker, { x, y })) {
        // First tap previews the zone, a second tap on the same tile strikes.
        if (aimed) {
          setPendingStrike(null);
          send({ type: "ATTACK", unitId: attacker.id, x, y });
        } else setPendingStrike({ x, y });
        return;
      }
    }
    if (pendingStrike) setPendingStrike(null);
    if (throwMode && attacker && canThrowAt(game, attacker, { x, y })) {
      setThrowMode(false);
      send({ type: "THROW", unitId: attacker.id, x, y });
      return;
    }
    if (enemy && attacker && canAttack(game, attacker, enemy)) {
      setPanel(null);
      setSelectedCityId(null);
      send({ type: "ATTACK", unitId: attacker.id, x, y });
      return;
    }
    if (attacker && canMoveTo(game, attacker, { x, y })) {
      setSelectedCityId(null);
      setPanel(null);
      setSelectedPosition({ x, y });
      send({ type: "MOVE", unitId: attacker.id, x, y });
      return;
    }
    if (base?.owner === game.playerFaction && (!ownUnit || (selectedUnit?.x === x && selectedUnit.y === y))) {
      setSelectedPosition({ x, y });
      setSelectedCityId(base.id);
      setSelectedId(null);
      setPanel(null);
      return;
    }
    setPanel(null);
    const gatheringCity = !enemy && (!ownUnit || selectedId === ownUnit.id) ? findResourceCity(game, tile, selectedCityId) : undefined;
    if (gatheringCity) {
      setSelectedCityId(null);
      setSelectedId(null);
      setSelectedPosition({ x, y });
      setSelectedResource({ x, y, baseId: gatheringCity.id });
      return;
    }
    if (ownUnit) {
      setSelectedCityId(null);
      setSelectedResource(null);
      setSelectedPosition({ x, y });
      setSelectedId(ownUnit.id);
      return;
    }
    const targetUnit = units.find((unit) => unit.x === x && unit.y === y && isUnitVisibleTo(game, game.playerFaction, unit));
    const selected = units.find((unit) => unit.id === selectedId);
    setSelectedCityId(null);
    if (!selected || (selected.x === x && selected.y === y)) {
      setSelectedPosition({ x, y });
      setSelectedId(null);
      return;
    }
    if (targetUnit && canAttack(game, selected, targetUnit)) {
      send({ type: "ATTACK", unitId: selected.id, x, y });
    } else if (!targetUnit && canMoveTo(game, selected, { x, y })) {
      setSelectedPosition({ x, y });
      send({ type: "MOVE", unitId: selected.id, x, y });
    } else {
      setSelectedPosition({ x, y });
      setSelectedId(null);
    }
  };

  const clearGame = () => {
    shownStateRef.current = null;
    if (replayTimerRef.current !== null) window.clearTimeout(replayTimerRef.current);
    replayTimerRef.current = null;
    focusArrivalRef.current = null;
    replayingRef.current = false;
    arrivedResourcesRef.current = [];
    setReplaying(false);
    setFocusTarget(null);
    dispatch(resetState());
    setCombatEvents([]);
    setResourceEvents([]);
    setIncomeEvents([]);
    setPendingIncome({});
    setMovementEvents([]);
    setPulseEvents([]);
    setNotices([]);
    setResultPending(false);
    setRevealMap(false);
    window.history.replaceState({}, "", window.location.pathname);
    setPanel(null);
    setSelectedId(null);
    setSelectedCoffeeId(null);
    setSelectedPosition(null);
    setSelectedCityId(null);
    setSelectedResource(null);
  };

  if (!game) {
    return (
      <main className="landing">
        <header className="topline">
          <div className="topline-brand">
            <img className="brand-mark" src="./icon-512.png" alt="" />
            <a className="rules-link" href="./rules/"><span aria-hidden="true">?</span>{text.rules}</a>
          </div>
          <div className="landing-controls">{debugMenu && <ScenarioMenu language={language} start={startScenario} />}<SoundToggle on={soundOn} toggle={toggleSound} language={language} /><LanguageSwitch language={language} setLanguage={setLanguage} /></div>
        </header>
        <section className="hero">
          <div className="hero-copy">
            <h1>Lorgoshock<span>:</span><br /><em>Open to Work</em></h1>
            <LandingDiorama />
          </div>
          <div className="setup-column">
            <div className="setup-card">
              <h2>{text.chooseFaction}</h2>
              <div className="faction-options">
                <button className={`faction-option ${faction === "lorgoshki" ? "active human" : ""}`} onClick={() => setFaction("lorgoshki")} type="button">
                  <img className="faction-face" src="game-art/world/face-lorgo.png" alt="" /><span className="faction-label"><strong>{text.lorgoshki}</strong><small>ALIENS · IDEAS · GEESE</small></span><span className="radio-dot" />
                </button>
                <button className={`faction-option ${faction === "robots" ? "active machine" : ""}`} onClick={() => setFaction("robots")} type="button">
                  <img className="faction-face" src="game-art/world/face-robot.png" alt="" /><span className="faction-label"><strong>{text.robots}</strong><small>LITHIUM · SERVERS · ALGORITHMS</small></span><span className="radio-dot" />
                </button>
              </div>
              <div className="setup-row map-size-row">
                <span className="map-size-label" id="map-size-label">{text.mapSize}</span>
                <div className="map-size-options" role="radiogroup" aria-labelledby="map-size-label">
                  {MAP_SIZES.map((size) => <button type="button" role="radio" aria-checked={mapSize === size} key={size}
                    className={`map-size-option${mapSize === size ? " active" : ""}`} onClick={() => setMapSize(size)}>
                    <strong>{size}×{size}</strong><small>{size === 8 ? text.quick : size === 16 ? text.career : text.large}</small>
                  </button>)}
                </div>
              </div>
              <div className="launch-row">
                <button type="button" className="launch-button" onClick={() => startGame()}><span>{text.start}</span><span>↗</span></button>
                <button type="button" className="tutorial-button" onClick={() => setTutorialOffer(true)} aria-label={faction === "robots" ? text.tutorialForRobots : text.tutorialForLorgo} title={text.tutorialButton}>?</button>
              </div>
              {savedGame && <button type="button" className="launch-button resume-button" onClick={() => {
                window.history.replaceState({}, "", window.location.pathname);
                setCombatEvents([]);
                setResourceEvents([]);
                setIncomeEvents([]);
                setPendingIncome({});
                setMovementEvents([]);
                setPulseEvents([]);
                setNotices([]);
                send({ type: "RESUME", state: savedGame });
              }}><span>{text.resume}</span><span>↗</span></button>}
              {storageError && <p role="alert">{text[storageError]}</p>}
            </div>
            {!isInstalled && <div className="install-area">
              <button type="button" className="install-button" onClick={installApp}>
                <span>⇩ {text.installApp}</span><span>↗</span>
              </button>
              {showInstallHelp && <p className="install-help" role="status">{text.installHelp}</p>}
            </div>}
          </div>
        </section>
        {tutorialOffer && <div className="modal-backdrop tutorial-offer-backdrop"><section className="result-modal" role="dialog" aria-modal="true" aria-labelledby="tutorial-offer-title">
          <img className="tutorial-offer-face" src={`game-art/world/face-${faction === "robots" ? "robot" : "lorgo"}.png`} alt="" />
          <h2 id="tutorial-offer-title">{text.tutorialOfferTitle}</h2>
          <p>{faction === "robots" ? text.tutorialForRobots : text.tutorialForLorgo}. {text.tutorialOfferText}</p>
          <button className="launch-button" type="button" onClick={() => startTutorial(faction)}><span>{text.tutorialYes}</span><span>↗</span></button>
          <button className="launch-button resume-button" type="button" onClick={() => startGame(true)}><span>{text.tutorialNo}</span><span>↗</span></button>
        </section></div>}
        <footer className="landing-footer"><span>{language === "ru" ? "Вдохновлено " : "Inspired by "}<a href="https://polytopia.io/" target="_blank" rel="noopener noreferrer">The Battle of Polytopia</a></span></footer>
      </main>
    );
  }

  return (
    <main className="game-screen">
      <header className="game-header">
        <div className="game-brand"><img className="brand-mark" src="./icon-512.png" alt="" /><span>Lorgoshock</span></div>
        <div className="turn-indicator"><i /> {text.turn} {game.turn} <span>·</span> {replaying ? text.opponentTurn : text.yourTurn}</div>
        <div className="header-right">
          <div className="wallet"><span>◈</span> {displayedTokens}T <small>(+{income} {text.tokens})</small></div>
          <SoundToggle on={soundOn} toggle={toggleSound} language={language} />
          <LanguageSwitch language={language} setLanguage={setLanguage} />
          <button type="button" className="leave-button" onClick={clearGame}>{text.leave} ↗</button>
        </div>
      </header>
      <div className="event-queue" aria-live="polite" aria-relevant="additions">
        {notices.slice(0, 2).map((notice) => <EventToast key={notice.id} notice={notice} language={language} dismiss={dismissNotice} />)}
      </div>
      {storageError && <div className="save-warning" role="alert">{text[storageError]}</div>}
      <section className="game-layout">
        <div className="map-column">
          {!game.tutorial && <label className="fog-toggle" title={text.revealMapHint}>
            <span>DEBUG · {text.revealMap}</span>
            <input type="checkbox" role="switch" checked={revealMap} onChange={(event) => setRevealMap(event.target.checked)} aria-label={text.revealMapHint} />
          </label>}
          {debugMenu && !game.tutorial && <ScenarioMenu language={language} start={startScenario} inGame />}
          {game.debugScenario && (() => {
            const scenario = SCENARIOS.find((entry) => entry.id === game.debugScenario);
            return scenario ? <div className="scenario-hint" role="note"><strong>DEBUG · {scenario.title[language]}</strong><span>{scenario.hint[language]}</span></div> : null;
          })()}
          <TutorialCoach game={game} language={language} disabled={replaying} onNext={() => send({ type: "TUTORIAL_NEXT" })} onExit={clearGame} />
          <MapView key={scenarioRun} game={game} selected={selectedUnit ? { x: selectedUnit.x, y: selectedUnit.y } : selectedPosition} selectedUnitId={selectedId} selectedCityId={resourceCity?.id ?? (!selectedUnit && inspectedBase?.owner === game.botFaction ? inspectedBase.id : null)} language={language} revealMap={revealMap} combatEvents={combatEvents} resourceEvents={resourceEvents} incomeEvents={incomeEvents} movementEvents={movementEvents} courierEvents={courierEvents} pulseEvents={pulseEvents} overlay={mapOverlay} focusTarget={focusTarget} onFocusArrived={focusArrived} onIncomeArrived={incomeArrived} onResourceArrived={resourceArrived} onAnimationsFinished={animationsFinished} onTileClick={selectTile} onSelectCoffee={(unitId) => { setSelectedCoffeeId(unitId); setSelectedId(null); setSelectedPosition(null); setSelectedCityId(null); setSelectedResource(null); setPanel(null); }} onCapture={openCapture} onCollectCoins={(unitId) => send({ type: "COLLECT_COINS", unitId })} onPromote={(unitId) => send({ type: "PROMOTE", unitId })} onUnitAction={(unitId, action) => send({ type: action, unitId })} />
          <div className="map-legend"><span><i className="legend-human" />{text.yourTeam}</span><span><i className="legend-enemy" />{text.rival}</span><span><i className="legend-neutral" />{text.neutral}</span><span><i className="legend-fog" />{text.fog}</span></div>
          <div className="map-tip">{text.tip}</div>
          {/* Context cards stack in one column above the action bar, so two at once never cover each other. */}
          <div className="context-stack">
          {resourceCity && <div className="context-actions" aria-label={text.train}>
            <div className="context-title">{resourceCity.name[language]} · {text.level} {resourceCity.rank} · {cityUnitCount}/{cityCapacity(resourceCity)} · {text.progress}: {resourceCity.rank < 4 ? `${resourceCity.progress}/${progressToNextRank(resourceCity.rank)}` : "MAX"}
              {cityRecruitLimitReached && <span> · {text.cityFull}</span>}
              {cityOccupied && <span> · {text.cityOccupied}</span>}
              {resourceCity.capture && <span> · {text.cityContested}</span>}
              {game.cables.some((cable) => cable.infected && cable.faction === resourceCity.owner && cable.baseIds.includes(resourceCity.id)) && <span className="income-cut"> · {text.incomeCut.replace("{p}", String(Math.round(incomeCut(game, resourceCity) * 100)))}</span>}
              {resourceCity.usb && <span className="income-cut"> · {text.usbEffect.replace("{n}", String(resourceCity.usb.turnsLeft))}</span>}
              {resourceCity.capacityCut && <span className="income-cut"> · {text.capacityEffect.replace("{n}", String(resourceCity.capacityCut.turnsLeft))}</span>}
              {(resourceCity.usb || resourceCity.capacityCut) && <span> · {text.effectRebootHint}</span>}
            </div>
            <div className="context-options">
              {availableRecruit.map((kind) => {
                const cost = hireCost(game, game.playerFaction, kind);
                const locked = lockReason(kind);
                return <button type="button" className={`context-option${locked ? " locked-option" : ""}${tut(`hire:${kind}`)}`} key={kind} aria-label={`${unitName(kind)} · ${locked ?? `${cost} ${text.tokens}`}`}
                  disabled={Boolean(locked) || displayedTokens < cost || cityRecruitLimitReached || cityOccupied || Boolean(resourceCity.capture)}
                  onClick={() => send({ type: "HIRE", baseId: resourceCity.id, kind })}>
                  <img src={unitPortraitPath({ kind, gender: "female" })} alt="" /><strong>{unitName(kind)}</strong><small>{locked ?? `${cost} T`}</small>
                </button>;
              })}
              {resourceCity.resourceRange === 3 && <button type="button" className="context-option" disabled={displayedTokens < 10}
                onClick={() => send({ type: "EXPAND_HARVEST_RANGE", baseId: resourceCity.id })}>
                <span>⬚</span><strong>5×5</strong><small>10 T</small>
              </button>}
            </div>
          </div>}
          {describedTile && !describedTile.poi && (describedTile.geese || describedTile.terrain !== "plain") && <div className="context-actions" aria-label={text.resource}>
            <div className="context-title">{text[describedTile.terrain === "forest" ? "forest" : describedTile.geese ? "geese" : describedTile.terrain]} {resourceCost(describedTile) !== null ? `· ${resourceCost(describedTile)} ${text.tokens} · +${resourceProgress(describedTile)} ${text.progress}` : `· ${describedTile.bridge ? text.builtBridge : text.gathered}`}
            </div>
            <div className="context-title">{text[`${describedTile.terrain === "forest" ? "forest" : describedTile.geese ? "geese" : describedTile.terrain}${game.playerFaction === "robots" ? "Robot" : "Human"}`]} {describedTile.terrain === "mountain" && text.mountainVision}</div>
            {resourceCost(describedTile) !== null && !findResourceCity(game, describedTile) && <div className="context-title">{text.expandForResource}</div>}
            {bridgeBase && !describedTile.bridge && <div className="context-title">{text.bridgeHint}</div>}
            <div className="context-options">{resourceTile && resourceBase && resourceCost(resourceTile) !== null && <button type="button" className={`context-option${tut("harvest")}`}
              disabled={!canHarvest(game, resourceBase, resourceTile) || displayedTokens < (resourceCost(resourceTile) ?? 0)}
              onClick={() => { send({ type: "HARVEST", baseId: resourceBase.id, x: resourceTile.x, y: resourceTile.y, reward: "progress" }); setSelectedResource(null); }}>
              <span className="resource-icon"><img src={`game-art/world/${resourceTile.terrain === "forest" ? "forest-complete" : resourceTile.geese ? "poi-geese" : resourceTile.terrain === "mountain" ? "mountain-complete" : "water-a"}.png`} alt="" /><span className="resource-price">{resourceCost(resourceTile)}T</span></span><strong>{text.resourceProgress}</strong><small>+{resourceProgress(resourceTile)}</small>
            </button>}
            {bridgeBase && bridgeAxis(game, bridgeBase, describedTile) && <button type="button" className={`context-option${tut("bridge")}`} disabled={displayedTokens < 5}
              onClick={() => { send({ type: "BUILD_BRIDGE", baseId: bridgeBase.id, x: describedTile.x, y: describedTile.y }); setSelectedResource(null); }}><span>◇</span><strong>{text.bridge}</strong><small>5 T</small></button>}
            </div>
          </div>}
          {selectedCaptureBase && selectedUnit && !selectedCapture && <div className="context-actions capture-status" role="status">
            <div className="context-title">{text.negotiations} · {Math.max(1, (selectedCaptureBase.capture?.readyTurn ?? game.turn + 1) - game.turn)} {text.turn.toLowerCase()}</div>
            <p>{text.negotiationsHint}</p>
          </div>}
          {selectedCapture && selectedUnit && <div className="context-actions capture-status capture-status-ready" role="status">
            <div className="context-title">{selectedUnit.moved || selectedUnit.attacked ? text.captureActionSpent : text.captureReady} · {text.captureZone.replace("{w}", String(Math.round(captureZone(game, selectedCapture).width * 100))).replace("{n}", String((selectedCapture.capture?.attempts ?? 0) + 1))}</div>
            <p>{selectedUnit.moved || selectedUnit.attacked ? text.captureActionSpentHint : text.captureReadyHint}</p>
            <div className="context-options"><button type="button" className={`context-option capture-action${selectedUnit.moved || selectedUnit.attacked ? "" : " ready"}${game.playerFaction === "robots" ? " robot-action" : ""}${tut("capture")}`}
              disabled={selectedUnit.moved || selectedUnit.attacked}
              onClick={() => openCapture(selectedCapture.id, selectedUnit.id)}>
              <span className="capture-action-icon" aria-hidden="true">{game.playerFaction === "robots" ? "−" : "✓"}</span>
              <strong>{game.playerFaction === "robots" ? text.layoff : text.acceptOffer}</strong>
              <span className="capture-action-arrow" aria-hidden="true">↗</span>
            </button></div>
          </div>}
          {selectedCoffee && <div className="context-actions" aria-label={text.coffee}>
            <div className="context-title">{text.coffee} · {game.playerFaction === "robots" ? text.robotCoffee : text.coffeeText}</div>
            <div className="context-options">
              <button type="button" className="context-option" disabled={coffeeUnit?.moved || coffeeUnit?.attacked} onClick={() => send({ type: "COFFEE", unitId: selectedCoffee.unitId, reward: "tokens" })}><span>◈</span><strong>{text.bonus}</strong><small>+8</small></button>
              <button type="button" className="context-option" disabled={coffeeUnit?.moved || coffeeUnit?.attacked} onClick={() => send({ type: "COFFEE", unitId: selectedCoffee.unitId, reward: "vision" })}><span>◎</span><strong>{game.playerFaction === "robots" ? text.wifi : text.balcony}</strong><small>{text.scouting}</small></button>
              <button type="button" className={`context-option${tut("coffee")}`} disabled={coffeeUnit?.moved || coffeeUnit?.attacked || coffeeUnit?.coffeeMovementBoost} onClick={() => send({ type: "COFFEE", unitId: selectedCoffee.unitId, reward: "movement" })}><span>↗</span><strong>{text.speed}</strong><small>×2 ∞</small></button>
              <button type="button" className="context-option" disabled={!coffeeUnit || coffeeUnit.moved || coffeeUnit.attacked || xpToPromote(coffeeUnit) === null} onClick={() => send({ type: "COFFEE", unitId: selectedCoffee.unitId, reward: "experience" })}><span>★</span><strong>{text.experience}</strong><small>{coffeeUnit && xpToPromote(coffeeUnit) === null ? text.topGrade : text.experienceSmall}</small></button>
            </div>
          </div>}
          {selectedCoins && selectedUnit && <div className="context-actions" aria-label={text.collectCoins}>
            <div className="context-options"><button type="button" className="context-option" disabled={selectedUnit.moved || selectedUnit.attacked}
              onClick={() => send({ type: "COLLECT_COINS", unitId: selectedCoins.unitId })}>
              <img src="game-art/world/blet-coins.png" alt="" /><strong>{text.collectCoins}</strong><small>+7</small>
            </button></div>
          </div>}
          {promotable && promotedKind && <div className="context-actions promote-status" role="status">
            <div className="context-title">{game.playerFaction === "robots" ? text.promoteReadyRobot : text.promoteReady} · {xpLabel(promotable)}</div>
            <p>{text.promoteHint}</p>
            <div className="context-options"><button type="button" className={`context-option promote-action${tut("promote")}`} onClick={() => send({ type: "PROMOTE", unitId: promotable.id })}>
              <img src={unitPortraitPath({ kind: promotedKind, gender: promotable.gender })} alt="" />
              <strong>{game.playerFaction === "robots" ? text.firmware : text.promote} → {unitName(promotedKind)}</strong>
              <small>+{UNIT_DEFINITIONS[promotedKind].maxHp - promotable.hp} · {text.hpTo} {UNIT_DEFINITIONS[promotedKind].maxHp}</small>
            </button></div>
          </div>}
          {selectedUnit && selectedUnit.faction === game.playerFaction && (selectedUnit.kind === "virus" || canReboot(game, selectedUnit) || securityLevel(game, game.playerFaction) > 0) && <div className="context-actions sabotage-status" role="status">
            {selectedUnit.kind === "virus" && <div className="context-title">{selectedUnit.revealed ? text.virusRevealed : text.virusHidden}</div>}
            {selectedUnit.kind === "virus" && selectedUnit.moved && !selectedUnit.attacked && cablesAt(game, selectedUnit).some((cable) => cable.faction !== selectedUnit.faction && !cable.infected) && <p>{text.infectWaiting}</p>}
            {securityLevel(game, game.playerFaction) > 0 && <div className="context-title">{(() => {
              const distance = nearestVirusDistance(game, selectedUnit);
              if (distance !== null) return text.virusDistance.replace("{n}", String(distance));
              if (securityLevel(game, game.playerFaction) >= 2) return text.noVirus;
              return virusWarning(game, selectedUnit) ? text.virusNear : text.noVirusNear;
            })()}</div>}
            <div className="context-options">
              {canInfect(game, selectedUnit) && <button type="button" className={`context-option sabotage-action ready${tut("infect")}`} onClick={() => send({ type: "INFECT", unitId: selectedUnit.id })}>
                <img src="game-art/world/icon-infect.png" alt="" /><strong>{text.infect}</strong><small>{text.infectHint.replace("{p}", String(Math.round(cableCut(game, game.playerFaction) * 100)))}</small>
              </button>}
              {canReboot(game, selectedUnit) && <button type="button" className={`context-option sabotage-action ready${tut("reboot")}`} onClick={() => send({ type: "REBOOT", unitId: selectedUnit.id })}>
                <img src="game-art/world/icon-reboot.png" alt="" />{(() => { const cityOnly = sabotagedCityAt(game, selectedUnit) && !cablesAt(game, selectedUnit).some((cable) => cable.faction === selectedUnit.faction && cable.infected);
                  return <><strong>{cityOnly ? text.rebootCity : text.reboot}</strong><small>{cityOnly ? text.rebootCityHint : text.rebootHint}</small></>; })()}
              </button>}
              {securityLevel(game, game.playerFaction) >= 3 && <button type="button" className={`context-option sabotage-action${tut("security")}`} disabled={!canSecurityCheck(game, selectedUnit)}
                onClick={() => send({ type: "SECURITY_CHECK", unitId: selectedUnit.id })}>
                <img src="game-art/world/icon-virus-warning.png" alt="" /><strong>{text.securityCheck}</strong><small>{canSecurityCheck(game, selectedUnit) ? text.securityHint : text.securitySpent}</small>
              </button>}
            </div>
          </div>}
          {selectedUnit && selectedUnit.faction === game.playerFaction && ((selectedUnit.stun && !courierUnit) || selectedUnit.kind === "chatbot" || strikeUnit) && <div className="context-actions social-status" role="status">
            {selectedUnit.stun === "stunned" && <div className="context-title stun-line">{text.stunnedLine}</div>}
            {selectedUnit.stun === "recovering" && <div className="context-title">{text.recoveringLine}</div>}
            {selectedUnit.kind === "chatbot" && selectedUnit.stun !== "stunned" && <p>{selectedUnit.attacked ? text.chatbotSpent
              : units.some((target) => canAttack(game, selectedUnit, target)) ? text.chatbotHint : text.chatbotNoTarget}</p>}
            {strikeUnit && strikeUnit.stun !== "stunned" && <>
              <div className="context-title">{(() => {
                if (strikeUnit.attacked) return text.strikeSpent;
                if (!pendingStrike) return `${text.strikeAim} ${text.strikeHint.replace("{c}", String(Math.round(effectiveAttack(game, strikeUnit))))}`;
                const hits = strikePreview(game, strikeUnit, pendingStrike);
                const xpWord = language === "ru" ? "опыт" : "XP";
                const list = hits.map((hit) => `${hit.unit.name[language]} −${hit.damage} HP${hit.xpLoss ? `, −1 ${xpWord}` : ""}`).join("; ");
                return `${hits.length ? text.strikeTargets.replace("{list}", list) : text.strikeFog} ${text.strikeConfirm}`;
              })()}</div>
            </>}
          </div>}
          {courierUnit && <div className="context-actions courier-status" role="status">
            {courierUnit.stun === "stunned" && <div className="context-title stun-line">{text.stunnedLine}</div>}
            {courierUnit.stun === "recovering" && <div className="context-title">{text.recoveringLine}</div>}
            {game.deliveries.filter((entry) => entry.unitId === courierUnit.id).map((entry) => <div className="context-title" key={entry.id}>{text.inTransit.replace("{item}", courierText.itemNames[entry.item])}</div>)}
            {courierUnit.item && <div className="context-title">{text.holding.replace("{item}", courierText.itemNames[courierUnit.item])}{throwMode ? ` · ${text.throwHint}` : ""}</div>}
            {roversNear(game, courierUnit.faction, courierUnit, game.playerFaction).length > 0 && (orderOpen || game.deliveries.some((entry) => entry.unitId === courierUnit.id)) && <p className="rover-warning">{text.roverWarning}</p>}
            <div className="context-options">
              {courierUnit.item && <button type="button" className={`context-option sabotage-action${throwMode ? " ready" : ""}${throwMode ? "" : tut("throw")}`} disabled={courierUnit.attacked || !throwTargets(game, courierUnit).length}
                aria-pressed={throwMode} onClick={() => { setThrowMode((value) => !value); setOrderOpen(false); }}>
                <img src={`game-art/world/${COURIER_ITEM_ART[courierUnit.item]}`} alt="" /><strong>{courierText.throwLabels[courierUnit.item]}</strong>
                <small>{courierUnit.attacked ? text.throwSpent : throwTargets(game, courierUnit).length ? courierText.itemEffects[courierUnit.item] : text.noThrowTarget}</small>
              </button>}
              <button type="button" className={`context-option sabotage-action${orderOpen ? "" : tut("order")}`} aria-expanded={orderOpen} onClick={() => { setOrderOpen((value) => !value); setThrowMode(false); }}>
                <img src="game-art/world/icon-courier.png" alt="" /><strong>{text.order}</strong><small>{text.orderTitle}</small>
              </button>
            </div>
            {orderOpen && <div className="context-options courier-options">
              {DELIVERY_ORDER.map((item) => {
                const locked = orderLock(item);
                return <button type="button" key={item} className={`context-option${locked ? " locked-option" : ""}${item === "icedCoffee" ? tut("order") : ""}`} disabled={Boolean(locked) || displayedTokens < DELIVERY_ITEMS[item].cost}
                  aria-label={`${courierText.itemNames[item]} · ${locked ?? `${DELIVERY_ITEMS[item].cost} ${text.tokens}`} · ${courierText.itemEffects[item]}`} title={courierText.itemEffects[item]}
                  onClick={() => { send({ type: "ORDER", unitId: courierUnit.id, item }); setOrderOpen(false); }}>
                  <img src={`game-art/world/${COURIER_ITEM_ART[item]}`} alt="" /><strong>{courierText.itemNames[item]}</strong><small>{locked ?? `${DELIVERY_ITEMS[item].cost} T`}</small>
                </button>;
              })}
            </div>}
          </div>}
          {!selectedUnit && !resourceCity && !selectedResource && inspectedTile && (inspectedTile.explored || revealMap) && (inspectedBase || (inspectedTile.poi && !inspectedTile.poiClaimed) || inspectedEnemy) && <div className="context-actions" aria-label={inspectedBase ? (inspectedBase.owner ? text.enemyCompany : text.startupTitle) : inspectedEnemy ? text.opponent : inspectedTile.poi === "treasury" ? text.treasureTitle : text.coffeeTitle}>
            {inspectedEnemy && <div className="context-title">{inspectedEnemy.name[language]} · {unitName(inspectedEnemy.kind)} · {inspectedEnemy.hp}/{UNIT_DEFINITIONS[inspectedEnemy.kind].maxHp} HP{inspectedEnemy.stun === "stunned" ? ` · ${text.stunnedShort}` : ""}</div>}
            {inspectedEnemy?.kind === "rover" && <div className="context-title">{text.roverZoneHint}</div>}
            {inspectedBase && <><div className="context-title">{inspectedBase.name[language]} · {inspectedBase.owner ? text.enemyCompany : text.startupTitle}</div>
              <div className="context-title">{inspectedBase.owner ? text.enemyCompanyDetail : text.startupDetail}</div>
              {(inspectedBase.usb || inspectedBase.capacityCut) && <div className="context-title income-cut">{[inspectedBase.usb && text.usbEffect.replace("{n}", String(inspectedBase.usb.turnsLeft)), inspectedBase.capacityCut && text.capacityEffect.replace("{n}", String(inspectedBase.capacityCut.turnsLeft))].filter(Boolean).join(" · ")}</div>}
              {inspectedBase.capture && <div className="capture-inspection">{inspectedBase.capture.readyTurn <= game.turn ? text.captureReadyHint : text.negotiationsHint}</div>}</>}
            {!inspectedBase && inspectedTile.poi && !inspectedTile.poiClaimed && <><div className="context-title">{inspectedTile.poi === "treasury" ? text.treasureTitle : text.coffeeTitle}</div><div className="context-title">{inspectedTile.poi === "treasury" ? text.treasureDetail : text.coffeeDetail}</div></>}
          </div>}
          </div>
          <div className="action-bar">
            <div className="selection-summary">
              {resourceCity ? <span className="action-hint">{text.cityResources}</span>
                : selectedUnit ? <><img className="selection-portrait" src={unitPortraitPath(selectedUnit)} alt="" /><span><strong>{selectedUnit.name[language]} · {unitName(selectedUnit.kind)}</strong><small>{selectedUnit.stun === "stunned" ? text.stunnedShort : hasUnitAction(game, selectedUnit) ? text.ready : text.spent} · {selectedUnit.hp}/{UNIT_DEFINITIONS[selectedUnit.kind].maxHp} HP · {text.attackStat} {Number(effectiveAttack(game, selectedUnit).toFixed(1))} · {xpLabel(selectedUnit)}</small></span></>
                : <span className="action-hint">{selectedPosition ? text.empty : text.tip}</span>}
            </div>
            {selectedUnit && <button type="button" className="action-button heal-action" disabled={selectedUnit.moved || selectedUnit.attacked || healingAmount(game, selectedUnit) <= 0}
              onClick={() => send({ type: "HEAL", unitId: selectedUnit.id })}>♡ {text.heal} · +{healingAmount(game, selectedUnit)} HP</button>}
            <button type="button" className={`action-button${tut("tech")}`} onClick={() => setPanel("tech")}>◎ {text.openTech}</button>
            <button type="button" className="action-button" onClick={() => setPanel("log")}>☰ {text.openLog}</button>
            <button type="button" className="action-button rules-game-button" onClick={() => setPanel("rules")} aria-label={text.rulesHint}>? <span className="rules-game-label">{text.rules}</span></button>
            <button type="button" className={`end-turn-button${idleUnits.length && !game.tutorial ? " units-pending" : " all-done"}${tut("end-turn")}`} disabled={game.status !== "running" || Boolean(game.pendingProgress?.length)}
              aria-label={idleUnits.length && !game.tutorial ? `${text.endTurn} · ${text.endConfirmText.replace("{n}", String(idleUnits.length))}` : undefined}
              onClick={() => { if (idleUnits.length && !game.tutorial) setEndConfirm(true); else send({ type: "END_TURN" }); }}>
              <span className="end-turn-label">{text.endTurn}</span><span className="end-turn-arrow" aria-hidden="true">→</span>
            </button>
          </div>
        </div>
      </section>
      {panel === "tech" && <div className="panel-backdrop" onClick={() => setPanel(null)}>
        <section className="game-popup tech-popup" role="dialog" aria-modal="true" aria-labelledby="tech-title" onClick={(event) => event.stopPropagation()}>
          <PopupHeader id="tech-title" title={text.openTech} subtitle={`${displayedTokens} ${text.tokens}`} close={() => setPanel(null)} />
          <TechnologyTree game={game} language={language} tokens={displayedTokens} onResearch={(branch) => send({ type: "RESEARCH", branch })} highlightBranch={tutorialBranch} />
        </section>
      </div>}
      {panel === "log" && <div className="panel-backdrop" onClick={() => setPanel(null)}>
        <section className="game-popup log-popup" role="dialog" aria-modal="true" aria-labelledby="log-title" onClick={(event) => event.stopPropagation()}>
          <PopupHeader id="log-title" title={text.openLog} subtitle={`${game.logs.length}`} close={() => setPanel(null)} />
          {game.logs.length ? <ol className="game-log">{game.logs.map((event) => <li key={event.id}>{event[language]}</li>)}</ol> : <p className="popup-hint">{text.emptyLog}</p>}
        </section>
      </div>}
      {panel === "rules" && <div className="panel-backdrop" onClick={() => setPanel(null)}>
        <section className="game-popup rules-popup" role="dialog" aria-modal="true" aria-labelledby="rules-title" onClick={(event) => event.stopPropagation()}>
          <div className="popup-header"><div><h2 id="rules-title">{text.rulesTitle}</h2><span>{text.rulesSubtitle}</span></div><button type="button" onClick={() => setPanel(null)} aria-label={text.close}>×</button></div>
          <RulesContent language={language} onClose={() => setPanel(null)} />
        </section>
      </div>}
      {endConfirm && game.status === "running" && <div className="modal-backdrop" onClick={() => setEndConfirm(false)}><section className="result-modal end-confirm" role="dialog" aria-modal="true" aria-labelledby="end-confirm-title" onClick={(event) => event.stopPropagation()}>
        <h2 id="end-confirm-title">{text.endConfirmTitle}</h2><p>{text.endConfirmText.replace("{n}", String(idleUnits.length))}</p>
        <button className="launch-button" type="button" autoFocus onClick={() => setEndConfirm(false)}><span>{text.endConfirmNo}</span><span>↩</span></button>
        <button className="launch-button resume-button" type="button" onClick={() => { setEndConfirm(false); send({ type: "END_TURN" }); }}><span>{text.endConfirmYes}</span><span>→</span></button>
      </section></div>}
      {welcome && game.status === "running" && <div className="modal-backdrop"><section className="result-modal" role="dialog" aria-modal="true" aria-labelledby="welcome-title"><h2 id="welcome-title">{text.welcomeTitle}</h2><p>{text.welcomeText}</p><button className="launch-button" type="button" onClick={() => setWelcome(false)}>{text.close} <span>↗</span></button></section></div>}
      {intro && !welcome && game.status === "running" && <div className="modal-backdrop"><section className="result-modal" role="dialog" aria-modal="true" aria-labelledby="intro-title"><h2 id="intro-title">{intro === "cables" ? text.cablesTitle : intro === "delivery" ? text.deliveryTitle : intro === "social" ? text.socialTitle : intro === "capture" ? text.captureTitle : text.introTitle}</h2><p>{intro === "cables" ? (game.playerFaction === "robots" ? text.cablesRobotText : text.cablesText) : intro === "delivery" ? (game.playerFaction === "robots" ? text.deliveryRobotText : text.deliveryText) : intro === "social" ? (game.playerFaction === "robots" ? text.socialRobotText : text.socialText) : intro === "capture" ? (game.playerFaction === "robots" ? text.captureRobotText : text.captureText) : game.playerFaction === "robots" ? text.introRobotText : text.introText}</p><button className="launch-button" type="button" onClick={() => setIntro(null)}>{text.gotIt} <span>↗</span></button></section></div>}
      {game.status !== "running" && !resultPending && game.tutorial && <div className="modal-backdrop"><section className="result-modal" role="dialog" aria-modal="true" aria-labelledby="result-title"><div className="coffee-cup">🎓</div><h2 id="result-title">{text.tutorialWonTitle}</h2><p>{text.tutorialWonText}</p><button className="launch-button" type="button" onClick={() => { const played = game.tutorial?.faction ?? faction; clearGame(); setFaction(played); setTimeout(() => startGame(true), 0); }}><span>{text.tutorialPlay}</span><span>↗</span></button><button className="launch-button resume-button" type="button" onClick={clearGame}><span>{text.leave}</span><span>↗</span></button></section></div>}
      {game.status !== "running" && !resultPending && !game.tutorial && <div className="modal-backdrop"><section className="result-modal" role="dialog" aria-modal="true" aria-labelledby="result-title"><div className="coffee-cup">{game.status === "won" ? "🏆" : "🤖"}</div><div className="eyebrow">{game.status === "won" ? text.statusWin : text.statusLost}</div><h2 id="result-title">{game.status === "won" ? text.won : text.lost}</h2><button className="launch-button" type="button" onClick={clearGame}>{text.next} <span>↗</span></button></section></div>}
      {captureGame && <CaptureMinigame attempt={captureGame} language={language}
        onStop={(stop) => send({ type: "CAPTURE", baseId: captureGame.baseId, unitId: captureGame.unitId, stop })}
        onClose={closeCapture} />}
      {error && <div className="error-toast" role="alert">{error}<button type="button" onClick={() => dispatch(setError(null))}>✕</button></div>}
      {replaying && <div className="ai-playback-block" role="status" aria-label={text.opponentTurn} />}
      <footer className="game-footer"><span>{neutralBases} {text.neutralCity.toUpperCase()} · {enemyBases} {text.opponent}</span></footer>
    </main>
  );
}

function EventToast({ notice, language, dismiss }: { notice: GameEvent; language: Language; dismiss: (id: number) => void }) {
  useEffect(() => {
    const timer = window.setTimeout(() => dismiss(notice.id), 3500);
    return () => window.clearTimeout(timer);
  }, [dismiss, notice.id]);
  return <div className="event-toast">{notice[language]}</div>;
}

/** Debug: start a ready-made scenario (src/game/scenarios.ts) to check one mechanic without playing a whole game. */
function ScenarioMenu({ language, start, inGame = false }: { language: "en" | "ru"; start: (id: ScenarioId) => void; inGame?: boolean }) {
  return <label className={`scenario-menu${inGame ? " in-game" : ""}`}>
    <span>DEBUG · {language === "ru" ? "Ситуация" : "Scenario"}</span>
    <select value="" onChange={(event) => { if (event.target.value) start(event.target.value as ScenarioId); }} aria-label={language === "ru" ? "Отладка: начать готовую ситуацию" : "Debug: start a ready-made scenario"}>
      <option value="">—</option>
      {SCENARIOS.map((scenario) => <option key={scenario.id} value={scenario.id}>{scenario.title[language]}</option>)}
    </select>
  </label>;
}

function SoundToggle({ on, toggle, language }: { on: boolean; toggle: () => void; language: Language }) {
  const ru = language === "ru";
  return <button type="button" className={`sound-toggle${on ? " active" : ""}`} aria-pressed={on} onClick={toggle}
    aria-label={ru ? (on ? "Звук включён" : "Звук выключен") : (on ? "Sound on" : "Sound off")}>
    <span aria-hidden="true">♪</span><b aria-hidden="true">{on ? (ru ? "ВКЛ" : "ON") : (ru ? "ВЫКЛ" : "OFF")}</b>
  </button>;
}

function LanguageSwitch({ language, setLanguage }: { language: Language; setLanguage: (language: Language) => void }) {
  return <div className="language-switch" role="group" aria-label="Language">
    <button type="button" className={language === "en" ? "active" : ""} onClick={() => setLanguage("en")}>EN</button>
    <button type="button" className={language === "ru" ? "active" : ""} onClick={() => setLanguage("ru")}>RU</button>
  </div>;
}

function PopupHeader({ id, title, subtitle, close }: { id: string; title: string; subtitle: string; close: () => void }) {
  return <div className="popup-header"><div><h2 id={id}>{title}</h2><span>{subtitle}</span></div><button type="button" onClick={close} aria-label="Close dialog">×</button></div>;
}

export default function GameShell() {
  const store = useMemo(() => makeStore(), []);
  return <Provider store={store}><GameApp /></Provider>;
}

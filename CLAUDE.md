@AGENTS.md

# Lorgoshock — инструкции для Claude

Пошаговая 4X-стратегия в браузере: Лоргошки против Роботов. Тон — лёгкая сатира над рынком найма («так и живём»), без оскорблений кого-либо. Игра должна быть сбалансирована и понятна на телефоне.

## Архитектура

- `src/game/rules.ts` — чистые правила (урон, дальность, доход, путь, туман, генерация карты `createGame`, `transferBase`, `logEvent`). Случайность только через `seededRandom(seed)` (или детерминированный хэш от seed, как в `names.ts`): никаких `Math.random()` и `Date.now()` в игровой логике.
- `src/game/engine.ts` — чистый движок: `applyCommand(state, command) → { ok, state, events } | { ok: false, error: { ru, en } }` (работает на копии) и `createSession(state)` (меняет состояние на месте, для ИИ и симулятора). Действует сторона `state.activeFaction`; `END_TURN` завершает её ход (ход игрока → ход бота → следующий ход). Неудачная команда ничего не меняет.
- `src/game/ai.ts` — ИИ: `playAiTurn(session, faction)` / `runAiTurn(state, faction)` возвращают **список команд**, ИИ играет за любую фракцию и видит только исследованное своей фракцией (туман: `isExplored`, карта бота — `state.botExplored`).
- `src/game/worker.ts` — тонкая обёртка Web Worker: `START`/`RESUME`, остальные команды — в движок; на `END_TURN` игрока прогоняет ход ИИ и его `END_TURN`. Протокол для UI: `STATE` / `ERROR` (`message` RU, `messageEn` EN).
- `src/game/invariants.ts` — `checkInvariants(state)`; `src/game/replay.ts` — `playReplay`; `src/game/sim.ts` — `playGame` (ИИ против ИИ); `src/game/report.ts` — отчёт баланса и пороги; `src/game/testing/` — `stateHash` и скриптовый «игрок» для золотых реплеев.
- `src/game/model.ts` — типы состояния, `UNIT_DEFINITIONS`, `UNIT_BY_TIER`/`GRADE_LINE`, `XP_TO_PROMOTE`, `GameCommand`; `src/game/technologies.ts` — названия, описания и реализованные уровни технологий (единый источник для дерева, журнала и правил); `src/game/save.ts` — схема сохранения (zod, `savedGameSchema`), ключ `SAVE_KEY = "lorgoshock-save-v3"`.
- `src/game/territory.ts` — территория компаний; `src/game/names.ts` — имена юнитов и компаний; `src/game/isometric.ts`, `buildings.ts`, `animation.ts` — геометрия и анимации для рендера.
- `src/state/store.ts` — Redux-стор UI; `src/components/` — React + PixiJS (`MapView.tsx` — карта, `GameShell.tsx` — интерфейс и связь с worker, `TechnologyTree.tsx` — окно технологий с описаниями уровней, `RulesContent.tsx` — правила в игре и на странице `/rules`).
- `app/` — Next.js App Router (`page.tsx`, `rules/page.tsx`, PWA-манифест); `npm run build` делает статический экспорт в `out/`, CI (`.github/workflows/pages.yml`) публикует его в GitHub Pages.
- `public/game-art/` — PNG-ассеты (`units/`, `world/`), привязка юнитов к картинкам в `src/game/unitArt.ts`.
- Тесты — рядом с кодом: `src/game/*.test.ts`. `worker.test.ts` подменяет `self` и шлёт команды в worker (`createWorker()` в начале файла). `harness.test.ts` — движок, инварианты, туман ИИ, мини-симуляция. `golden.test.ts` + `src/game/replays/golden-*.json` — золотые реплеи: если правила законно изменились, перегенерировать `UPDATE_GOLDEN=1 npm test` **осознанно** и сказать пользователю, что разошлось.

## Команды

- `npm test` — vitest (`vitest run`). На Windows vitest падает с «failed to find the current suite» (0 тестов), если рабочая папка начинается с маленькой буквы диска (`c:\…`, так бывает в Git Bash после `cd /c/...` и в VS Code). Запускать из `C:/…`: в Git Bash — `cd C:/Users/mcsim/git/lorgoshock && npm test`.
- `npm run typecheck` — TypeScript (`tsc --noEmit`)
- `npm run dev` — локальный запуск (`next dev --webpack`)
- `npm run build` — статическая сборка в `out/`
- `npm run sim -- --games 200 --size 8,16 --strict --out docs/balance/latest.md --compare docs/balance/baseline.json` — симулятор баланса (`scripts/sim.ts`, запускается через `tsx`; см. скилл `lorgoshock-test-harness`). Базовая линия — `docs/balance/baseline.md`/`.json`.

Хуки (`.claude/settings.json` → `.claude/hooks/check.mjs`): после правки `src/**`/`scripts/**` `.ts(x)` — `typecheck`, при остановке — `npm test`; ошибки возвращаются агенту.

## Источники правды

- `RULES.md` и правила внутри игры (`src/components/RulesContent.tsx` и описания уровней в `src/components/TechnologyTree.tsx`) описывают **только реализованное** поведение. Новую механику вносить туда в том же изменении, в котором она реализована, — не раньше.
- `docs/design/update-2-spec.md` — согласованная спецификация следующего большого обновления. Если реализация расходится со спецификацией — спросить пользователя, а не выбирать молча.
- `docs/harness.md` — что такое harness в этом проекте и план этапов.

## Обязательные правила

1. Все тексты для игрока — на двух языках, EN и RU (`logEvent(state, ru, en)` и т. п.).
2. Детерминизм: одинаковые seed + команды → одинаковое состояние. Не ломать это.
3. Изменение формата состояния → обновить zod-схему в `save.ts`. Пока у игры нет пользователей, совместимость старых сохранений не нужна: при несовместимой смене формата поменять `SAVE_KEY` и добавить старый ключ в `LEGACY_SAVE_KEYS` (он удаляется при запуске).
4. Новая механика должна поддерживаться ИИ противника (обеих фракций — игрок может играть за любую).

## Скиллы проекта (`.claude/skills/`)

Подключай соответствующий скилл, когда задача его касается:

| Скилл | Когда |
|---|---|
| `lorgoshock-art` | любые новые или изменённые картинки |
| `lorgoshock-mobile-ui` | любые изменения интерфейса и рендера |
| `lorgoshock-ux-humor` | любая новая фича, тексты, подсказки, лог |
| `lorgoshock-test-harness` | тесты, симулятор, баланс, проверка готовности |
| `lorgoshock-enemy-ai` | поведение ИИ противника |

## Определение «готово»

Фича готова, когда:
- `npm run typecheck` и `npm test` зелёные;
- есть тесты на новые правила и инварианты (скилл `lorgoshock-test-harness`);
- симулятор прогнан (`npm run sim -- --games 40 --size 8,16 --strict`): 0 нарушений инвариантов, 0 отклонённых команд ИИ, ИИ реально использует новую механику (видно в отчёте). Винрейт, ничьи и доля использования остальных юнитов и технологий до этапа 7 — **справочно**: коротко написать в итогах, что сдвинулось, но не чинить;
- ИИ умеет пользоваться механикой;
- пройден UX-чек-лист (скилл `lorgoshock-ux-humor`) и мобильный чек-лист (`lorgoshock-mobile-ui`);
- обновлены `RULES.md`, правила в игре и README, если поведение для игрока изменилось.

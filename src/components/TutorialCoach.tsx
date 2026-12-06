import type { GameState } from "../game/model";
import { currentTutorialStep, TUTORIALS } from "../game/tutorial";

type Language = "en" | "ru";

const TEXT = {
  en: { next: "Next", exit: "Exit tutorial", step: "Step", coach: { lorgoshki: "Team lead", robots: "Optimization dept." } },
  ru: { next: "Далее", exit: "Выйти из обучения", step: "Шаг", coach: { lorgoshki: "Тимлид", robots: "Отдел оптимизации" } },
} as const;

/**
 * The tutorial coach: a compact card at the top of the map with the current step's tip.
 * Info steps go on with "Next"; action steps wait for the highlighted action (anything else is refused with a hint).
 */
export default function TutorialCoach({ game, language, disabled, onNext, onExit }: {
  game: GameState;
  language: Language;
  /** The enemy turn is replaying: the tip waits. */
  disabled: boolean;
  onNext: () => void;
  onExit: () => void;
}) {
  const step = currentTutorialStep(game);
  if (!step || !game.tutorial || game.status !== "running") return null;
  const text = TEXT[language];
  const total = TUTORIALS[game.tutorial.faction].steps.length;
  return (
    <section className={`tutorial-coach tutorial-coach-${game.tutorial.faction}`} role="status" aria-live="polite">
      <img className="tutorial-coach-face" src={`game-art/world/face-${game.tutorial.faction === "robots" ? "robot" : "lorgo"}.png`} alt="" />
      <div className="tutorial-coach-body">
        <div className="tutorial-coach-meta"><strong>{text.coach[game.tutorial.faction]}</strong><span>{text.step} {game.tutorial.step + 1} / {total}</span></div>
        <p>{step.text[language]}</p>
        <div className="tutorial-coach-actions">
          {!step.expect && <button type="button" className="tutorial-next" disabled={disabled} onClick={onNext}>{text.next} →</button>}
          <button type="button" className="tutorial-exit" onClick={onExit}>{text.exit}</button>
        </div>
      </div>
    </section>
  );
}

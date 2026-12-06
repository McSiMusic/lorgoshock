import { playAiTurn } from "./ai";
import { createSession, emptyEvents, type EventIds } from "./engine";
import type { GameCommand, GameState } from "./model";
import { createGame } from "./rules";
import { savedGameSchema } from "./save";
import { createTutorialGame, playTutorialEnemyTurn } from "./tutorial";

/**
 * Thin Web Worker wrapper around the pure engine (`engine.ts`) and AI (`ai.ts`).
 * The player's END_TURN also plays the AI's turn and ends it, all within one message.
 */
let game: GameState | null = null;
const ids: EventIds = { combat: 0, income: 0, movement: 0 };

type WorkerContext = {
  onmessage: ((event: MessageEvent<GameCommand>) => void) | null;
  postMessage(message: object): void;
};
const context = self as unknown as WorkerContext;

context.onmessage = (event: MessageEvent<GameCommand>) => {
  const command = event.data;
  const events = emptyEvents();
  try {
    if (command.type === "START") {
      game = createGame(command.seed, command.size, command.faction);
    } else if (command.type === "START_TUTORIAL") {
      game = createTutorialGame(command.faction);
    } else if (command.type === "RESUME") {
      game = savedGameSchema.parse(command.state);
      events.resourceEvents.push(...(game.pendingProgress ?? []));
    } else if (game && (command.type === "RESOURCE_ARRIVED" || game.status === "running")) {
      const session = createSession(game, { recordBotActions: true, ids }, events);
      const result = session.exec(command);
      if (!result.ok) {
        context.postMessage({ type: "ERROR", message: result.error.ru, messageEn: result.error.en });
        return;
      }
      if (command.type === "END_TURN" && game.status === "running" && game.activeFaction === game.botFaction) {
        // The tutorial's enemy follows its script instead of the AI, so the coach's tips match the map.
        if (game.tutorial) playTutorialEnemyTurn(session);
        else playAiTurn(session, game.botFaction);
        if (game.status === "running") session.exec({ type: "END_TURN" });
      }
    }
    if (game) context.postMessage({ type: "STATE", state: game, ...events });
  } catch (error) {
    context.postMessage({
      type: "ERROR",
      message: error instanceof Error ? error.message : "Не удалось выполнить команду.",
    });
  }
};

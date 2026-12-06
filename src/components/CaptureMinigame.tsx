"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CAPTURE_BONUS_TOKENS, CAPTURE_ZONE_STEP, type Faction } from "../game/model";
import { isStopInZone } from "../game/rules";

type Localized = { ru: string; en: string };
type Language = "ru" | "en";

/** Everything the dialog needs, captured when it opens: the state update after the attempt must not redraw the scale. */
export type CaptureAttempt = {
  baseId: string;
  unitId: string;
  cityName: Localized;
  faction: Faction;
  attempt: number;
  zone: { start: number; width: number };
  /** The narrow gold strip at one edge of the green zone (+tokens); none in the tutorial. */
  bonus: { start: number; width: number } | null;
  extremes: { low: Localized; high: Localized };
};

const TEXT = {
  en: {
    lorgoTitle: "Sell yourself: {city}", robotTitle: "Layoff at {city}",
    hint: "Stop the pointer in the green zone: tap anywhere on the screen (or press Space).",
    bonusHint: "Gold strip at the edge: +{t} tokens. Bold, but not too bold.", bonusWin: "Right at the edge: +{t} tokens!",
    zone: "Zone {w}%", attempt: "attempt {n}", wider: "+{b}% for the earlier tries",
    start: "START", cancel: "Not now", tap: "TAP ANYWHERE!",
    lorgoWin: "Offer! You're hired.", robotWin: "Layoff approved. Efficiency +1.",
    lorgoLose: "\"We'll call you back.\"", robotLose: "Layoff postponed.", retry: "Try again next turn: the zone gets wider.",
  },
  ru: {
    lorgoTitle: "Продай себя: «{city}»", robotTitle: "Сокращение в «{city}»",
    hint: "Останови указатель в зелёной зоне: тапни в любом месте экрана (или нажми пробел).",
    bonusHint: "Золотая полоска у края: +{t} токена. Смело, но не слишком.", bonusWin: "Ровно на грани: +{t} токена!",
    zone: "Зона {w}%", attempt: "попытка {n}", wider: "+{b}% за прошлые попытки",
    start: "НАЧАТЬ", cancel: "Не сейчас", tap: "ТАПНИ КУДА УГОДНО!",
    lorgoWin: "Оффер! Тебя взяли.", robotWin: "Сокращение согласовано. Эффективность +1.",
    lorgoLose: "«Мы вам перезвоним».", robotLose: "Сокращение отложено.", retry: "Попробуй в следующий ход: зона станет шире.",
  },
} as const;

/** One pass from end to end; slower with reduced motion. Tuned so a 30% zone is caught about 2 times out of 3. */
const PASS_MS = 1100;
const REDUCED_PASS_MS = 1760;
const RESULT_MS = 1500;

/** Ping-pong position on the 0..1 scale. */
function pointerAt(elapsed: number, pass: number): number {
  const phase = (elapsed / pass) % 2;
  return phase <= 1 ? phase : 2 - phase;
}

type Props = {
  attempt: CaptureAttempt;
  language: Language;
  onStop: (stop: number) => void;
  onClose: () => void;
};

export default function CaptureMinigame({ attempt, language, onStop, onClose }: Props) {
  const text = TEXT[language];
  const [phase, setPhase] = useState<"ready" | "running" | "result">("ready");
  const [result, setResult] = useState<{ stop: number; success: boolean; bonus: boolean } | null>(null);
  const pointerRef = useRef<HTMLDivElement>(null);
  const startRef = useRef(0);
  const frameRef = useRef(0);
  const passRef = useRef(PASS_MS);
  const robots = attempt.faction === "robots";

  const place = useCallback((value: number) => {
    if (pointerRef.current) pointerRef.current.style.left = `${value * 100}%`;
  }, []);

  const start = useCallback(() => {
    passRef.current = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? REDUCED_PASS_MS : PASS_MS;
    startRef.current = performance.now();
    setPhase("running");
  }, []);

  const stop = useCallback(() => {
    if (phase !== "running") return;
    cancelAnimationFrame(frameRef.current);
    const value = Math.round(pointerAt(performance.now() - startRef.current, passRef.current) * 1000) / 1000;
    place(value);
    const success = isStopInZone(attempt.zone, value);
    setResult({ stop: value, success, bonus: success && attempt.bonus !== null && isStopInZone(attempt.bonus, value) });
    setPhase("result");
    onStop(value);
  }, [attempt.bonus, attempt.zone, onStop, phase, place]);

  // The pointer moves in an animation frame loop that writes the style directly: no React state per frame.
  useEffect(() => {
    if (phase !== "running") return;
    const tick = (now: number) => {
      place(pointerAt(now - startRef.current, passRef.current));
      frameRef.current = requestAnimationFrame(tick);
    };
    frameRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameRef.current);
  }, [phase, place]);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && phase === "ready") onClose();
      if (event.key !== " " && event.key !== "Enter") return;
      event.preventDefault();
      if (phase === "ready") start();
      else if (phase === "running") stop();
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [onClose, phase, start, stop]);

  useEffect(() => {
    if (phase !== "result") return;
    const timer = window.setTimeout(onClose, RESULT_MS);
    return () => window.clearTimeout(timer);
  }, [onClose, phase]);

  const title = (robots ? text.robotTitle : text.lorgoTitle).replace("{city}", attempt.cityName[language]);
  const width = Math.round(attempt.zone.width * 100);
  const bonus = Math.round((attempt.attempt - 1) * CAPTURE_ZONE_STEP * 100);
  const side = result && !result.success ? (result.stop < attempt.zone.start ? attempt.extremes.low : attempt.extremes.high) : null;

  return (
    <div className={`capture-game-layer${phase === "running" ? " running" : ""}`}
      onPointerDown={phase === "running" ? (event) => { event.preventDefault(); stop(); } : undefined}>
      <section className={`capture-game${robots ? " robot" : ""}${result ? (result.success ? " won" : " lost") : ""}`} role="dialog" aria-modal="true" aria-labelledby="capture-game-title">
        <h2 id="capture-game-title">{title}</h2>
        <p className="capture-game-meta">
          {text.zone.replace("{w}", String(width))} · {text.attempt.replace("{n}", String(attempt.attempt))}{bonus > 0 ? ` (${text.wider.replace("{b}", String(bonus))})` : ""}
        </p>
        <div className="capture-scale" aria-hidden="true">
          <div className="capture-zone" style={{ left: `${attempt.zone.start * 100}%`, width: `${attempt.zone.width * 100}%` }} />
          {attempt.bonus && <div className="capture-bonus" style={{ left: `${attempt.bonus.start * 100}%`, width: `${attempt.bonus.width * 100}%` }} />}
          <div className="capture-pointer" ref={pointerRef} style={{ left: "0%" }} />
        </div>
        <div className="capture-ends">
          <span>{attempt.extremes.low[language]}</span>
          <span>{attempt.extremes.high[language]}</span>
        </div>
        {phase === "ready" && <>
          <p className="capture-game-hint">{text.hint}{attempt.bonus ? ` ${text.bonusHint.replace("{t}", String(CAPTURE_BONUS_TOKENS))}` : ""}</p>
          <div className="capture-game-actions">
            <button type="button" className="capture-game-cancel" onClick={onClose}>{text.cancel}</button>
            <button type="button" className="launch-button capture-game-start" onClick={start} autoFocus>{text.start} <span>↗</span></button>
          </div>
        </>}
        {phase === "running" && <p className="capture-game-tap" role="status">{text.tap}</p>}
        {phase === "result" && result && <p className="capture-game-result" role="status">
          {result.success ? <>{robots ? text.robotWin : text.lorgoWin}{result.bonus && <> <strong>{text.bonusWin.replace("{t}", String(CAPTURE_BONUS_TOKENS))}</strong></>}</> : <>
            <strong>{robots ? text.robotLose : text.lorgoLose}</strong> {side?.[language]}. <span>{text.retry}</span>
          </>}
        </p>}
      </section>
    </div>
  );
}

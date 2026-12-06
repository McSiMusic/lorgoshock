import type { Faction } from "../game/model";
import type { SoundCue, SoundId } from "./cues";

/**
 * Sound effects on Web Audio. Robots are synthesized here (servos, beeps, modems); the Lorgoshki use CC0 samples
 * from SAMPLES when a file is listed for a cue, and a soft synthesized stand-in otherwise.
 * Off by default: the AudioContext is created only when the player turns sound on (a tap, which also unlocks iOS).
 * Stage 11 (music) plugs into the same context through `musicBus()`.
 */

export const SOUND_STORAGE_KEY = "lorgoshock-sound";

/**
 * CC0 samples (Kenney, see public/game-audio/CREDITS.md) by `<cue>:<faction>`, from public/game-audio/.
 * Missing entries, and files the browser cannot decode (Ogg on an old Safari), fall back to the synth.
 */
const SAMPLES: Partial<Record<`${SoundId}:${Faction}`, string>> = {
  "step:lorgoshki": "lorgo-step.ogg", // sneakers on office carpet
  "hit:lorgoshki": "lorgo-hit.ogg",
  "hire:lorgoshki": "lorgo-hire.ogg",
  "coins:lorgoshki": "lorgo-coins.ogg",
  "income:lorgoshki": "lorgo-income.ogg",
  "harvest:lorgoshki": "lorgo-harvest.ogg",
  "bridge:lorgoshki": "lorgo-bridge.ogg",
  "research:lorgoshki": "lorgo-research.ogg", // leafing through "How to pass the interview"
  "captureStart:lorgoshki": "lorgo-capture-start.ogg", // the door to the HR office
  "levelUp:lorgoshki": "lorgo-level-up.ogg",
  "captured:lorgoshki": "lorgo-captured.ogg", // the new office door shuts behind you
  "promote:lorgoshki": "lorgo-promote.ogg",
  "coffee:lorgoshki": "lorgo-coffee.ogg", // a mug on a saucer
  "heal:lorgoshki": "lorgo-heal.ogg", // a plaster and a hoodie
  "courierFail:lorgoshki": "lorgo-courier-fail.ogg",
  "step:robots": "robot-step.ogg", // metal feet
  "hit:robots": "robot-hit.ogg",
  "bridge:robots": "robot-bridge.ogg",
  "harvest:robots": "robot-harvest.ogg",
  "hire:robots": "robot-hire.ogg", // a unit switched on
  "research:robots": "robot-research.ogg",
  "levelUp:robots": "robot-level-up.ogg",
  "promote:robots": "robot-promote.ogg",
  "heal:robots": "robot-heal.ogg",
  "captureStart:robots": "robot-capture-start.ogg",
  "captured:robots": "robot-captured.ogg",
  "coins:robots": "robot-coins.ogg",
  "income:robots": "robot-income.ogg",
};

/** Library samples are mastered loud: they play a bit under the synth so the mix stays even. */
const SAMPLE_GAIN = 0.7;

let context: AudioContext | null = null;
let master: GainNode | null = null;
let effects: GainNode | null = null;
let music: GainNode | null = null;
let noiseBuffer: AudioBuffer | null = null;
let enabled = false;
const decoded = new Map<string, AudioBuffer | "loading" | "failed">();
const lastPlayed = new Map<string, number>();

export function isSoundEnabled(): boolean {
  return enabled;
}

/** Turn sound on or off. Call it from a tap handler: browsers only start audio after a user gesture. */
export function setSoundEnabled(on: boolean): void {
  enabled = on;
  if (!on) {
    void context?.suspend();
    return;
  }
  if (!context) {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    context = new Ctor();
    master = context.createGain();
    // Kept low: the game is played in long sessions, often next to other sounds.
    master.gain.value = 0.45;
    // A gentle limiter: many cues at once (a bot step with a strike and a death) must not clip.
    const limiter = context.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.ratio.value = 6;
    master.connect(limiter).connect(context.destination);
    effects = context.createGain();
    effects.connect(master);
    music = context.createGain();
    music.connect(master);
    for (const url of new Set(Object.values(SAMPLES))) void loadSample(url);
  }
  void context.resume();
}

/** The music bus for stage 11. */
export function musicBus(): GainNode | null {
  return music;
}

async function loadSample(url: string): Promise<void> {
  if (!context || decoded.has(url)) return;
  decoded.set(url, "loading");
  try {
    const response = await fetch(new URL(`game-audio/${url}`, window.location.href).href);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    decoded.set(url, await context.decodeAudioData(await response.arrayBuffer()));
  } catch {
    decoded.set(url, "failed");
  }
}

/**
 * Play cues. `quiet` is for the opponent's turn: its sounds are softer so the player's own stay in front.
 * Several cues of one action are spread out a little instead of landing on top of each other.
 */
export function playCues(cues: SoundCue[], options: { quiet?: boolean } = {}): void {
  if (!enabled || !context || !effects || context.state !== "running") return;
  const now = context.currentTime;
  cues.forEach((cue, index) => {
    const key = `${cue.id}:${cue.faction}`;
    // The same sound twice within a moment (a replay step and its follow-up) is heard once.
    if (now - (lastPlayed.get(key) ?? -1) < 0.09) return;
    lastPlayed.set(key, now);
    const out = context!.createGain();
    out.gain.value = options.quiet ? 0.5 : 1;
    out.connect(effects!);
    const at = now + 0.02 + index * 0.07;
    const sample = SAMPLES[key as keyof typeof SAMPLES];
    const buffer = sample ? decoded.get(sample) : undefined;
    if (buffer instanceof AudioBuffer) {
      const source = context!.createBufferSource();
      source.buffer = buffer;
      const level = context!.createGain();
      level.gain.value = SAMPLE_GAIN;
      source.connect(level).connect(out);
      source.start(at);
    } else {
      RECIPES[cue.id](new Synth(context!, out, at), cue.faction);
    }
  });
}

/** Building blocks for the recipes: an oscillator note with an envelope, and filtered noise. */
class Synth {
  constructor(readonly ctx: AudioContext, readonly out: AudioNode, readonly start: number) {}

  tone(o: { f: number; to?: number; dur: number; at?: number; type?: OscillatorType; vol?: number; attack?: number; vibrato?: number; filter?: number }): void {
    const t = this.start + (o.at ?? 0);
    const osc = this.ctx.createOscillator();
    osc.type = o.type ?? "sine";
    osc.frequency.setValueAtTime(o.f, t);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t + o.dur);
    if (o.vibrato) {
      const lfo = this.ctx.createOscillator();
      const depth = this.ctx.createGain();
      lfo.frequency.value = 6;
      depth.gain.value = o.vibrato;
      lfo.connect(depth).connect(osc.frequency);
      lfo.start(t);
      lfo.stop(t + o.dur + 0.05);
    }
    let node: AudioNode = osc;
    if (o.filter) {
      const filter = this.ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = o.filter;
      node = node.connect(filter);
    }
    node.connect(this.envelope(t, o.dur, o.vol ?? 0.25, o.attack ?? 0.005));
    osc.start(t);
    osc.stop(t + o.dur + 0.05);
  }

  noise(o: { dur: number; at?: number; vol?: number; type?: BiquadFilterType; f?: number; to?: number; q?: number; attack?: number }): void {
    const t = this.start + (o.at ?? 0);
    const source = this.ctx.createBufferSource();
    source.buffer = this.noiseBuffer();
    const filter = this.ctx.createBiquadFilter();
    filter.type = o.type ?? "bandpass";
    filter.frequency.setValueAtTime(o.f ?? 1000, t);
    if (o.to) filter.frequency.exponentialRampToValueAtTime(o.to, t + o.dur);
    filter.Q.value = o.q ?? 1;
    source.connect(filter).connect(this.envelope(t, o.dur, o.vol ?? 0.3, o.attack ?? 0.003));
    source.start(t, Math.random() * 1.5);
    source.stop(t + o.dur + 0.05);
  }

  /** A run of notes: [frequency, length in seconds] pairs played back to back. */
  melody(notes: Array<[number, number]>, o: { at?: number; type?: OscillatorType; vol?: number; filter?: number; gap?: number } = {}): void {
    let at = o.at ?? 0;
    for (const [f, dur] of notes) {
      if (f > 0) this.tone({ f, dur: dur * 0.92, at, type: o.type, vol: o.vol, filter: o.filter });
      at += dur + (o.gap ?? 0);
    }
  }

  private envelope(t: number, dur: number, vol: number, attack: number): GainNode {
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(vol, t + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    gain.connect(this.out);
    return gain;
  }

  private noiseBuffer(): AudioBuffer {
    if (!noiseBuffer) {
      noiseBuffer = this.ctx.createBuffer(1, this.ctx.sampleRate * 2, this.ctx.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
    }
    return noiseBuffer;
  }
}

// Notes (Hz) used by the jingles.
const C5 = 523, D5 = 587, E5 = 659, F5 = 698, G5 = 784, A5 = 880, B4 = 494, C6 = 1047, E6 = 1319, G4 = 392, A4 = 440;

type Recipe = (s: Synth, faction: Faction) => void;

const robot = (faction: Faction) => faction === "robots";

const RECIPES: Record<SoundId, Recipe> = {
  // Robots: a servo whirr with a clank. Lorgoshki: two soft sneaker steps.
  step: (s, f) => {
    if (robot(f)) {
      s.tone({ f: 170, to: 260, dur: 0.14, type: "sawtooth", vol: 0.07, filter: 900 });
      s.noise({ dur: 0.05, at: 0.13, vol: 0.12, type: "highpass", f: 3000 });
    } else {
      s.noise({ dur: 0.06, vol: 0.25, type: "lowpass", f: 380 });
      s.noise({ dur: 0.06, at: 0.13, vol: 0.2, type: "lowpass", f: 330 });
    }
  },
  // Robots: an electric zap. Lorgoshki: a cartoon "pouf" with a thud.
  hit: (s, f) => {
    if (robot(f)) {
      s.tone({ f: 1100, to: 110, dur: 0.18, type: "square", vol: 0.1 });
      s.noise({ dur: 0.12, vol: 0.18, type: "highpass", f: 2500 });
    } else {
      s.noise({ dur: 0.14, vol: 0.35, f: 1300, to: 400, q: 0.8 });
      s.tone({ f: 190, to: 70, dur: 0.16, vol: 0.3 });
    }
  },
  // A unit leaves the game. Robots power down; a Lorgosh exits with a slide whistle (off to a startup).
  fired: (s, f) => {
    if (robot(f)) {
      s.tone({ f: 420, to: 35, dur: 0.75, type: "sawtooth", vol: 0.09, filter: 1400 });
      s.noise({ dur: 0.04, at: 0.2, vol: 0.15, type: "highpass", f: 4000 });
      s.noise({ dur: 0.04, at: 0.42, vol: 0.1, type: "highpass", f: 4000 });
    } else {
      s.tone({ f: 1400, to: 260, dur: 0.6, type: "triangle", vol: 0.2, vibrato: 12 });
    }
  },
  coffeeSplash: (s) => {
    s.noise({ dur: 0.35, vol: 0.35, f: 2400, to: 600, q: 0.6 });
    s.tone({ f: 300, to: 120, dur: 0.12, vol: 0.2 });
  },
  // The chatbot's stun: a tinny "please hold" jingle down a phone line.
  holdMusic: (s) => {
    s.melody([[E5, 0.16], [G5, 0.16], [C6, 0.16], [G5, 0.16], [A5, 0.24], [F5, 0.16], [D5, 0.16], [G5, 0.32]],
      { type: "square", vol: 0.07, filter: 1800 });
    s.noise({ dur: 1.5, vol: 0.02, f: 1000, q: 0.5, attack: 0.1 });
  },
  // The Framework: a burst of installer clicks ("installing 1,400 packages"), then the strike.
  frameworkStrike: (s) => {
    for (let i = 0; i < 10; i += 1) s.tone({ f: 2600 + (i % 3) * 400, dur: 0.02, at: i * 0.045, type: "square", vol: 0.05 });
    s.noise({ dur: 0.6, at: 0.5, vol: 0.45, type: "lowpass", f: 900, to: 60 });
    s.tone({ f: 90, to: 38, dur: 0.5, at: 0.5, vol: 0.35 });
  },
  // Robots: a badge from a dot-matrix printer. Lorgoshki: the job-offer notification.
  hire: (s, f) => {
    if (robot(f)) {
      for (let i = 0; i < 7; i += 1) s.noise({ dur: 0.03, at: i * 0.05, vol: 0.18, f: 3200, q: 4 });
      s.tone({ f: 1500, dur: 0.15, at: 0.4, type: "square", vol: 0.07 });
    } else {
      s.tone({ f: E6, dur: 0.18, type: "triangle", vol: 0.2 });
      s.tone({ f: 1760, dur: 0.4, at: 0.12, type: "triangle", vol: 0.2 });
    }
  },
  // Robots: a firmware update. Lorgoshki: a happy arpeggio with a sparkle.
  promote: (s, f) => {
    if (robot(f)) {
      s.melody([[600, 0.09], [900, 0.09], [1350, 0.09], [0, 0.05], [1800, 0.3]], { type: "square", vol: 0.07 });
    } else {
      s.melody([[C5, 0.09], [E5, 0.09], [G5, 0.09], [C6, 0.35]], { type: "triangle", vol: 0.2 });
      s.noise({ dur: 0.3, at: 0.3, vol: 0.06, type: "highpass", f: 7000 });
    }
  },
  // A takeover begins. Robots: "hostile takeover initiated" two-tone. Lorgoshki: a hopeful "ta-da".
  captureStart: (s, f) => {
    if (robot(f)) s.melody([[880, 0.14], [660, 0.22]], { type: "square", vol: 0.08 });
    else s.melody([[G4, 0.1], [C5, 0.3]], { type: "triangle", vol: 0.22 });
  },
  // A company changes hands. Robots: the factory horn. Lorgoshki: open-space applause.
  captured: (s, f) => {
    if (robot(f)) {
      s.tone({ f: 110, dur: 1, type: "sawtooth", vol: 0.12, attack: 0.08, filter: 700, vibrato: 2 });
      s.tone({ f: 165, dur: 1, type: "sawtooth", vol: 0.1, attack: 0.08, filter: 700, vibrato: 2 });
    } else {
      for (let i = 0; i < 26; i += 1) s.noise({ dur: 0.05, at: (i * 0.37) % 1.2, vol: 0.12 + (i % 4) * 0.03, type: "highpass", f: 1800 + (i % 5) * 300 });
      s.melody([[C5, 0.12], [E5, 0.12], [G5, 0.3]], { at: 0.1, type: "triangle", vol: 0.12 });
    }
  },
  levelUp: (s, f) => {
    if (robot(f)) {
      for (let i = 0; i < 4; i += 1) s.noise({ dur: 0.03, at: i * 0.06, vol: 0.15, f: 1800, q: 3 });
      s.tone({ f: 1200, dur: 0.2, at: 0.26, type: "square", vol: 0.07 });
    } else {
      s.melody([[C5, 0.12], [E5, 0.12], [G5, 0.12], [E6, 0.3]], { type: "sine", vol: 0.22 });
    }
  },
  // Robots: compiling beeps. Lorgoshki: the light-bulb "aha!".
  research: (s, f) => {
    if (robot(f)) {
      [1200, 800, 1500, 950, 1300, 2000].forEach((freq, i) => s.tone({ f: freq, dur: 0.05, at: i * 0.07, type: "square", vol: 0.06 }));
    } else {
      s.tone({ f: 400, to: 900, dur: 0.15, type: "triangle", vol: 0.15 });
      s.tone({ f: 1568, dur: 0.6, at: 0.14, vol: 0.2 });
    }
  },
  // The virus infects a cable: the dial-up modem handshake.
  infect: (s) => {
    s.tone({ f: 1650, dur: 0.18, type: "sine", vol: 0.12 });
    s.tone({ f: 1850, dur: 0.18, at: 0.18, type: "sine", vol: 0.12 });
    s.noise({ dur: 0.5, at: 0.38, vol: 0.18, f: 2200, to: 900, q: 6 });
    s.tone({ f: 2400, to: 1200, dur: 0.4, at: 0.5, type: "sawtooth", vol: 0.04 });
    s.noise({ dur: 0.45, at: 0.9, vol: 0.14, f: 1200, to: 3200, q: 8 });
  },
  // The cable is rebooted: a calm start-up chime.
  reboot: (s) => s.melody([[C5, 0.12], [G5, 0.12], [E6, 0.12], [C6, 0.5]], { type: "sine", vol: 0.18 }),
  // A security check finds a hidden virus.
  alarm: (s) => s.melody([[950, 0.14], [700, 0.14], [950, 0.14], [700, 0.14]], { type: "sine", vol: 0.15 }),
  heal: (s, f) => {
    if (robot(f)) s.tone({ f: 300, to: 1200, dur: 0.45, type: "square", vol: 0.05, filter: 2500 });
    else s.melody([[E5, 0.1], [A5, 0.35]], { type: "sine", vol: 0.2 });
  },
  // A coffee break: a long slurp (Robots: an oil gulp).
  coffee: (s, f) => {
    if (robot(f)) [0, 0.12, 0.24].forEach((at) => s.tone({ f: 140, to: 320, dur: 0.1, at, vol: 0.2 }));
    else {
      s.noise({ dur: 0.5, vol: 0.2, f: 500, to: 2400, q: 3 });
      s.tone({ f: 260, to: 200, dur: 0.3, at: 0.55, type: "triangle", vol: 0.12, vibrato: 4 });
    }
  },
  coins: (s) => [2093, 2794, 3136].forEach((freq, i) => s.tone({ f: freq, dur: 0.25, at: i * 0.06, vol: 0.1 })),
  // A bridge: three hammer knocks.
  bridge: (s) => [0, 0.16, 0.32].forEach((at) => {
    s.noise({ dur: 0.07, at, vol: 0.3, type: "lowpass", f: 900 });
    s.tone({ f: 320, to: 260, dur: 0.07, at, vol: 0.15 });
  }),
  // Gathering a resource. Robots: a drill. Lorgoshki: an axe/pick chop.
  harvest: (s, f) => {
    if (robot(f)) s.tone({ f: 95, dur: 0.4, type: "sawtooth", vol: 0.1, filter: 1200, vibrato: 25 });
    else [0, 0.18].forEach((at) => s.noise({ dur: 0.08, at, vol: 0.3, f: 700, q: 1.5 }));
  },
  // Income at the start of a turn: a cash register.
  income: (s) => {
    s.noise({ dur: 0.05, vol: 0.2, f: 2500, q: 2 });
    s.tone({ f: 2637, dur: 0.5, at: 0.06, vol: 0.1 });
    s.tone({ f: 3520, dur: 0.6, at: 0.1, vol: 0.08 });
  },
  // A courier rings the bicycle bell; a failed delivery is a rover's honk.
  courier: (s) => [0, 0.16].forEach((at) => {
    s.tone({ f: 2100, dur: 0.4, at, vol: 0.12 });
    s.tone({ f: 5350, dur: 0.25, at, vol: 0.04 });
  }),
  courierFail: (s) => [0, 0.3].forEach((at) => {
    s.tone({ f: 220, dur: 0.22, at, type: "square", vol: 0.08, filter: 1500 });
    s.tone({ f: 277, dur: 0.22, at, type: "square", vol: 0.07, filter: 1500 });
  }),
  // Stepping into a flock of geese: honk honk.
  geese: (s) => [0, 0.22].forEach((at) => {
    s.tone({ f: 400, to: 330, dur: 0.16, at, type: "sawtooth", vol: 0.12, filter: 1400, vibrato: 18 });
    s.noise({ dur: 0.14, at, vol: 0.06, f: 1200, q: 4 });
  }),
  yourTurn: (s) => {
    s.noise({ dur: 0.04, vol: 0.2, type: "lowpass", f: 600 });
    s.noise({ dur: 0.04, at: 0.12, vol: 0.2, type: "lowpass", f: 600 });
    s.tone({ f: G5, dur: 0.3, at: 0.3, type: "triangle", vol: 0.15 });
  },
  victory: (s) => s.melody([[C5, 0.12], [E5, 0.12], [G5, 0.12], [C6, 0.24], [G5, 0.12], [C6, 0.6]], { type: "triangle", vol: 0.22 }),
  // The sad trombone of an ended career.
  defeat: (s) => {
    s.melody([[B4, 0.3], [A4 * 1.06, 0.3], [A4, 0.3]], { type: "sawtooth", vol: 0.12, filter: 1100 });
    s.tone({ f: 415, to: 380, dur: 1, at: 0.9, type: "sawtooth", vol: 0.12, filter: 1100, vibrato: 10 });
  },
};

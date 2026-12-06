import { AI_STRATEGIES, DELIVERY_ORDER, GRADE_LINE, UNIT_BY_TIER, UNIT_DEFINITIONS, type DeliveryItem, type Faction, type UnitKind } from "./model";
import { availableTechnologyLevels } from "./rules";
import { SNAPSHOT_TURNS, type GameResult } from "./sim";

const FACTIONS: Faction[] = ["lorgoshki", "robots"];
const TRACKED_ACTIONS = ["HARVEST", "HIRE", "CAPTURE", "HEAL", "COFFEE", "COLLECT_COINS", "RESEARCH", "PROMOTE", "BUILD_BRIDGE", "EXPAND_HARVEST_RANGE", "INFECT", "REBOOT", "SECURITY_CHECK", "ORDER", "THROW"] as const;
export const THRESHOLDS = { winrateMin: 45, winrateMax: 55, drawsMax: 5, usageMin: 20 } as const;
/** Balance checks (winrate, draws, usage) are informational until stage 7; only invariants and rejected commands gate. */
const INFORMATIONAL = " (informational until stage 7)";

export type SizeSummary = {
  games: number;
  wins: Record<Faction, number>;
  draws: number;
  /** Wins of the side that moves first ("player" seat). */
  firstSeatWins: number;
  winrate: Record<Faction, number>;
  drawRate: number;
  length: { median: number; p25: number; p75: number; min: number; max: number };
  snapshots: Partial<Record<(typeof SNAPSHOT_TURNS)[number], { games: number } & Record<Faction, { tokens: number; bases: number; units: number }>>>;
};

export type BalanceSummary = {
  params: Record<string, unknown>;
  games: number;
  sizes: Record<string, SizeSummary>;
  /** % of games in which the faction hired this unit at least once. */
  unitUsage: Partial<Record<UnitKind, number>>;
  /** Per promoted-to grade: % of games with at least one such promotion, and the average count per game. */
  promotions: Partial<Record<UnitKind, { games: number; perGame: number }>>;
  /** % of games in which the faction researched at least this level, keyed "faction branch.level". */
  techUsage: Record<string, number>;
  /** % of games in which the faction used this action at least once. */
  actionUsage: Record<Faction, Partial<Record<(typeof TRACKED_ACTIONS)[number], number>>>;
  damageByKind: Partial<Record<UnitKind, number>>;
  killsByKind: Partial<Record<UnitKind, number>>;
  /** Share of the side's income lost to infected cables (%), infections and spotted viruses per game. */
  sabotage: { incomeLost: Record<Faction, number>; infectionsPerGame: number; rebootsPerGame: number; revealedPerGame: number };
  deliveries?: { orderedPerGame: Partial<Record<DeliveryItem, number>>; failedShare: number; throwsPerGame: number };
  social?: { stunsPerGame: number; strikesPerGame: number; hitsPerStrike: number; xpLostPerGame: number; killsPerGame: number };
  captures?: Record<Faction, { attemptsPerGame: number; successShare: number; meanAttempt: number; bonusShare?: number }>;
  /** Per side and strategy: % of games opened with it, the winrate of those games, % of AI turns spent in it. */
  strategies?: Record<Faction, { byStrategy: Record<string, { start: number; startWinrate: number; turns: number }>; switchesPerGame: number; defenseEntriesPerGame: number; bridgesPerGame: number }>;
  rejected: number;
  violations: string[];
  ms: number;
  thresholds: Array<{ check: string; value: string; pass: boolean }>;
};

const percent = (part: number, total: number) => (total ? Math.round(part / total * 1000) / 10 : 0);
const average = (values: number[]) => (values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length * 10) / 10 : 0);
function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const index = (sorted.length - 1) * q;
  const low = Math.floor(index), high = Math.ceil(index);
  return Math.round((sorted[low] + (sorted[high] - sorted[low]) * (index - low)) * 10) / 10;
}

export function summarize(results: GameResult[], params: Record<string, unknown> = {}): BalanceSummary {
  const sizes: Record<string, SizeSummary> = {};
  for (const size of [...new Set(results.map((result) => result.size))].sort((a, b) => a - b)) {
    const games = results.filter((result) => result.size === size);
    const wins = { lorgoshki: 0, robots: 0 };
    for (const game of games) if (game.winner) wins[game.winner]++;
    const draws = games.filter((game) => !game.winner).length;
    const lengths = games.filter((game) => game.winner).map((game) => game.turns).sort((a, b) => a - b);
    const snapshots: SizeSummary["snapshots"] = {};
    for (const turn of SNAPSHOT_TURNS) {
      const reached = games.map((game) => game.snapshots[turn]).filter((entry) => entry !== undefined);
      if (!reached.length) continue;
      const entry = { games: reached.length } as NonNullable<SizeSummary["snapshots"][typeof turn]>;
      for (const faction of FACTIONS) {
        entry[faction] = {
          tokens: average(reached.map((snapshot) => snapshot[faction].tokens)),
          bases: average(reached.map((snapshot) => snapshot[faction].bases)),
          units: average(reached.map((snapshot) => snapshot[faction].units)),
        };
      }
      snapshots[turn] = entry;
    }
    sizes[size] = {
      games: games.length, wins, draws,
      firstSeatWins: games.filter((game) => game.winner === game.playerFaction).length,
      winrate: { lorgoshki: percent(wins.lorgoshki, games.length), robots: percent(wins.robots, games.length) },
      drawRate: percent(draws, games.length),
      length: { median: quantile(lengths, 0.5), p25: quantile(lengths, 0.25), p75: quantile(lengths, 0.75), min: lengths[0] ?? 0, max: lengths.at(-1) ?? 0 },
      snapshots,
    };
  }

  const unitUsage: BalanceSummary["unitUsage"] = {};
  for (const faction of FACTIONS) {
    for (const kind of UNIT_BY_TIER[faction]) unitUsage[kind] = percent(results.filter((result) => (result.hires[faction][kind] ?? 0) > 0).length, results.length);
  }
  const techUsage: Record<string, number> = {};
  for (const faction of FACTIONS) {
    for (const branch of [0, 1, 2]) {
      for (let level = 1; level <= availableTechnologyLevels(faction, branch); level++) {
        techUsage[`${faction} ${branch + 1}.${level}`] = percent(results.filter((result) => result.tech[faction][branch] >= level).length, results.length);
      }
    }
  }
  const actionUsage = { lorgoshki: {}, robots: {} } as BalanceSummary["actionUsage"];
  for (const faction of FACTIONS) {
    for (const action of TRACKED_ACTIONS) actionUsage[faction][action] = percent(results.filter((result) => (result.actions[faction][action] ?? 0) > 0).length, results.length);
  }
  const damageByKind: Partial<Record<UnitKind, number>> = {};
  const killsByKind: Partial<Record<UnitKind, number>> = {};
  for (const result of results) {
    for (const [kind, value] of Object.entries(result.damageByKind) as Array<[UnitKind, number]>) damageByKind[kind] = (damageByKind[kind] ?? 0) + value;
    for (const [kind, value] of Object.entries(result.killsByKind) as Array<[UnitKind, number]>) killsByKind[kind] = (killsByKind[kind] ?? 0) + value;
  }

  const promotions: BalanceSummary["promotions"] = {};
  for (const faction of FACTIONS) {
    for (const kind of GRADE_LINE[faction].slice(1)) {
      const counts = results.map((result) => result.promotions?.[kind] ?? 0);
      promotions[kind] = { games: percent(counts.filter((count) => count > 0).length, results.length), perGame: average(counts) };
    }
  }

  const summary: BalanceSummary = {
    params, games: results.length, sizes, unitUsage, promotions, techUsage, actionUsage, damageByKind, killsByKind,
    sabotage: {
      incomeLost: {
        lorgoshki: percent(results.reduce((sum, result) => sum + (result.sabotage?.incomeLost.lorgoshki ?? 0), 0), results.reduce((sum, result) => sum + (result.sabotage?.income.lorgoshki ?? 0), 0)),
        robots: percent(results.reduce((sum, result) => sum + (result.sabotage?.incomeLost.robots ?? 0), 0), results.reduce((sum, result) => sum + (result.sabotage?.income.robots ?? 0), 0)),
      },
      infectionsPerGame: average(results.map((result) => (result.actions.robots.INFECT ?? 0) + (result.actions.lorgoshki.INFECT ?? 0))),
      rebootsPerGame: average(results.map((result) => (result.actions.robots.REBOOT ?? 0) + (result.actions.lorgoshki.REBOOT ?? 0))),
      revealedPerGame: average(results.map((result) => result.sabotage?.virusesRevealed ?? 0)),
    },
    deliveries: {
      orderedPerGame: Object.fromEntries(DELIVERY_ORDER.map((item) => [item, average(results.map((result) => result.deliveries?.ordered[item] ?? 0))])),
      failedShare: percent(results.reduce((sum, result) => sum + (result.deliveries?.failed ?? 0), 0),
        results.reduce((sum, result) => sum + (result.deliveries?.failed ?? 0) + (result.deliveries?.delivered ?? 0), 0)),
      throwsPerGame: average(results.map((result) => result.actions.lorgoshki.THROW ?? 0)),
    },
    social: {
      stunsPerGame: average(results.map((result) => result.social?.stuns ?? 0)),
      strikesPerGame: average(results.map((result) => result.social?.strikes ?? 0)),
      hitsPerStrike: average([results.reduce((sum, result) => sum + (result.social?.hits ?? 0), 0)
        / Math.max(1, results.reduce((sum, result) => sum + (result.social?.strikes ?? 0), 0))]),
      xpLostPerGame: average(results.map((result) => result.social?.xpLost ?? 0)),
      killsPerGame: average(results.map((result) => result.social?.kills ?? 0)),
    },
    captures: Object.fromEntries((["lorgoshki", "robots"] as const).map((faction) => {
      const attempts = results.reduce((sum, result) => sum + (result.captures?.[faction].attempts ?? 0), 0);
      const successes = results.reduce((sum, result) => sum + (result.captures?.[faction].successes ?? 0), 0);
      const attemptSum = results.reduce((sum, result) => sum + (result.captures?.[faction].attemptSum ?? 0), 0);
      const bonuses = results.reduce((sum, result) => sum + (result.captures?.[faction].bonuses ?? 0), 0);
      return [faction, { attemptsPerGame: average(results.map((result) => result.captures?.[faction].attempts ?? 0)), successShare: percent(successes, attempts), meanAttempt: average([attemptSum / Math.max(1, successes)]), bonusShare: percent(bonuses, successes) }];
    })) as Record<Faction, { attemptsPerGame: number; successShare: number; meanAttempt: number; bonusShare?: number }>,
    strategies: Object.fromEntries(FACTIONS.map((faction) => {
      const tracks = results.map((result) => result.strategies?.[faction]).filter((track) => track !== undefined);
      const allTurns = tracks.reduce((sum, track) => sum + Object.values(track.turns).reduce((a, b) => a + (b ?? 0), 0), 0);
      const byStrategy = Object.fromEntries(AI_STRATEGIES[faction].map((strategy) => {
        const opened = results.filter((result) => result.strategies?.[faction].start === strategy);
        const turns = tracks.reduce((sum, track) => sum + (track.turns[strategy] ?? 0), 0);
        return [strategy, {
          start: percent(opened.length, results.length),
          startWinrate: percent(opened.filter((result) => result.winner === faction).length, opened.length),
          turns: percent(turns, allTurns),
        }];
      }));
      return [faction, {
        byStrategy,
        switchesPerGame: average(tracks.map((track) => track.switches)),
        defenseEntriesPerGame: average(tracks.map((track) => track.defenseEntries)),
        bridgesPerGame: average(results.map((result) => result.actions[faction].BUILD_BRIDGE ?? 0)),
      }];
    })) as NonNullable<BalanceSummary["strategies"]>,
    rejected: results.reduce((sum, result) => sum + result.rejected, 0),
    violations: results.flatMap((result) => result.violations),
    ms: Math.round(results.reduce((sum, result) => sum + result.ms, 0)),
    thresholds: [],
  };
  summary.thresholds = checkThresholds(summary);
  return summary;
}

export function checkThresholds(summary: BalanceSummary): BalanceSummary["thresholds"] {
  const checks: BalanceSummary["thresholds"] = [];
  for (const [size, entry] of Object.entries(summary.sizes)) {
    for (const faction of FACTIONS) {
      const value = entry.winrate[faction];
      checks.push({ check: `${size}×${size}: ${faction} winrate ${THRESHOLDS.winrateMin}–${THRESHOLDS.winrateMax}%${INFORMATIONAL}`, value: `${value}%`, pass: value >= THRESHOLDS.winrateMin && value <= THRESHOLDS.winrateMax });
    }
    checks.push({ check: `${size}×${size}: draws < ${THRESHOLDS.drawsMax}%${INFORMATIONAL}`, value: `${entry.drawRate}%`, pass: entry.drawRate < THRESHOLDS.drawsMax });
  }
  for (const [kind, value] of Object.entries(summary.unitUsage)) {
    checks.push({ check: `unit ${kind} hired in ≥ ${THRESHOLDS.usageMin}% of games${INFORMATIONAL}`, value: `${value}%`, pass: value >= THRESHOLDS.usageMin });
  }
  for (const [tech, value] of Object.entries(summary.techUsage)) {
    checks.push({ check: `tech ${tech} researched in ≥ ${THRESHOLDS.usageMin}% of games${INFORMATIONAL}`, value: `${value}%`, pass: value >= THRESHOLDS.usageMin });
  }
  checks.push({ check: "0 invariant violations", value: String(summary.violations.length), pass: summary.violations.length === 0 });
  checks.push({ check: "0 rejected AI commands", value: String(summary.rejected), pass: summary.rejected === 0 });
  return checks;
}

const signed = (value: number) => `${value > 0 ? "+" : ""}${Math.round(value * 10) / 10}`;

export function renderMarkdown(summary: BalanceSummary, previous?: BalanceSummary): string {
  const lines: string[] = [];
  const push = (...rows: string[]) => lines.push(...rows);
  push("# Lorgoshock balance report", "", `Generated by \`npm run sim\` · ${summary.games} games · ${(summary.ms / 1000).toFixed(1)} s of simulation`, "");
  push("Parameters: " + Object.entries(summary.params).map(([key, value]) => `\`${key}=${Array.isArray(value) ? value.join(",") : String(value)}\``).join(" "), "");
  push("Each seed is played twice with the factions swapped between the seats; both sides are AI and respect fog of war. Draw = turn limit reached.", "");

  push("## Win rates", "", "| Map | Games | Lorgoshki | Robots | Draws | First seat wins | Length median (p25–p75, min–max) |", "|---|---:|---:|---:|---:|---:|---|");
  for (const [size, entry] of Object.entries(summary.sizes)) {
    push(`| ${size}×${size} | ${entry.games} | ${entry.winrate.lorgoshki}% | ${entry.winrate.robots}% | ${entry.drawRate}% | ${percent(entry.firstSeatWins, entry.games)}% | ${entry.length.median} (${entry.length.p25}–${entry.length.p75}, ${entry.length.min}–${entry.length.max}) |`);
  }

  if (previous) {
    push("", "## Compared with the previous report", "", "| Map | Lorgoshki winrate | Draws | Median length |", "|---|---:|---:|---:|");
    for (const [size, entry] of Object.entries(summary.sizes)) {
      const old = previous.sizes[size];
      if (!old) { push(`| ${size}×${size} | new | new | new |`); continue; }
      push(`| ${size}×${size} | ${entry.winrate.lorgoshki}% (${signed(entry.winrate.lorgoshki - old.winrate.lorgoshki)}) | ${entry.drawRate}% (${signed(entry.drawRate - old.drawRate)}) | ${entry.length.median} (${signed(entry.length.median - old.length.median)}) |`);
    }
  }

  push("", "## Economy and army over time", "", "Averages over games that reached the turn: tokens / companies / units.", "", "| Map | Turn | Games | Lorgoshki | Robots |", "|---|---:|---:|---|---|");
  for (const [size, entry] of Object.entries(summary.sizes)) {
    for (const [turn, snapshot] of Object.entries(entry.snapshots)) {
      if (!snapshot) continue;
      const cell = (faction: Faction) => `${snapshot[faction].tokens} / ${snapshot[faction].bases} / ${snapshot[faction].units}`;
      push(`| ${size}×${size} | ${turn} | ${snapshot.games} | ${cell("lorgoshki")} | ${cell("robots")} |`);
    }
  }

  push("", "## Units", "", "| Unit | Faction | Hired in % of games | Damage dealt | Kills |", "|---|---|---:|---:|---:|");
  for (const faction of FACTIONS) {
    for (const kind of UNIT_BY_TIER[faction]) {
      push(`| ${kind} (${UNIT_DEFINITIONS[kind].name}) | ${faction} | ${summary.unitUsage[kind] ?? 0}% | ${summary.damageByKind[kind] ?? 0} | ${summary.killsByKind[kind] ?? 0} |`);
    }
  }

  push("", "## Promotions", "", "| Promoted to | % of games | Per game |", "|---|---:|---:|");
  for (const faction of FACTIONS) {
    for (const kind of GRADE_LINE[faction].slice(1)) {
      const entry = summary.promotions?.[kind];
      push(`| ${kind} (${UNIT_DEFINITIONS[kind].name}) | ${entry?.games ?? 0}% | ${entry?.perGame ?? 0} |`);
    }
  }

  push("", "## Mechanics used (% of games)", "", `| Action | Lorgoshki | Robots |`, "|---|---:|---:|");
  for (const action of TRACKED_ACTIONS) push(`| ${action} | ${summary.actionUsage.lorgoshki[action] ?? 0}% | ${summary.actionUsage.robots[action] ?? 0}% |`);
  push("", "Technologies (only implemented levels): " + Object.entries(summary.techUsage).map(([tech, value]) => `${tech} — ${value}%`).join("; ") + ".");

  push("", "## Cables and viruses", "",
    `Income lost to sabotage (infected cables, USB sticks): Lorgoshki ${summary.sabotage?.incomeLost.lorgoshki ?? 0}%, Robots ${summary.sabotage?.incomeLost.robots ?? 0}%.`,
    `Per game: infections ${summary.sabotage?.infectionsPerGame ?? 0}, reboots ${summary.sabotage?.rebootsPerGame ?? 0}, viruses spotted ${summary.sabotage?.revealedPerGame ?? 0}.`);

  push("", "## Courier deliveries", "",
    `Orders per game: ${DELIVERY_ORDER.map((item) => `${item} ${summary.deliveries?.orderedPerGame[item] ?? 0}`).join(", ")}.`,
    `Ruined by rovers: ${summary.deliveries?.failedShare ?? 0}% of arrivals. Throws per game: ${summary.deliveries?.throwsPerGame ?? 0}.`);
  push("", "## Social networks", "",
    `Chatbot stuns per game: ${summary.social?.stunsPerGame ?? 0}. Framework strikes per game: ${summary.social?.strikesPerGame ?? 0} `
      + `(${summary.social?.hitsPerStrike ?? 0} enemies hit per strike, ${summary.social?.killsPerGame ?? 0} kills, ${summary.social?.xpLostPerGame ?? 0} XP knocked off per game).`);

  push("", "## Takeovers (\"Sell yourself\")", "",
    ...(["lorgoshki", "robots"] as const).map((faction) => `${faction === "lorgoshki" ? "Lorgoshki" : "Robots"}: ${summary.captures?.[faction].attemptsPerGame ?? 0} attempts per game, `
      + `${summary.captures?.[faction].successShare ?? 0}% succeed, a takeover takes ${summary.captures?.[faction].meanAttempt ?? 0} attempts on average, `
      + `${summary.captures?.[faction].bonusShare ?? 0}% of takeovers hit the bonus strip.`));

  push("", "## AI strategies", "", "Opening = the strategy chosen on the first turn (seeded); its winrate counts only the games it opened. Time = share of the side's AI turns spent in it.", "",
    "| Faction | Strategy | Opened in % of games | Winrate when opened | Time in it |", "|---|---|---:|---:|---:|");
  for (const faction of FACTIONS) {
    const entry = summary.strategies?.[faction];
    for (const strategy of AI_STRATEGIES[faction]) {
      const row = entry?.byStrategy[strategy];
      push(`| ${faction} | ${strategy} | ${row?.start ?? 0}% | ${row?.start ? `${row.startWinrate}%` : "—"} | ${row?.turns ?? 0}% |`);
    }
  }
  push("", ...FACTIONS.map((faction) => `${faction === "lorgoshki" ? "Lorgoshki" : "Robots"}: ${summary.strategies?.[faction].switchesPerGame ?? 0} switches per game, `
    + `${summary.strategies?.[faction].defenseEntriesPerGame ?? 0} entries into Defense, ${summary.strategies?.[faction].bridgesPerGame ?? 0} bridges built.`));

  push("", "## Thresholds", "", "| Check | Value | |", "|---|---:|---|");
  for (const check of summary.thresholds) push(`| ${check.check} | ${check.value} | ${check.pass ? "✅" : "❌"} |`);

  push("", "## Invariant violations", "");
  if (!summary.violations.length) push("None.");
  else push(...summary.violations.slice(0, 50).map((violation) => `- ${violation}`));
  push(`\nRejected AI commands: ${summary.rejected}.`);
  return lines.join("\n") + "\n";
}

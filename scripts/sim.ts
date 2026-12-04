/**
 * Headless AI-vs-AI balance simulator.
 *
 *   npm run sim -- --games 200 --size 8,16,24 --seed-prefix base --strict --out docs/balance/latest.md [--compare docs/balance/baseline.json]
 *
 * --games        games per map size (each seed is played twice, factions swapped between seats; rounded up to even)
 * --size         comma-separated map sizes (8, 16, 24)
 * --seed-prefix  seeds are `<prefix>-<size>-<n>`
 * --max-turns    turn limit, then the game is a draw (default 150)
 * --strict       check invariants after every command (default: after every END_TURN)
 * --out          Markdown report path; a JSON summary is written next to it
 * --compare      previous JSON summary to diff against
 * Failing games (invariant violations or rejected AI commands) are saved as replays in src/game/replays/sim-failures/.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { MAP_SIZES } from "../src/game/model";
import { renderMarkdown, summarize, type BalanceSummary } from "../src/game/report";
import { playGame, type GameResult } from "../src/game/sim";

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const args: Record<string, string | boolean> = {};
  for (let index = 0; index < argv.length; index++) {
    const key = argv[index];
    if (!key.startsWith("--")) throw new Error(`Unexpected argument: ${key}`);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) args[key.slice(2)] = true;
    else { args[key.slice(2)] = next; index++; }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const games = Math.max(2, Number(args.games ?? 200));
const sizes = String(args.size ?? "8,16,24").split(",").map(Number);
const prefix = String(args["seed-prefix"] ?? "base");
const maxTurns = Number(args["max-turns"] ?? 150);
const strict = Boolean(args.strict);
const out = String(args.out ?? "docs/balance/latest.md");
for (const size of sizes) {
  if (!MAP_SIZES.some((supported) => supported === size)) throw new Error(`Unsupported map size ${size}; use ${MAP_SIZES.join(", ")}`);
}

const results: GameResult[] = [];
const failuresDir = join("src", "game", "replays", "sim-failures");
for (const size of sizes) {
  const seeds = Math.ceil(games / 2);
  const started = performance.now();
  for (let index = 0; index < seeds; index++) {
    for (const lorgoshkiSeat of ["player", "bot"] as const) {
      const seed = `${prefix}-${size}-${index}`;
      let result = playGame({ seed, size, lorgoshkiSeat, maxTurns, strict });
      if (result.violations.length || result.rejected) {
        result = playGame({ seed, size, lorgoshkiSeat, maxTurns, strict, record: true });
        mkdirSync(failuresDir, { recursive: true });
        writeFileSync(join(failuresDir, `${seed}-${lorgoshkiSeat}.json`), JSON.stringify(result.replay) + "\n");
        delete result.replay;
      }
      results.push(result);
    }
  }
  console.log(`${size}×${size}: ${seeds * 2} games in ${((performance.now() - started) / 1000).toFixed(1)} s`);
}

const summary = summarize(results, { games, size: sizes, "seed-prefix": prefix, "max-turns": maxTurns, strict });
const previous = typeof args.compare === "string" ? JSON.parse(readFileSync(args.compare, "utf8")) as BalanceSummary : undefined;
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, renderMarkdown(summary, previous));
writeFileSync(out.replace(/\.md$/, "") + ".json", JSON.stringify(summary, null, 2) + "\n");

for (const [size, entry] of Object.entries(summary.sizes)) {
  console.log(`${size}×${size}: Lorgoshki ${entry.winrate.lorgoshki}% · Robots ${entry.winrate.robots}% · draws ${entry.drawRate}% · median ${entry.length.median} turns`);
}
const failed = summary.thresholds.filter((check) => !check.pass);
console.log(`Thresholds: ${summary.thresholds.length - failed.length}/${summary.thresholds.length} pass. Violations: ${summary.violations.length}. Rejected AI commands: ${summary.rejected}.`);
console.log(`Report: ${out}`);
process.exitCode = summary.violations.length ? 1 : 0;

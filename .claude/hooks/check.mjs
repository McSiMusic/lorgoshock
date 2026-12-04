// Claude Code hook: fast feedback after edits.
//   node .claude/hooks/check.mjs typecheck   (PostToolUse on Edit|Write: only for files in src/ or scripts/)
//   node .claude/hooks/check.mjs test        (Stop: runs the test suite once)
// Exit code 2 sends the output back to Claude. Runs from the project root with an upper-case drive letter:
// on Windows vitest finds 0 tests when the working directory starts with "c:\".
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const mode = process.argv[2];
const upperDrive = (path) => path.replace(/^([a-z]):/, (_, drive) => `${drive.toUpperCase()}:`);
const root = upperDrive(resolve(process.env.CLAUDE_PROJECT_DIR ?? resolve(dirname(fileURLToPath(import.meta.url)), "..", "..")));

let input = {};
try {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (text) input = JSON.parse(text);
} catch {
  input = {};
}

function run(script) {
  const result = spawnSync(`npm run ${script} --silent`, { cwd: root, shell: true, encoding: "utf8", env: { ...process.env, FORCE_COLOR: "0" } });
  return { ok: result.status === 0, output: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim() };
}

if (mode === "typecheck") {
  const file = upperDrive(String(input.tool_input?.file_path ?? "")).replaceAll("\\", "/");
  const relative = file.startsWith(root.replaceAll("\\", "/") + "/") ? file.slice(root.length + 1) : file;
  if (!/^(src|scripts)\//.test(relative) || !/\.(ts|tsx)$/.test(relative)) process.exit(0);
  const { ok, output } = run("typecheck");
  if (!ok) {
    process.stderr.write(`npm run typecheck failed after editing ${relative}:\n${output.slice(-4000)}\n`);
    process.exit(2);
  }
  process.exit(0);
}

if (mode === "test") {
  // Do not block a second time in a row: Claude already saw the failure.
  if (input.stop_hook_active) process.exit(0);
  const { ok, output } = run("test");
  if (!ok || /no tests/i.test(output)) {
    process.stderr.write(`npm test failed:\n${output.slice(-4000)}\n`);
    process.exit(2);
  }
  process.exit(0);
}

process.stderr.write(`Unknown mode: ${mode}\n`);
process.exit(1);

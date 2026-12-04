import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/** GEMINI_API_KEY from the environment or .env.local. Never log the returned value. */
export function readGeminiKey(): string {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY.trim();
  const file = resolve(process.cwd(), ".env.local");
  if (existsSync(file)) {
    const match = readFileSync(file, "utf8").match(/^\s*GEMINI_API_KEY\s*=\s*["']?([^"'\r\n]+)["']?\s*$/m);
    if (match) return match[1].trim();
  }
  console.error("GEMINI_API_KEY is not set (environment or .env.local).");
  process.exit(1);
}

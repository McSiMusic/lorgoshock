// Lists Gemini models available to GEMINI_API_KEY that look like image generators.
// Read-only and free: it calls models.list. The key is read from the environment or .env.local
// and is never printed.
import { readGeminiKey } from "./gemini-key";

async function main(): Promise<void> {
const key = readGeminiKey();
const models: Array<{ name: string; displayName?: string; supportedGenerationMethods?: string[] }> = [];
let pageToken = "";
do {
  const url = `https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000${pageToken ? `&pageToken=${pageToken}` : ""}`;
  const response = await fetch(url, { headers: { "x-goog-api-key": key } });
  if (!response.ok) {
    console.error(`models.list failed: HTTP ${response.status} ${(await response.text()).slice(0, 300)}`);
    process.exit(1);
  }
  const page = await response.json() as { models?: typeof models; nextPageToken?: string };
  models.push(...(page.models ?? []));
  pageToken = page.nextPageToken ?? "";
} while (pageToken);

const image = models.filter((model) => /image|banana|imagen/i.test(`${model.name} ${model.displayName ?? ""}`));
console.log(`${models.length} models visible; image-capable candidates:`);
for (const model of image) console.log(`- ${model.name} (${model.displayName ?? ""}): ${(model.supportedGenerationMethods ?? []).join(", ")}`);
}

void main();

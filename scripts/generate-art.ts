// Art candidates: npm run art -- --batch stage-2 [--only id,id] [--variants 2] [--process-only] [--prompts]
// The generator draws on a flat magenta background; this script keys it out, trims, fits the subject into the
// canvas from the lorgoshock-art skill, compresses, and writes candidates plus a preview sheet to art-candidates/
// (git-ignored). Nothing is copied into public/game-art: that happens only after the author approves.
// The API key comes from GEMINI_API_KEY (environment or .env.local) and is never printed.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import sharp, { type OverlayOptions } from "sharp";
import { readGeminiKey } from "./gemini-key";

/** unit: full-body sprite, feet at the bottom; icon: centred badge; strip: a straight horizontal segment (cables), edge to edge. */
type Item = { id: string; file: string; kind: "unit" | "icon" | "strip"; prompt: string };
type Batch = { name: string; style: string; lorgo: string; items: Item[] };

const CANVAS = { unit: { width: 220, height: 340 }, icon: { width: 256, height: 256 }, strip: { width: 512, height: 64 } } as const;
const ASPECT = { unit: "2:3", icon: "1:1", strip: "16:9" } as const;
const MAX_BYTES = { unit: 150 * 1024, icon: 80 * 1024, strip: 60 * 1024 } as const;
const PADDING = 4;
const DEFAULT_MODEL = "gemini-nano-banana-2.1";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function generate(key: string, model: string, prompt: string, aspectRatio: string): Promise<Buffer> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const body = {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio } },
  };
  for (let attempt = 1; attempt <= 3; attempt++) {
    const response = await fetch(url, {
      method: "POST",
      headers: { "x-goog-api-key": key, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (response.ok) {
      const json = await response.json() as {
        candidates?: Array<{ finishReason?: string; content?: { parts?: Array<{ inlineData?: { data?: string }; inline_data?: { data?: string }; text?: string }> } }>;
      };
      const parts = json.candidates?.[0]?.content?.parts ?? [];
      const data = parts.map((part) => part.inlineData?.data ?? part.inline_data?.data).find(Boolean);
      if (data) return Buffer.from(data, "base64");
      throw new Error(`no image in response (finishReason ${json.candidates?.[0]?.finishReason ?? "?"}; text: ${parts.map((part) => part.text ?? "").join(" ").slice(0, 200)})`);
    }
    const full = await response.text();
    const text = full.slice(0, 400);
    if (response.status === 429 && /free_tier[^"]*limit: 0|limit: 0/.test(full)) {
      throw new Error("the key's project has no image quota on the free tier (limit 0): enable billing for it in Google AI Studio");
    }
    if (response.status !== 429 && response.status < 500) throw new Error(`HTTP ${response.status}: ${text}`);
    console.warn(`  HTTP ${response.status}, retry ${attempt}/3`);
    await new Promise((done) => setTimeout(done, 5000 * attempt));
  }
  throw new Error("gave up after 3 attempts");
}

/** Keys out the background (sampled from the corners), removes magenta fringe, returns RGBA raw pixels. */
async function keyOut(image: Buffer): Promise<{ data: Buffer; width: number; height: number }> {
  const { data, info } = await sharp(image).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const at = (x: number, y: number) => (y * width + x) * 4;
  const corners = [at(2, 2), at(width - 3, 2), at(2, height - 3), at(width - 3, height - 3)];
  const bg = [0, 1, 2].map((c) => corners.map((i) => data[i + c]).sort((a, b) => a - b)[1]);
  const inner = 60, outer = 140;
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
    const distance = Math.hypot(r - bg[0], g - bg[1], b - bg[2]);
    const alpha = distance <= inner ? 0 : distance >= outer ? 1 : (distance - inner) / (outer - inner);
    data[i + 3] = Math.round(data[i + 3] * alpha);
    // A shadow drawn on the magenta background is darker magenta: turn it into a translucent black shadow.
    // (The subject has no magenta by the prompt, so r ≈ b ≫ g means background.)
    if (alpha > 0 && Math.abs(r - b) < 60 && Math.min(r, b) - g > 50) {
      const darkness = 1 - Math.max(r, b) / Math.max(bg[0], bg[2], 1);
      data[i] = 0; data[i + 1] = 0; data[i + 2] = 0;
      data[i + 3] = Math.round(255 * Math.min(0.55, Math.max(0, darkness) * 0.9));
      continue;
    }
    // Despill: edge pixels tinted by the magenta background lose the excess red/blue over green.
    if (alpha < 1 && alpha > 0) {
      const spill = Math.min(r, b) - g;
      if (spill > 0) {
        data[i] = Math.max(0, r - spill);
        data[i + 2] = Math.max(0, b - spill);
      }
    }
  }
  dropSpecks({ data, width, height });
  cleanEdges({ data, width, height });
  return { data, width, height };
}

/**
 * Removes small detached opaque islands (a web UI watermark in a corner, stray noise) while keeping every
 * part of the subject that is at least 3% the size of its largest piece (a held laptop, a detached prop).
 */
function dropSpecks(pixels: { data: Buffer; width: number; height: number }): void {
  const { data, width, height } = pixels;
  const labels = new Int32Array(width * height).fill(-1);
  const sizes: number[] = [];
  const stack: number[] = [];
  for (let start = 0; start < width * height; start++) {
    if (labels[start] >= 0 || data[start * 4 + 3] <= 16) continue;
    const label = sizes.length;
    let size = 0;
    labels[start] = label;
    stack.push(start);
    while (stack.length) {
      const index = stack.pop()!;
      size++;
      const x = index % width, y = (index - x) / width;
      for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const next = ny * width + nx;
        if (labels[next] < 0 && data[next * 4 + 3] > 16) {
          labels[next] = label;
          stack.push(next);
        }
      }
    }
    sizes.push(size);
  }
  const largest = sizes.reduce((max, size) => Math.max(max, size), 0);
  for (let index = 0; index < width * height; index++) {
    const label = labels[index];
    if (label >= 0 && sizes[label] < largest * 0.03) data[index * 4 + 3] = 0;
  }
}

/**
 * Edge band (opaque pixels within 3 px of transparency): remove magenta spill (red/blue above green), and
 * soften the outermost pixel ring. JPEG sources blend the background into the outline, which shows as a purple halo.
 */
function cleanEdges(pixels: { data: Buffer; width: number; height: number }): void {
  const { data, width, height } = pixels;
  const band = 3;
  const transparent = (x: number, y: number) => x < 0 || y < 0 || x >= width || y >= height || data[(y * width + x) * 4 + 3] <= 16;
  const distance = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (transparent(x, y)) continue;
    let nearest = 0;
    for (let r = 1; r <= band && !nearest; r++) {
      if (transparent(x - r, y) || transparent(x + r, y) || transparent(x, y - r) || transparent(x, y + r)) nearest = r;
    }
    distance[y * width + x] = nearest;
  }
  for (let index = 0; index < width * height; index++) {
    const d = distance[index];
    if (!d) continue;
    const i = index * 4;
    const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
    const spill = Math.min(r, b) - g;
    if (spill > 0) {
      data[i] = Math.max(0, r - spill);
      data[i + 2] = Math.max(0, b - spill);
    }
    if (d === 1) data[i + 3] = Math.round(data[i + 3] * 0.6);
  }
}

function bounds(pixels: { data: Buffer; width: number; height: number }): { left: number; top: number; width: number; height: number } {
  let left = pixels.width, top = pixels.height, right = -1, bottom = -1;
  for (let y = 0; y < pixels.height; y++) for (let x = 0; x < pixels.width; x++) {
    if (pixels.data[(y * pixels.width + x) * 4 + 3] > 16) {
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < 0) throw new Error("nothing left after keying out the background");
  return { left, top, width: right - left + 1, height: bottom - top + 1 };
}

/** Trim, fit into the skill's canvas (units: feet at bottom centre; icons: centred), compress. */
async function finish(raw: Buffer, kind: Item["kind"]): Promise<Buffer> {
  const pixels = await keyOut(raw);
  const box = bounds(pixels);
  const canvas = CANVAS[kind];
  // A strip runs edge to edge (segments are stretched between tile centres in the game); the rest keeps a padding.
  const padX = kind === "strip" ? 0 : PADDING;
  const subject = await sharp(pixels.data, { raw: { width: pixels.width, height: pixels.height, channels: 4 } })
    .extract(box)
    .resize({ width: canvas.width - padX * 2, height: canvas.height - PADDING * 2, fit: "inside", kernel: "lanczos3" })
    .png()
    .toBuffer({ resolveWithObject: true });
  // A strip is cropped to the cable's own thickness: the game sets the thickness, transparent margins would only thin it.
  const size = kind === "strip" ? { width: canvas.width, height: subject.info.height + PADDING * 2 } : canvas;
  const left = Math.round((size.width - subject.info.width) / 2);
  const top = kind === "unit" ? size.height - PADDING - subject.info.height : Math.round((size.height - subject.info.height) / 2);
  return sharp({ create: { ...size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: subject.data, left, top }])
    .png({ compressionLevel: 9, palette: true, quality: 92, effort: 10 })
    .toBuffer();
}

/** A preview sheet: every candidate standing on a meadow tile, so the author can compare at a glance. */
async function sheet(entries: Array<{ label: string; png: Buffer; kind: Item["kind"] }>, out: string): Promise<void> {
  const cell = { width: 280, height: 420 };
  const columns = 6;
  const rows = Math.ceil(entries.length / columns);
  const tile = await sharp(resolve("public/game-art/world/meadow-a.png")).resize({ width: 256 }).png().toBuffer();
  const layers: OverlayOptions[] = [];
  const half = new Map<(typeof entries)[number], Buffer>();
  for (const entry of entries) if (entry.kind === "strip") half.set(entry, await sharp(entry.png).resize({ width: 256 }).png().toBuffer());
  entries.forEach((entry, index) => {
    const x = (index % columns) * cell.width;
    const y = Math.floor(index / columns) * cell.height;
    const canvas = CANVAS[entry.kind];
    if (entry.kind === "unit") layers.push({ input: tile, left: x + 12, top: y + 280 });
    if (entry.kind === "strip") {
      // Wider than a cell: preview at half size, over a meadow tile.
      layers.push({ input: tile, left: x + 12, top: y + 120 });
      layers.push({ input: half.get(entry)!, left: x + 12, top: y + 170 });
    } else {
      layers.push({ input: entry.png, left: x + Math.round((cell.width - canvas.width) / 2), top: y + (entry.kind === "unit" ? 344 - canvas.height : 60) });
    }
    const label = Buffer.from(`<svg width="${cell.width}" height="24"><text x="8" y="17" font-family="monospace" font-size="14" fill="#fff">${entry.label}</text></svg>`);
    layers.push({ input: label, left: x, top: y + cell.height - 28 });
  });
  await sharp({ create: { width: columns * cell.width, height: rows * cell.height, channels: 4, background: { r: 38, g: 44, b: 60, alpha: 1 } } })
    .composite(layers).png().toFile(out);
}

async function main(): Promise<void> {
  const batchName = arg("batch");
  if (!batchName) throw new Error("usage: npm run art -- --batch <name> [--only id,id] [--variants n]");
  const batch = JSON.parse(readFileSync(resolve(`docs/art/batches/${batchName}.json`), "utf8")) as Batch;
  const only = arg("only")?.split(",");
  const variants = Number(arg("variants") ?? 2);
  const model = process.env.GEMINI_IMAGE_MODEL ?? DEFAULT_MODEL;
  const outDir = resolve(`art-candidates/${batch.name}`);
  const rawDir = join(outDir, "raw");
  mkdirSync(rawDir, { recursive: true });
  const promptOf = (item: Item) => `${batch.style}\nSubject: ${item.prompt.replace("{lorgo}", batch.lorgo)}`;

  // --prompts: write the full prompts for manual generation in a web UI. No API calls.
  if (process.argv.includes("--prompts")) {
    const text = batch.items.map((item) => `### ${item.id} (aspect ${ASPECT[item.kind]})\n${promptOf(item)}\n`).join("\n");
    writeFileSync(join(outDir, "prompts.md"), text);
    console.log(`Prompts: ${join(outDir, "prompts.md")}`);
    return;
  }

  // --process-only: no API calls; processes raw/<id>-<n>.(png|jpg|jpeg|webp) produced elsewhere (e.g. a web UI).
  const processOnly = process.argv.includes("--process-only");
  const key = processOnly ? "" : readGeminiKey();
  console.log(processOnly ? `Batch ${batch.name}: processing ${rawDir}` : `Batch ${batch.name}: model ${model}, ${variants} variant(s) per item → ${outDir}`);
  const rawFiles = existsSync(rawDir) ? readdirSync(rawDir) : [];

  const previews: Array<{ label: string; png: Buffer; kind: Item["kind"] }> = [];
  const report: string[] = [];
  for (const item of batch.items.filter((entry) => !only || only.includes(entry.id))) {
    const pattern = new RegExp(`^${item.id}-\\d+\\.(png|jpe?g|webp)$`, "i");
    const fileNames = processOnly
      ? rawFiles.filter((file) => pattern.test(file))
      : Array.from({ length: variants }, (_, index) => `${item.id}-${index + 1}.png`);
    for (const fileName of fileNames) {
      const name = fileName.replace(/\.[a-z]+$/i, "");
      try {
        const raw = processOnly ? readFileSync(join(rawDir, fileName)) : await generate(key, model, promptOf(item), ASPECT[item.kind]);
        if (!processOnly) writeFileSync(join(rawDir, fileName), raw);
        const png = await finish(raw, item.kind);
        const file = join(outDir, `${name}.png`);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, png);
        const meta = await sharp(png).metadata();
        const ok = png.length <= MAX_BYTES[item.kind] && meta.hasAlpha === true;
        report.push(`${name}: ${meta.width}×${meta.height}, ${Math.round(png.length / 1024)} KB, alpha ${meta.hasAlpha} ${ok ? "OK" : "CHECK"} → ${item.file}`);
        console.log(`  ${report.at(-1)}`);
        previews.push({ label: name, png, kind: item.kind });
      } catch (error) {
        report.push(`${name}: FAILED ${(error as Error).message}`);
        console.error(`  ${report.at(-1)}`);
      }
    }
  }
  if (previews.length) await sheet(previews, join(outDir, "sheet.png"));
  writeFileSync(join(outDir, "report.txt"), report.join("\n") + "\n");
  console.log(`Done: ${previews.length} candidate(s). Preview: ${join(outDir, "sheet.png")}`);
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});

// Art candidates: npm run art -- --batch stage-2 [--only id,id] [--variants 2] [--process-only] [--prompts]
// Install approved ones: npm run art -- --batch stage-2 --install id=2,id=1 (copies art-candidates/<batch>/<id>-<n>.png
// into public/game-art/<item.file>; run it only after the author has picked).
// The generator draws on a flat magenta background; this script keys it out, trims, fits the subject into the
// canvas from the lorgoshock-art skill, compresses, and writes candidates plus a preview sheet to art-candidates/
// (git-ignored). Nothing is copied into public/game-art: that happens only after the author approves.
// The API key comes from GEMINI_API_KEY (environment or .env.local) and is never printed.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import sharp, { type OverlayOptions } from "sharp";
import { readGeminiKey } from "./gemini-key";

/**
 * unit: full-body sprite, feet at the bottom; icon: centred badge; strip: a straight horizontal segment (cables), edge to edge;
 * sprite: an object standing on the tile (building, forest, bridge, effect), base at the bottom;
 * tile: a seamless top-down texture turned into an exact 2:1 isometric diamond (no keying).
 * The canvas is the size of the file being replaced (the map fits sprites by proportion), unless `canvas` says otherwise.
 */
type Kind = "unit" | "icon" | "strip" | "sprite" | "tile";
/**
 * `scaleLike`: a raw of another item (e.g. "forest-complete-2", from the same chat and camera) whose scale this one
 * keeps instead of filling the canvas: stumps stay as small as the trees they replace.
 */
/**
 * Tiles only: `edgesLike` — the raw of the main variant (e.g. "meadow-a-1") whose edges this variant takes over, so
 * every pair of neighbours meets without a seam; `colorLike` — a raw whose average colour this one is pulled towards.
 */
type Item = {
  id: string; file: string; kind: Kind; prompt: string; canvas?: { width: number; height: number }; scaleLike?: string;
  edgesLike?: string; colorLike?: string;
};
/** `kindStyle`: extra prompt lines per kind (tiles have no background to key out, sprites stand on a tile...). */
/** `lorgo`, `robot`: shared descriptions, substituted for `{lorgo}` / `{robot}` in item prompts. */
type Batch = { name: string; style: string; lorgo?: string; robot?: string; kindStyle?: Partial<Record<Kind, string>>; items: Item[] };

const CANVAS: Record<Kind, { width: number; height: number }> = {
  unit: { width: 220, height: 340 }, icon: { width: 256, height: 256 }, strip: { width: 1536, height: 192 },
  sprite: { width: 512, height: 512 }, tile: { width: 256, height: 128 },
};
const MAX_BYTES: Record<Kind, number> = { unit: 150 * 1024, icon: 80 * 1024, strip: 400 * 1024, sprite: 300 * 1024, tile: 60 * 1024 };
/** Aspect ratios the image model accepts. */
const ASPECTS = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"] as const;

/** The canvas of an item: an explicit one, else the size of the file it replaces, else the kind's default. */
async function canvasOf(item: Item): Promise<{ width: number; height: number }> {
  if (item.canvas) return item.canvas;
  if (item.kind === "unit" || item.kind === "tile") return CANVAS[item.kind];
  const current = resolve("public/game-art", item.file);
  if (item.kind !== "strip" && existsSync(current)) {
    const meta = await sharp(current).metadata();
    if (meta.width && meta.height) return { width: meta.width, height: meta.height };
  }
  return CANVAS[item.kind];
}

/** The model's aspect ratio closest to the canvas (tiles are generated square, then turned into a diamond). */
function aspectOf(kind: Kind, canvas: { width: number; height: number }): string {
  if (kind === "tile") return "1:1";
  if (kind === "strip") return "16:9";
  const target = canvas.width / canvas.height;
  return ASPECTS.reduce((best, entry) => {
    const ratio = (value: string) => { const [w, h] = value.split(":").map(Number); return Math.abs(Math.log(w / h / target)); };
    return ratio(entry) < ratio(best) ? entry : best;
  }, ASPECTS[0] as string);
}

/**
 * Tile: the square texture is rotated 45° and squashed to 2:1, then masked to the diamond. The diamond's edges are the
 * square's edges, so a texture that tiles seamlessly as a square also meets its neighbours on the map without seams.
 */
const TILE_SIDE = 256;
type Rgb = Float32Array;

async function squareOf(raw: Buffer): Promise<Rgb> {
  const data = await sharp(raw).resize(TILE_SIDE, TILE_SIDE, { fit: "cover" }).removeAlpha().raw().toBuffer();
  return Float32Array.from(data);
}

/** Wrapped shift by half a side along one axis: the old borders meet in the middle, the middle becomes the border. */
function rollHalf(image: Rgb, axis: "x" | "y"): Rgb {
  const out = new Float32Array(image.length), n = TILE_SIDE, h = n / 2;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const sx = axis === "x" ? (x + h) % n : x, sy = axis === "y" ? (y + h) % n : y;
    for (let c = 0; c < 3; c++) out[(y * n + x) * 3 + c] = image[(sy * n + sx) * 3 + c];
  }
  return out;
}

/** 0 at the border, 1 from a quarter of the side inwards (smoothstep). */
function edgeWeight(distance: number): number {
  const t = Math.min(1, Math.max(0, distance / (TILE_SIDE * 0.25)));
  return t * t * (3 - 2 * t);
}

/**
 * Makes a texture tile seamlessly: along each axis it is cross-faded with its half-shifted copy, which is continuous
 * exactly where the original has its seam (the border). The second pass keeps what the first one fixed.
 */
function seamless(image: Rgb): Rgb {
  let result = image;
  for (const axis of ["x", "y"] as const) {
    const rolled = rollHalf(result, axis), out = new Float32Array(result.length), n = TILE_SIDE;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const p = axis === "x" ? x : y;
      const w = edgeWeight(Math.min(p, n - 1 - p));
      for (let c = 0; c < 3; c++) { const i = (y * n + x) * 3 + c; out[i] = result[i] * w + rolled[i] * (1 - w); }
    }
    result = out;
  }
  return result;
}

function averageColor(image: Rgb): [number, number, number] {
  const sum = [0, 0, 0];
  for (let i = 0; i < image.length; i += 3) for (let c = 0; c < 3; c++) sum[c] += image[i + c];
  return sum.map((value) => value / (image.length / 3)) as [number, number, number];
}

/** Pulls the average colour 80% of the way to the reference's: variants stay a little different, not a checkerboard. */
function pullColor(image: Rgb, reference: Rgb): Rgb {
  const own = averageColor(image), target = averageColor(reference);
  const gain = own.map((value, c) => (value + (target[c] - value) * 0.8) / Math.max(1, value));
  return image.map((value, i) => Math.min(255, value * gain[i % 3]));
}

/** The variant keeps its own middle but takes the main variant's border, so any two tiles meet without a seam. */
function takeEdges(image: Rgb, main: Rgb): Rgb {
  const out = new Float32Array(image.length), n = TILE_SIDE;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const w = edgeWeight(Math.min(x, y, n - 1 - x, n - 1 - y));
    for (let c = 0; c < 3; c++) { const i = (y * n + x) * 3 + c; out[i] = image[i] * w + main[i] * (1 - w); }
  }
  return out;
}

async function finishTile(raw: Buffer, refs: { edges?: Buffer; color?: Buffer } = {}): Promise<Buffer> {
  let image = await squareOf(raw);
  if (refs.color) image = pullColor(image, await squareOf(refs.color));
  image = seamless(image);
  if (refs.edges) image = takeEdges(image, seamless(await squareOf(refs.edges)));
  const square = await sharp(Buffer.from(Uint8ClampedArray.from(image)), { raw: { width: TILE_SIDE, height: TILE_SIDE, channels: 3 } }).png().toBuffer();
  // The texture is seamless now: rotate a 3×3 grid of it, so the diamond's edges (and the 1.5 px bleed past them) are
  // real texture, not the half-transparent rim a lone rotated square gets.
  const grid = await sharp({ create: { width: TILE_SIDE * 3, height: TILE_SIDE * 3, channels: 3, background: "#000" } })
    .composite([0, 1, 2].flatMap((row) => [0, 1, 2].map((column) => ({ input: square, left: column * TILE_SIDE, top: row * TILE_SIDE }))))
    .png().toBuffer();
  const rotated = await sharp(grid).rotate(45, { background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer({ resolveWithObject: true });
  const size = Math.round(TILE_SIDE * Math.SQRT2);
  const crop = { left: Math.floor((rotated.info.width - size) / 2), top: Math.floor((rotated.info.height - size) / 2), width: size, height: size };
  // The mask bleeds 1.5 px past the diamond: neighbouring tiles overlap a hair, so no see-through seam shows between them.
  const diamond = Buffer.from('<svg width="256" height="128"><polygon points="128,-1.5 259,64 128,129.5 -3,64" fill="#fff"/></svg>');
  return sharp(await sharp(rotated.data).extract(crop).resize(256, 128, { fit: "fill", kernel: "lanczos3" }).png().toBuffer())
    .composite([{ input: diamond, blend: "dest-in" }])
    .png({ compressionLevel: 9, palette: true, quality: 92, effort: 10 })
    .toBuffer();
}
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
    // A shadow drawn on the magenta background is darker magenta: drop it. The map draws one simple shadow under
    // every object itself, so pictures carry none (each generated shadow had its own direction and length).
    // (The subject has no magenta by the prompt, so r ≈ b ≫ g means background.)
    if (alpha > 0 && Math.abs(r - b) < 60 && Math.min(r, b) - g > 50) {
      data[i + 3] = 0;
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

/** Trim, fit into the canvas (units and sprites: base at bottom centre; icons: centred), compress. */
async function finish(raw: Buffer, kind: Kind, canvas: { width: number; height: number }, reference?: Buffer, tileRefs?: { edges?: Buffer; color?: Buffer }): Promise<Buffer> {
  if (kind === "tile") return finishTile(raw, tileRefs);
  const pixels = await keyOut(raw);
  const box = bounds(pixels);
  if (reference) {
    // Same scale as the reference subject (both raws resized to a common width first), then placed like the rest.
    const refPixels = await keyOut(reference);
    const refBox = bounds(refPixels);
    const padX = kind === "strip" ? 0 : PADDING;
    const fit = Math.min((canvas.width - padX * 2) / refBox.width, (canvas.height - PADDING * 2) / refBox.height) * (refPixels.width / pixels.width);
    // Never past the canvas (a flag on a summit may stick out over the reference).
    const scale = Math.min(fit, (canvas.width - padX * 2) / box.width, (canvas.height - PADDING * 2) / box.height);
    const subject = await sharp(pixels.data, { raw: { width: pixels.width, height: pixels.height, channels: 4 } })
      .extract(box)
      .resize({ width: Math.max(1, Math.round(box.width * scale)), height: Math.max(1, Math.round(box.height * scale)), fit: "fill", kernel: "lanczos3" })
      .png()
      .toBuffer({ resolveWithObject: true });
    const left = Math.round((canvas.width - subject.info.width) / 2);
    const top = canvas.height - PADDING - subject.info.height;
    return sharp({ create: { ...canvas, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: subject.data, left: Math.max(0, left), top: Math.max(0, top) }])
      .png({ compressionLevel: 9, palette: true, quality: 92, effort: 10 })
      .toBuffer();
  }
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
  const top = kind === "unit" || kind === "sprite" ? size.height - PADDING - subject.info.height : Math.round((size.height - subject.info.height) / 2);
  // Strips keep full colour: a palette bands the cable's gradients, and the map stretches and rotates it.
  return sharp({ create: { ...size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: subject.data, left, top }])
    .png(kind === "strip" ? { compressionLevel: 9, palette: false } : { compressionLevel: 9, palette: true, quality: 92, effort: 10 })
    .toBuffer();
}

/**
 * A preview sheet: units and sprites stand on a meadow tile, tiles are shown as a 2×2 patch (to check the seams),
 * icons and strips as they are. Every candidate is scaled into its cell.
 */
async function sheet(entries: Array<{ label: string; png: Buffer; kind: Kind }>, out: string): Promise<void> {
  const cell = { width: 280, height: 420 };
  const columns = 6;
  const rows = Math.ceil(entries.length / columns);
  const meadow = await sharp(resolve("public/game-art/world/meadow-a.png")).resize({ width: 256 }).png().toBuffer();
  const layers: OverlayOptions[] = [];
  for (const [index, entry] of entries.entries()) {
    const x = (index % columns) * cell.width;
    const y = Math.floor(index / columns) * cell.height;
    if (entry.kind === "tile") {
      const small = await sharp(entry.png).resize(128, 64).png().toBuffer();
      for (const [dx, dy] of [[64, 120], [0, 152], [128, 152], [64, 184]]) layers.push({ input: small, left: x + 12 + dx, top: y + dy });
    } else {
      const standing = entry.kind === "unit" || entry.kind === "sprite";
      if (standing) layers.push({ input: meadow, left: x + 12, top: y + 262 });
      const fitted = await sharp(entry.png).resize({ width: 256, height: standing ? 320 : 360, fit: "inside", withoutEnlargement: entry.kind !== "strip" }).png().toBuffer({ resolveWithObject: true });
      layers.push({ input: fitted.data, left: x + Math.round((cell.width - fitted.info.width) / 2), top: standing ? y + 326 - fitted.info.height : y + 30 });
    }
    const label = Buffer.from(`<svg width="${cell.width}" height="24"><text x="8" y="17" font-family="monospace" font-size="14" fill="#fff">${entry.label}</text></svg>`);
    layers.push({ input: label, left: x, top: y + cell.height - 28 });
  }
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
  const promptOf = (item: Item) => `${batch.style}\n${(batch.kindStyle?.[item.kind] ?? "")}\nSubject: ${item.prompt.replace("{lorgo}", batch.lorgo ?? "").replace("{robot}", batch.robot ?? "")}`;

  // --install id=n,...: copy the picked candidates over the game's files. No API calls.
  const install = arg("install");
  if (install) {
    for (const pick of install.split(",")) {
      const [id, variant] = pick.split("=");
      const item = batch.items.find((entry) => entry.id === id);
      const source = join(outDir, `${id}-${variant}.png`);
      if (!item || !existsSync(source)) throw new Error(`no candidate ${id}-${variant} in ${outDir}`);
      const target = resolve("public/game-art", item.file);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(source, target);
      console.log(`  ${id}-${variant} → public/game-art/${item.file}`);
    }
    return;
  }

  // --prompts: write the full prompts for manual generation in a web UI. No API calls.
  if (process.argv.includes("--prompts")) {
    const text = (await Promise.all(batch.items.map(async (item) => `### ${item.id} (aspect ${aspectOf(item.kind, await canvasOf(item))})\n${promptOf(item)}\n`))).join("\n");
    writeFileSync(join(outDir, "prompts.md"), text);
    console.log(`Prompts: ${join(outDir, "prompts.md")}`);
    return;
  }

  // --process-only: no API calls; processes raw/<id>-<n>.(png|jpg|jpeg|webp) produced elsewhere (e.g. a web UI).
  const processOnly = process.argv.includes("--process-only");
  const key = processOnly ? "" : readGeminiKey();
  console.log(processOnly ? `Batch ${batch.name}: processing ${rawDir}` : `Batch ${batch.name}: model ${model}, ${variants} variant(s) per item → ${outDir}`);
  const rawFiles = existsSync(rawDir) ? readdirSync(rawDir) : [];

  const previews: Array<{ label: string; png: Buffer; kind: Kind }> = [];
  const report: string[] = [];
  for (const item of batch.items.filter((entry) => !only || only.includes(entry.id))) {
    const canvas = await canvasOf(item);
    const pattern = new RegExp(`^${item.id}-\\d+\\.(png|jpe?g|webp)$`, "i");
    const fileNames = processOnly
      ? rawFiles.filter((file) => pattern.test(file))
      : Array.from({ length: variants }, (_, index) => `${item.id}-${index + 1}.png`);
    for (const fileName of fileNames) {
      const name = fileName.replace(/\.[a-z]+$/i, "");
      try {
        const raw = processOnly ? readFileSync(join(rawDir, fileName)) : await generate(key, model, promptOf(item), aspectOf(item.kind, canvas));
        if (!processOnly) writeFileSync(join(rawDir, fileName), raw);
        const referenceName = item.scaleLike && rawFiles.find((file) => file.replace(/\.[a-z]+$/i, "") === item.scaleLike);
        const rawOf = (name?: string) => {
          const file = name && rawFiles.find((entry) => entry.replace(/\.[a-z]+$/i, "") === name);
          return file ? readFileSync(join(rawDir, file)) : undefined;
        };
        const png = await finish(raw, item.kind, canvas, referenceName ? readFileSync(join(rawDir, referenceName)) : undefined,
          { edges: rawOf(item.edgesLike), color: rawOf(item.colorLike) });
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

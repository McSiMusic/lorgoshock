/**
 * Removes the shadows baked into the art: `npm run art:strip-shadows [files…]` (default: every PNG in
 * public/game-art/world and public/game-art/units). The art pipeline used to turn the generator's shadow into
 * translucent pure black; each picture got its own direction and length, and wide ones fell off the map. The map
 * now draws one simple shadow under every object itself, so the pictures carry none.
 *
 * A shadow pixel is pure black and translucent. Its soft rim (near-black, translucent) goes too when it touches one.
 */
import { readdirSync } from "node:fs";
import sharp from "sharp";

const SHADOW_MAX_ALPHA = 141; // 0.55 × 255, the pipeline's darkest shadow

export function stripShadow(data: Buffer, width: number, height: number): number {
  const removed = new Uint8Array(width * height);
  let count = 0;
  for (let p = 0; p < width * height; p++) {
    const i = p * 4;
    if (data[i + 3] > 0 && data[i + 3] <= SHADOW_MAX_ALPHA && data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 0) {
      data[i + 3] = 0;
      removed[p] = 1;
      count++;
    }
  }
  // Two passes over the rim: near-black translucent pixels next to a removed one.
  for (let pass = 0; pass < 2; pass++) {
    const next = removed.slice();
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = y * width + x, i = p * 4;
        if (removed[p] || data[i + 3] === 0 || data[i + 3] > SHADOW_MAX_ALPHA || data[i] > 24 || data[i + 1] > 24 || data[i + 2] > 24) continue;
        let touches = false;
        for (let dy = -1; dy <= 1 && !touches; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx, ny = y + dy;
            if (nx >= 0 && ny >= 0 && nx < width && ny < height && removed[ny * width + nx]) { touches = true; break; }
          }
        }
        if (touches) { data[i + 3] = 0; next[p] = 1; count++; }
      }
    }
    removed.set(next);
  }
  return count;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const files = args.length ? args : ["world", "units"].flatMap((folder) =>
    readdirSync(`public/game-art/${folder}`).filter((name) => name.endsWith(".png")).map((name) => `public/game-art/${folder}/${name}`));
  for (const file of files) {
    const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const count = stripShadow(data, info.width, info.height);
    if (!count) continue;
    await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
      .png({ compressionLevel: 9, palette: true, quality: 92, effort: 10 }).toFile(`${file}.tmp`);
    const { renameSync } = await import("node:fs");
    renameSync(`${file}.tmp`, file);
    console.log(`${file}: ${count} shadow pixels removed`);
  }
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("scripts/strip-shadows.ts")) void main();

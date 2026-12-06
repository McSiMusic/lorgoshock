/**
 * Does building art stand on its tile? `npm run art:check` renders every building on a meadow tile exactly as the
 * map places it (BUILDING_FOOTPRINTS + buildingLayout from src/game/buildings.ts) with the tile diamond outlined,
 * into art-candidates/anchors/sheet.png, and prints a measured footprint for each PNG as a hint.
 * Look at the sheet: the base of each building must sit on the outlined diamond, centred. If not, take the measured
 * footprint (or measure by hand in the PNG) into BUILDING_FOOTPRINTS and run the check again.
 */
import { mkdirSync } from "node:fs";
import sharp, { type OverlayOptions } from "sharp";
import { BUILDING_FOOTPRINTS, buildingLayout } from "../src/game/buildings";
import { ANCHOR_TOLERANCE, BUILDING_FILES, footprintError, measureFootprint } from "../src/game/artAnchors";

// The isometric grid's tileWidth/tileHeight are HALF the diamond (tile centres are one tileWidth apart).
const HALF_W = 192, HALF_H = 96, TILE_W = HALF_W * 2, TILE_H = HALF_H * 2, CELL_W = 560, CELL_H = 1150, COLUMNS = 4;

const diamondSvg = (cx: number, cy: number, stroke: string, width: number) => Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${CELL_W}" height="${CELL_H}"><polygon points="${cx},${cy - TILE_H / 2} ${cx + TILE_W / 2},${cy} ${cx},${cy + TILE_H / 2} ${cx - TILE_W / 2},${cy}" fill="none" stroke="${stroke}" stroke-width="${width}"/><circle cx="${cx}" cy="${cy}" r="4" fill="${stroke}"/></svg>`);

const labelSvg = (text: string, color: string) => Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${CELL_W}" height="40"><text x="12" y="28" font-family="monospace" font-size="20" fill="${color}">${text}</text></svg>`);

async function main(): Promise<void> {
  mkdirSync("art-candidates/anchors", { recursive: true });
  const meadow = await sharp("public/game-art/world/meadow-a.png").resize(TILE_W, TILE_H).toBuffer();
  const cells: OverlayOptions[] = [];
  let index = 0;
  for (const [kind, file] of Object.entries(BUILDING_FILES) as Array<[keyof typeof BUILDING_FILES, string]>) {
    const path = `public/game-art/world/${file}`;
    const { data, info } = await sharp(path).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const stored = BUILDING_FOOTPRINTS[kind];
    const measured = measureFootprint(data, info.width, info.height);
    const error = footprintError(stored, measured, info.width);
    const suspicious = error.center > ANCHOR_TOLERANCE || error.base > ANCHOR_TOLERANCE;
    console.log(`${suspicious ? "check" : "ok   "} ${kind.padEnd(7)} ${file.padEnd(18)} measured vs stored: centre ${(error.center * 100).toFixed(1)}%, base ${(error.base * 100).toFixed(1)}%`
      + (suspicious ? `\n        stored   ${JSON.stringify(stored)}\n        measured ${JSON.stringify(measured)}` : ""));

    // Place it as MapView does: anchor at the tile centre, scaled by buildingLayout.
    const layout = buildingLayout(kind, info, HALF_W, HALF_H);
    const w = Math.round(info.width * layout.scale), h = Math.round(info.height * layout.scale);
    const cx = CELL_W / 2, cy = CELL_H - 130;
    const left = Math.round(cx - layout.anchorX * w), top = Math.round(cy - layout.anchorY * h);
    // Wide terrain (a forest canopy) can stick out of the cell: keep only the part inside it.
    const crop = { left: Math.max(0, -left), top: Math.max(0, -top) };
    const building = await sharp(await sharp(path).resize(w, h).toBuffer())
      .extract({ ...crop, width: Math.min(w - crop.left, CELL_W - Math.max(0, left)), height: Math.min(h - crop.top, CELL_H - Math.max(0, top)) })
      .toBuffer();
    const cell = await sharp({ create: { width: CELL_W, height: CELL_H, channels: 4, background: "#1b2a22" } })
      .composite([
        { input: meadow, left: cx - TILE_W / 2, top: cy - TILE_H / 2 },
        { input: diamondSvg(cx, cy, "#ffe14d", 2), left: 0, top: 0 },
        { input: building, left: Math.max(0, left), top: Math.max(0, top) },
        { input: diamondSvg(cx, cy, "#ff3355", 2), left: 0, top: 0 },
        { input: labelSvg(`${kind} · ${file}`, suspicious ? "#ff8a8a" : "#d8e0d0"), left: 0, top: 0 },
      ]).png().toBuffer();
    cells.push({ input: cell, left: (index % COLUMNS) * CELL_W, top: Math.floor(index / COLUMNS) * CELL_H });
    index++;
  }
  const rows = Math.ceil(index / COLUMNS);
  await sharp({ create: { width: COLUMNS * CELL_W, height: rows * CELL_H, channels: 4, background: "#101814" } })
    .composite(cells).png().toFile("art-candidates/anchors/sheet.png");
  console.log("\nContact sheet: art-candidates/anchors/sheet.png — the base of each building must sit on the red diamond, centred.");
}

void main();

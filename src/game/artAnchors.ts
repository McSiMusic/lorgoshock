/**
 * Footprint of a building PNG: where its base diamond touches the ground. The map anchors a building sprite by
 * BUILDING_FOOTPRINTS (buildings.ts); when the art is redrawn the footprint must be measured again, otherwise
 * the building stands off its tile. Used by `npm run art:check` (a measured hint plus a contact sheet).
 */
export type Footprint = { left: number; right: number; sidesY: number; frontX: number; frontY: number };

export const BUILDING_FILES = {
  garage: "city-garage.png",
  human1: "city-human-1.png",
  human2: "city-human-2.png",
  human3: "city-human-3.png",
  human4: "city-human-4.png",
  robot1: "city-robot-1.png",
  robot2: "city-robot-2.png",
  robot3: "city-robot-3.png",
  robot4: "city-robot-4.png",
  coffee: "poi-coffee.png",
  forest: "forest-complete.png",
  stumps: "forest-stumps-matched.png",
  mountain: "mountain-complete.png",
  hike: "mountain-hike.png",
  quarry: "mountain-quarry.png",
} as const;

/** Allowed offset, as a share of the image width (centre) or of the base width (base line). */
export const ANCHOR_TOLERANCE = 0.04;

/**
 * Measures the footprint from RGBA pixels. Solid pixels only (alpha ≥ 200): the soft shadow and antialiasing are
 * ignored. The base is the lower part of the object: its lowest point is the front corner of the diamond, its
 * leftmost and rightmost points are the side corners.
 */
export function measureFootprint(data: Uint8Array | Buffer, width: number, height: number): Footprint {
  const solid = (x: number, y: number) => data[(y * width + x) * 4 + 3] >= 200;
  let top = height, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!solid(x, y)) continue;
      if (y < top) top = y;
      bottom = y;
    }
  }
  if (bottom < 0) throw new Error("The image has no solid pixels.");
  // The lowest rows: the front corner.
  let sumX = 0, count = 0;
  for (let y = Math.max(top, bottom - 2); y <= bottom; y++) {
    for (let x = 0; x < width; x++) if (solid(x, y)) { sumX += x; count++; }
  }
  const frontX = Math.round(sumX / count);
  // Side corners: extreme columns in the lower part of the object (above it there can be signs, trees, antennas).
  // A hint only: wide balconies or props at the base fool it, so the contact sheet is the real check.
  const from = Math.round(bottom - (bottom - top) * 0.45);
  let left = width, right = -1;
  for (let y = from; y <= bottom; y++) {
    for (let x = 0; x < width; x++) {
      if (!solid(x, y)) continue;
      if (x < left) left = x;
      if (x > right) right = x;
    }
  }
  const lowestNear = (column: number) => {
    for (let y = bottom; y >= from; y--) {
      for (let x = Math.max(0, column - 2); x <= Math.min(width - 1, column + 2); x++) if (solid(x, y)) return y;
    }
    return bottom;
  };
  const sidesY = Math.round((lowestNear(left) + lowestNear(right)) / 2);
  return { left, right, sidesY, frontX, frontY: bottom };
}

/** How far a stored footprint is from a measured one: centre (share of the image width) and base line (share of the base width). */
export function footprintError(stored: Footprint, measured: Footprint, width: number): { center: number; base: number } {
  const center = Math.abs((stored.left + stored.right) / 2 - (measured.left + measured.right) / 2) / width;
  const baseWidth = Math.max(1, measured.right - measured.left);
  const base = Math.max(Math.abs(stored.sidesY - measured.sidesY), Math.abs(stored.frontY - measured.frontY)) / baseWidth;
  return { center, base };
}

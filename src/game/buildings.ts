import type { Base } from "./model";

type Footprint = { left: number; right: number; sidesY: number; frontX: number; frontY: number };
type BuildingKind = "garage" | "human1" | "human2" | "human3" | "human4" | "robot1" | "robot2" | "robot3" | "robot4" | "coffee" | TerrainKind;
/** Terrain objects stand on their tile like buildings: the ground under the trees or the foot of the mountain fills it. */
export type TerrainKind = "forest" | "stumps" | "mountain" | "hike" | "quarry";

// Contact points are measured in the original PNGs, not their transparent bounding boxes.
export const BUILDING_FOOTPRINTS: Record<BuildingKind, Footprint> = {
  garage: { left: 5, right: 461, sidesY: 342, frontX: 233, frontY: 468 },
  human1: { left: 5, right: 414, sidesY: 297, frontX: 209, frontY: 408 },
  human2: { left: 16, right: 358, sidesY: 408, frontX: 187, frontY: 506 },
  human3: { left: 5, right: 183, sidesY: 456, frontX: 94, frontY: 506 },
  // Level 4: the level-3 tower with the company emblem on its facade, same height and foundation.
  human4: { left: 6, right: 183, sidesY: 458, frontX: 90, frontY: 505 },
  robot1: { left: 5, right: 459, sidesY: 326, frontX: 232, frontY: 454 },
  robot2: { left: 5, right: 416, sidesY: 386, frontX: 211, frontY: 506 },
  robot3: { left: 5, right: 207, sidesY: 449, frontX: 106, frontY: 506 },
  robot4: { left: 6, right: 206, sidesY: 446, frontX: 106, frontY: 505 },
  coffee: { left: 5, right: 213, sidesY: 192, frontX: 109, frontY: 250 },
  // Trees grow from the tile centre: the "foundation" centre is the middle of the trunks' roots (measured on the
  // brown trunk pixels), not of the canopy. The front point only sets the scale (a cluster half a tile wide).
  forest: { left: -4, right: 352, sidesY: 449, frontX: 174, frontY: 639 },
  // Stumps keep the forest's scale (same canvas, drawn to the trees' size), centred on their own roots.
  stumps: { left: -59, right: 524, sidesY: 236, frontX: 233, frontY: 547 },
  mountain: { left: 7, right: 432, sidesY: 267, frontX: 222, frontY: 377 },
  hike: { left: 24, right: 420, sidesY: 275, frontX: 223, frontY: 377 },
  quarry: { left: 2, right: 510, sidesY: 309, frontX: 262, frontY: 447 },
};

export function buildingKind(base: Base): Exclude<BuildingKind, "coffee" | TerrainKind> {
  if (!base.owner) return "garage";
  if (base.owner === "robots") return base.rank === 1 ? "robot1" : base.rank === 2 ? "robot2" : base.rank === 3 ? "robot3" : "robot4";
  return base.rank === 1 ? "human1" : base.rank === 2 ? "human2" : base.rank === 3 ? "human3" : "human4";
}

/**
 * Places a building so that its foundation fills the tile: the centre of the base diamond (midway between the side
 * corners, on their line) sits on the tile centre, and the scale makes the foundation touch the tile's corners.
 * Height is not limited: a tall building simply rises higher.
 */
export function buildingLayout(kind: BuildingKind, texture: { width: number; height: number }, tileWidth: number, tileHeight: number) {
  const footprint = BUILDING_FOOTPRINTS[kind];
  const centerX = (footprint.left + footprint.right) / 2;
  const centerY = footprint.sidesY;
  // How far each foundation corner reaches, in tile half-diagonals (1 = on the tile's edge) at scale 1.
  const extent = Math.max(
    (centerX - footprint.left) / tileWidth,
    (footprint.right - centerX) / tileWidth,
    Math.abs(footprint.frontX - centerX) / tileWidth + (footprint.frontY - centerY) / tileHeight,
  );
  return { scale: 1 / extent, anchorX: centerX / texture.width, anchorY: centerY / texture.height };
}

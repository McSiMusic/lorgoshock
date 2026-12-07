import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BUILDING_FOOTPRINTS, buildingKind, buildingLayout } from "./buildings";
import { createGame } from "./rules";

const sizes = {
  garage: [512, 474], human1: [512, 414], human2: [449, 512], human3: [227, 512], human4: [227, 512],
  robot1: [512, 461], robot2: [455, 512], robot3: [229, 512], robot4: [229, 512], coffee: [256, 256],
  forest: [361, 512], stumps: [512, 395], mountain: [512, 384], hike: [512, 384], quarry: [512, 449],
} as const;
const files = {
  garage: "city-garage", human1: "city-human-1", human2: "city-human-2", human3: "city-human-3", human4: "city-human-4",
  robot1: "city-robot-1", robot2: "city-robot-2", robot3: "city-robot-3", robot4: "city-robot-4", coffee: "poi-coffee",
  forest: "forest-complete", stumps: "forest-stumps-matched", mountain: "mountain-complete", hike: "mountain-hike", quarry: "mountain-quarry",
} as const;

describe("building footprint layout", () => {
  it.each(Object.keys(sizes) as Array<keyof typeof sizes>)("centers %s on its tile and fills it with the foundation at every map scale", (kind) => {
    const [width, height] = sizes[kind];
    const png = readFileSync(join(process.cwd(), "public", "game-art", "world", `${files[kind]}.png`));
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([width, height]);
    const footprint = BUILDING_FOOTPRINTS[kind];
    for (const tileWidth of [9, 20, 45]) {
      const tileHeight = tileWidth / 2;
      const layout = buildingLayout(kind, { width, height }, tileWidth, tileHeight);
      const points = [
        { x: footprint.left, y: footprint.sidesY },
        { x: footprint.right, y: footprint.sidesY },
        { x: footprint.frontX, y: footprint.frontY },
      ];
      for (const point of points) {
        const x = (point.x - layout.anchorX * width) * layout.scale;
        const y = (point.y - layout.anchorY * height) * layout.scale;
        expect(Math.abs(x) / tileWidth + Math.abs(y) / tileHeight).toBeLessThanOrEqual(1 + 1e-9);
      }
      // The foundation fills the tile: its widest corner touches the tile's edge.
      const reach = points.map((point) => Math.abs((point.x - layout.anchorX * width) * layout.scale) / tileWidth
        + Math.abs((point.y - layout.anchorY * height) * layout.scale) / tileHeight);
      expect(Math.max(...reach)).toBeCloseTo(1, 6);
    }
  });

  it("gives a level-4 company its own picture (the emblem), with the level-3 tower's size", () => {
    const base = createGame("layout", 16, "lorgoshki").bases[0];
    base.owner = "lorgoshki";
    base.rank = 3;
    expect(buildingKind(base)).toBe("human3");
    base.rank = 4;
    expect(buildingKind(base)).toBe("human4");
    // Same tower, same height on the map: the foundation and the canvas match level 3.
    const scale = (kind: "human3" | "human4") => buildingLayout(kind, { width: 227, height: 512 }, 20, 10).scale;
    expect(scale("human4") / scale("human3")).toBeCloseTo(1, 1);
    base.owner = "robots";
    base.rank = 4;
    expect(buildingKind(base)).toBe("robot4");
    const robotScale = (kind: "robot3" | "robot4") => buildingLayout(kind, { width: 229, height: 512 }, 20, 10).scale;
    expect(robotScale("robot4") / robotScale("robot3")).toBeCloseTo(1, 1);
  });
});

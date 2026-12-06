/**
 * The start screen's little piece of the map: a 3×3 isometric patch built from the same PNGs the game draws,
 * placed with CSS (no canvas), so the first screen shows the game itself rather than a "landing page".
 */

type Piece = { file: string; col: number; row: number; width: number; kind: "tile" | "object"; lift?: number };

/** Tile width in units of the patch: 3 tiles across. Heights follow the 2:1 isometric diamond. */
const TILE = 1 / 3;
/** Patch box: 3 tiles wide, 1.5 tiles of diamonds tall plus room for buildings above the top row. */
const BOX = { width: 3, height: 2.55 };
const TOP = 1.05;

const PIECES: Piece[] = [
  ...[0, 1, 2].flatMap((row) => [0, 1, 2].map((col): Piece => ({
    file: (col === 2 && row === 0) ? "world/water-a.png" : (col + row) % 2 ? "world/meadow-b.png" : "world/meadow-a.png",
    col, row, width: 1, kind: "tile",
  }))),
  { file: "world/mountain-complete.png", col: 2, row: 1, width: 1.05, kind: "object", lift: 0.1 },
  { file: "world/city-robot-1.png", col: 1, row: 0, width: 1, kind: "object", lift: 0.12 },
  { file: "world/forest-complete.png", col: 0, row: 1, width: 1.25, kind: "object", lift: 0.1 },
  { file: "world/city-human-1.png", col: 1, row: 2, width: 1, kind: "object", lift: 0.12 },
  { file: "world/poi-geese.png", col: 2, row: 2, width: 0.45, kind: "object", lift: 0.05 },
];

/** Centre of tile (col, row) in patch units: x across, y down, the top tile's centre at (1.5, TOP). */
function centre(col: number, row: number): { x: number; y: number } {
  return { x: 1.5 + (col - row) * 0.5, y: TOP + (col + row) * 0.25 };
}

export default function LandingDiorama() {
  return (
    <div className="landing-diorama" aria-hidden="true">
      <img className="diorama-cloud" src="game-art/world/cloud-server.png" alt="" />
      {PIECES.map((piece, index) => {
        const { x, y } = centre(piece.col, piece.row);
        const anchorY = piece.kind === "tile" ? y : y + 0.25 * 0.5 - (piece.lift ?? 0) * 0.25;
        return (
          <img
            key={index}
            className={`diorama-${piece.kind}`}
            src={`game-art/${piece.file}`}
            alt=""
            style={{
              left: `${x / BOX.width * 100}%`,
              top: `${anchorY / BOX.height * 100}%`,
              width: `${piece.width * TILE * 100}%`,
              zIndex: piece.kind === "tile" ? 0 : 1 + piece.col + piece.row,
            }}
          />
        );
      })}
    </div>
  );
}

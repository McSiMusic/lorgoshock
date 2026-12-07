"use client";

import { useEffect, useRef, useState } from "react";
import { Application, Assets, BitmapFont, BitmapText, Container, Graphics, Sprite, Text, Texture, TilingSprite } from "pixi.js";
import { createIsometricGrid, fleePosition, initialMapZoom, screenToTile, tileCenter } from "../game/isometric";
import { buildingKind, buildingLayout, type TerrainKind } from "../game/buildings";
import { BOT_FOCUS_DURATION, COMBAT_DURATION, FOG_REVEAL_DURATION, INCOME_DURATION, RESOURCE_ARRIVAL, RESOURCE_DURATION, TRANSFORMATION_DURATION, advancePosition, fogRevealAlpha, incomeCoinAmount, incomeCoinCount, incomeCoinProgress, resourceStarProgress, transformationFrame } from "../game/animation";
import { ROVER_RADIUS, UNIT_DEFINITIONS, type Base, type CombatEvent, type CourierEvent, type PulseEvent, type DeliveryItem, type GameState, type IncomeEvent, type MovementEvent, type ResourceEvent, type Terrain, type Unit, type UnitKind } from "../game/model";
import { canAttack, canCounterattack, canInfect, isStealthed, canMoveTo, canPromote, canReboot, cityCapacity, cityOccupancy, damage, retaliation, gridDistance, hasCover, hasUnitAction, isExplored, isUnitVisibleTo, nearestVirusDistance, nextGrade, resourceCity, virusWarning } from "../game/rules";
import { territoryEdges } from "../game/territory";
import { UNIT_ART_FILES, unitArtKey } from "../game/unitArt";

/** Extra highlights driven by the panels: rover zones while ordering, targets while throwing, the framework's reach and strike zone. */
export type MapOverlay = {
  roverZones?: boolean;
  /** The selected rover's own interception zone (tiles within ROVER_RADIUS). */
  roverZoneAround?: { x: number; y: number };
  /** The rover is the player's own: a pale outline instead of a red fill. */
  roverZoneFaint?: boolean;
  throwTargets?: Array<{ x: number; y: number }>;
  strikeRange?: Array<{ x: number; y: number }>;
  strikeZone?: { center: { x: number; y: number }; cells: Array<{ x: number; y: number }> };
  /** Tutorial: the tile the coach points at (a bright diamond and a bobbing arrow above it). */
  tutorialTile?: { x: number; y: number };
};

const COURIER_DURATION = 1500;
type ActiveCourier = { event: CourierEvent; started: number };
const PULSE_DURATION = 1800;
/** A framework shot flies as long as a combat projectile (it lands at 60% of a combat), then its wave rolls. */
const STRIKE_FLIGHT = COMBAT_DURATION * 0.6;
const SHOCK_DURATION = 1300;
const pulseDuration = (event: PulseEvent) => (event.kind === "strike" ? STRIKE_FLIGHT + 1100 : event.kind === "shock" ? SHOCK_DURATION : PULSE_DURATION);
type ActivePulse = { event: PulseEvent; started: number };
const HEAL_DURATION = 1200;
/** A unit got health back (Heal, resting, a med kit): hearts over a Lorgosh, a spinning screwdriver over a robot. */
type ActiveHeal = { unitId: string; amount: number; started: number };

type Props = {
  game: GameState;
  selected: { x: number; y: number } | null;
  selectedUnitId: string | null;
  selectedCityId: string | null;
  language: "en" | "ru";
  revealMap: boolean;
  combatEvents: CombatEvent[];
  resourceEvents: ResourceEvent[];
  incomeEvents: IncomeEvent[];
  movementEvents: MovementEvent[];
  focusTarget: { id: number; x: number; y: number } | null;
  onFocusArrived: (id: number) => void;
  onIncomeArrived: (id: number, amount: number, complete: boolean) => void;
  onResourceArrived: (id: number) => void;
  onAnimationsFinished: () => void;
  onTileClick: (x: number, y: number) => void;
  onSelectCoffee: (unitId: string) => void;
  onCapture: (baseId: string, unitId: string) => void;
  onCollectCoins: (unitId: string) => void;
  onPromote: (unitId: string) => void;
  /** Tapping the infect / reboot icon above a unit. */
  onUnitAction: (unitId: string, action: "INFECT" | "REBOOT") => void;
  courierEvents: CourierEvent[];
  /** Scan waves: a security audit sweeping its radius, a virus spotted on its tile. */
  pulseEvents: PulseEvent[];
  /** Courier order preview (known rover zones) and throw targeting. */
  overlay: MapOverlay;
};

const PROMOTE_ICONS: Partial<Record<UnitKind, "promoteMiddle" | "promoteSenior" | "promoteBotV2" | "promoteBotV3">> = {
  middle: "promoteMiddle",
  senior: "promoteSenior",
  workerBotV2: "promoteBotV2",
  workerBotV3: "promoteBotV3",
};

/**
 * Badges over units (actions, statuses, items) are sized in tiles and grow with the map, at half the finger size on
 * every screen (full size they covered the units). Taps still get a finger-sized area: see BADGE_TAP_RADIUS.
 */
const badgeScale = 0.5;
/** Half the side of a badge's tap area in screen pixels, however small the badge is drawn. */
const BADGE_TAP_RADIUS = 22;

/** Player units with a ready cable action (infect / reboot): its icon is tappable. */
function cableActionUnits(game: GameState): Array<{ unit: Unit; action: "INFECT" | "REBOOT" }> {
  if (game.activeFaction !== game.playerFaction) return [];
  return game.units.filter((unit) => unit.faction === game.playerFaction)
    .flatMap((unit): Array<{ unit: Unit; action: "INFECT" | "REBOOT" }> => canInfect(game, unit) ? [{ unit, action: "INFECT" }] : canReboot(game, unit) ? [{ unit, action: "REBOOT" }] : []);
}

/** What a tap on a badge does (badges without one are statuses). */
type BadgeTap =
  | { type: "coffee" | "coins" | "promote"; unitId: string }
  | { type: "cable"; unitId: string; action: "INFECT" | "REBOOT" }
  | { type: "capture"; baseId: string; unitId: string };
type Badge = { texture: keyof GameArt; alpha?: number; pulse?: boolean; label?: string; tap?: BadgeTap };

/**
 * Every badge that belongs to a unit, in one row right above its head: actions first, then statuses. One place
 * decides what is shown, so drawing and tapping agree and it is always clear whose badge it is.
 */
function unitBadges(game: GameState, revealMap: boolean, attacker?: Unit): Map<string, Badge[]> {
  const badges = new Map<string, Badge[]>();
  const add = (unitId: string, badge: Badge) => badges.set(unitId, [...(badges.get(unitId) ?? []), badge]);
  const playerTurn = game.activeFaction === game.playerFaction;
  for (const unit of game.units) {
    const own = unit.faction === game.playerFaction;
    if (own) {
      const coffee = game.coffeeBreaks.find((entry) => entry.unitId === unit.id && entry.x === unit.x && entry.y === unit.y && game.turn >= entry.readyTurn);
      if (coffee) add(unit.id, { texture: "icedLatte", tap: { type: "coffee", unitId: unit.id } });
      const visit = game.coinVisits.find((entry) => entry.unitId === unit.id && entry.x === unit.x && entry.y === unit.y && game.turn >= entry.readyTurn);
      if (visit && !unit.moved && !unit.attacked) add(unit.id, { texture: "treasury", tap: { type: "coins", unitId: unit.id } });
      if (playerTurn && canPromote(game, unit)) {
        const next = nextGrade(unit);
        const key = next ? PROMOTE_ICONS[next] : undefined;
        if (key) add(unit.id, { texture: key, tap: { type: "promote", unitId: unit.id } });
      }
    }
    const base = game.bases.find((entry) => entry.capture?.unitId === unit.id && entry.x === unit.x && entry.y === unit.y);
    if (base?.capture && (revealMap || own || game.tiles[base.y * game.size + base.x]?.explored)) {
      const ready = base.capture.readyTurn <= game.turn;
      const robots = base.capture.faction === "robots";
      add(unit.id, {
        texture: robots ? (ready ? "captureReadyRobot" : "capturePendingRobot") : (ready ? "captureReadyLorgo" : "capturePendingLorgo"),
        tap: own && ready && !unit.moved && !unit.attacked ? { type: "capture", baseId: base.id, unitId: unit.id } : undefined,
      });
    }
    // Orders and items in hand show over own units and over visible enemies (the Robots see a courier is coming).
    if (own || revealMap || isUnitVisibleTo(game, game.playerFaction, unit)) {
      const pending = game.deliveries.some((entry) => entry.unitId === unit.id);
      if (unit.item) add(unit.id, { texture: ITEM_ICONS[unit.item] });
      else if (pending) add(unit.id, { texture: "iconCourier", alpha: 0.75 });
    }
    if (unit.stun === "stunned" && (revealMap || own || isUnitVisibleTo(game, game.playerFaction, unit))) add(unit.id, { texture: "iconStunned" });
    if (attacker?.kind === "chatbot" && canAttack(game, attacker, unit)) add(unit.id, { texture: "iconStunned", pulse: true });
    if (own) {
      const distance = nearestVirusDistance(game, unit);
      if (virusWarning(game, unit) || distance !== null) {
        add(unit.id, { texture: "iconVirusWarning", label: distance === null ? undefined : String(distance) });
      }
    }
  }
  for (const { unit, action } of cableActionUnits(game)) {
    // An action goes first in the row: put it right after the other actions (coffee, coins, promotion).
    const list = badges.get(unit.id) ?? [];
    const at = list.filter((badge) => badge.tap && badge.tap.type !== "capture").length;
    list.splice(at, 0, { texture: action === "INFECT" ? "iconInfect" : "iconReboot", tap: { type: "cable", unitId: unit.id, action } });
    badges.set(unit.id, list);
  }
  return badges;
}

/**
 * Badge size: a share of the tile, like the unit itself, so on every map size a badge keeps its size next to the unit
 * and the buildings (a minimum in world pixels made units and badges outgrow companies on a 24×24 map).
 */
function actionIconSize(grid: ReturnType<typeof createIsometricGrid>): number {
  return grid.tileWidth * 0.9 * badgeScale;
}

/** Frames (bottom-centre anchor) of a unit's badges: a row centred right above the unit's head. */
function badgeFrames(grid: ReturnType<typeof createIsometricGrid>, game: GameState, unit: Unit, count: number, position?: { x: number; y: number }): Array<{ x: number; y: number; size: number }> {
  const { x, y, tileHeight } = unitPlacement(grid, game, unit, position);
  const size = actionIconSize(grid);
  const head = y - tileHeight * UNIT_HEIGHT - size * 0.08;
  const step = size * 1.08;
  return Array.from({ length: count }, (_, index) => ({ x: x + (index - (count - 1) / 2) * step, y: head, size }));
}

/**
 * Empties a layer that is redrawn from scratch. `context: true` matters: in Pixi 8 a Graphics destroyed with options
 * keeps its GraphicsContext (the geometry and its GPU buffers) unless asked, and the dynamic layer is rebuilt every
 * animation frame — on a phone that leaked gigabytes of GPU memory until Chrome crashed. Textures stay: they are the
 * shared art.
 */
function clearLayer(root: Container): void {
  for (const child of root.removeChildren()) child.destroy({ children: true, context: true });
}

/**
 * Cables: one straight PNG strip per segment between neighbouring tiles, rotated and stretched in screen space
 * (the four isometric directions come from rotation). Drawn only where the player has explored both ends.
 */
function drawCables(root: Container, grid: ReturnType<typeof createIsometricGrid>, game: GameState, art: GameArt, revealMap: boolean): void {
  for (const cable of game.cables) {
    const ends = cable.baseIds.map((id) => game.bases.find((base) => base.id === id)).filter((base): base is Base => Boolean(base));
    if (ends.length !== 2) continue;
    const route = [ends[0], ...cable.cells, ends[1]];
    const texture = cable.faction === "lorgoshki"
      ? (cable.infected ? art.cableLorgoInfected : art.cableLorgo)
      : (cable.infected ? art.cableRobotInfected : art.cableRobot);
    for (let i = 1; i < route.length; i++) {
      const from = route[i - 1], to = route[i];
      const known = (cell: { x: number; y: number }) => revealMap || cable.faction === game.playerFaction || isExplored(game, game.playerFaction, cell);
      if (!known(from) || !known(to)) continue;
      const a = tileCenter(grid, from.x, from.y), b = tileCenter(grid, to.x, to.y);
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      // The PNG is cropped to the cable body, so its height is the cable's visible thickness. The strip is tiled at one
      // uniform scale instead of squashing the long texture ~10× along the cable: squashing blurred it (mipmaps pick
      // the level by the stronger squash), most visibly on phones.
      const thickness = grid.tileHeight * 0.6;
      const scale = thickness / texture.height;
      // A little overlap so the joints at tile centres do not show gaps.
      const strip = new TilingSprite({ texture, width: length * 1.08, height: thickness });
      strip.tileScale.set(scale);
      strip.anchor.set(0.5);
      strip.position.set((a.x + b.x) / 2, (a.y + b.y) / 2);
      strip.rotation = Math.atan2(b.y - a.y, b.x - a.x);
      root.addChild(strip);
    }
  }
}

const ART_FILES = {
  units: UNIT_ART_FILES,
  world: {
    meadowA: "world/meadow-a.png",
    meadowB: "world/meadow-b.png",
    forestA: "world/forest-a.png",
    forestB: "world/forest-b.png",
    mountainA: "world/mountain-a.png",
    mountainB: "world/mountain-b.png",
    waterA: "world/water-a.png",
    waterB: "world/water-b.png",
    workationFloats: "world/workation-floats.png",
    forestObjectA: "world/forest-complete.png",
    mountainObjectA: "world/mountain-complete.png",
    mountainObjectB: "world/mountain-complete.png",
    coffee: "world/poi-coffee.png",
    treasury: "world/blet-coins.png",
    stumps: "world/forest-stumps-matched.png",
    mine: "world/mountain-quarry.png",
    hike: "world/mountain-hike.png",
    geese: "world/poi-geese.png",
    icedLatte: "world/iced-latte.png",
    smoke: "world/upgrade-smoke.png",
    resourceStar: "world/resource-star.png",
    electricSpark: "world/electric-spark.png",
    capturePendingLorgo: "world/capture-pending-lorgo.png",
    captureReadyLorgo: "world/capture-ready-lorgo.png",
    capturePendingRobot: "world/capture-pending-robot.png",
    captureReadyRobot: "world/capture-ready-robot.png",
    healHeart: "world/heal-heart.png",
    healScrewdriver: "world/heal-screwdriver.png",
    bridgeHumanX: "world/bridge-human-x.png",
    bridgeHumanY: "world/bridge-human-y.png",
    bridgeRobotX: "world/bridge-robot-x.png",
    bridgeRobotY: "world/bridge-robot-y.png",
    garage: "world/city-garage.png",
    human1: "world/city-human-1.png",
    human2: "world/city-human-2.png",
    human3: "world/city-human-3.png",
    human4: "world/city-human-4.png",
    robot1: "world/city-robot-1.png",
    robot2: "world/city-robot-2.png",
    robot3: "world/city-robot-3.png",
    robot4: "world/city-robot-4.png",
    sweat: "world/sweat.png",
    // Promotion icons over a unit (MID / SEN / v2 / v3).
    promoteMiddle: "world/promote-middle.png",
    promoteSenior: "world/promote-senior.png",
    promoteBotV2: "world/promote-bot-v2.png",
    promoteBotV3: "world/promote-bot-v3.png",
    // Stage 3: cables (one straight segment per faction, normal and infected) and action icons.
    cableLorgo: "world/cable-lorgo.png",
    cableLorgoInfected: "world/cable-lorgo-infected.png",
    cableRobot: "world/cable-robot.png",
    cableRobotInfected: "world/cable-robot-infected.png",
    iconInfect: "world/icon-infect.png",
    iconReboot: "world/icon-reboot.png",
    iconVirusWarning: "world/icon-virus-warning.png",
    // Stage 4: courier deliveries.
    courierMan: "units/mobile-lorgo-courier-man.png",
    courierWoman: "units/mobile-lorgo-courier-woman.png",
    itemUsb: "world/icon-usb.png",
    itemCapacityCut: "world/icon-capacity-cut.png",
    itemMedkit: "world/icon-medkit.png",
    iconCourier: "world/icon-courier.png",
    // Stage 4b: social networks.
    iconStunned: "world/icon-stunned.png",
    frameworkStrike: "world/icon-framework-strike.png",
  },
} as const;

type GameArt = { [K in keyof typeof ART_FILES.units | keyof typeof ART_FILES.world]: Texture };

/**
 * The health digits' bitmap font, installed once by name. Pixi 8 keys an outlined dynamic bitmap font by the TextStyle
 * object's unique id, so an inline style made a brand-new font (a 512×512 page in GPU memory) for every number on
 * every redrawn frame: gigabytes within a minute of animation on a phone, then Chrome crashed.
 */
const HP_FONT = "lorgoshock-hp";
/** Height of the health number under a unit, in world units (the attack preview is sized from it). */
const hpNumberHeight = (size: number) => size * 0.38;
let hpFontInstalled = false;
function hpFont(): string {
  if (!hpFontInstalled) {
    BitmapFont.install({ name: HP_FONT, chars: [["0", "9"]], resolution: 2,
      style: { fontFamily: "Arial", fontWeight: "bold", fontSize: 28, fill: 0xffffff, stroke: { color: 0x0d1520, width: 7, join: "round" } } });
    hpFontInstalled = true;
  }
  return HP_FONT;
}

/**
 * White outline without a filter: a white silhouette of the texture (built once per texture on a canvas) is laid
 * eight times, shifted, under the sprite. A filter rendered the sprite into an offscreen texture and stretched it back,
 * which blurred units and icons on phones (and cost a render pass per sprite per frame).
 */
const silhouettes = new WeakMap<Texture, Texture>();
function silhouetteOf(texture: Texture): Texture | null {
  const cached = silhouettes.get(texture);
  if (cached) return cached;
  const resource = texture.source.resource as CanvasImageSource | undefined;
  if (!resource || typeof document === "undefined") return null;
  const { x, y, width, height } = texture.frame;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.drawImage(resource, x, y, width, height, 0, 0, canvas.width, canvas.height);
  context.globalCompositeOperation = "source-in";
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  const silhouette = Texture.from(canvas);
  silhouettes.set(texture, silhouette);
  return silhouette;
}
/** Outline width in world units: about 1.6 screen pixels at the zoom of the last dynamic redraw. */
let outlineWidth = 1.2;
/**
 * Resolution for Text drawn in the world: world text is small (a font size of ~13/zoom) and the zoom stretches it,
 * so it is rasterized at zoom × screen density to stay crisp. Set on every dynamic redraw.
 */
let worldTextResolution = 2;
/** Wraps a sprite with its outline: returns a container at the sprite's place (put that in the scene instead). */
function outlined(sprite: Sprite, alpha = 0.9, width = outlineWidth): Container {
  const holder = new Container();
  holder.position.copyFrom(sprite.position);
  sprite.position.set(0, 0);
  const silhouette = silhouetteOf(sprite.texture);
  if (silhouette) {
    const ring = new Container();
    ring.alpha = alpha;
    for (let i = 0; i < 8; i++) {
      const angle = (i * Math.PI) / 4;
      const copy = new Sprite(silhouette);
      copy.anchor.copyFrom(sprite.anchor);
      copy.scale.set(sprite.scale.x * (sprite.texture.frame.width / silhouette.frame.width), sprite.scale.y * (sprite.texture.frame.height / silhouette.frame.height));
      copy.position.set(Math.cos(angle) * width, Math.sin(angle) * width);
      ring.addChild(copy);
    }
    holder.addChild(ring);
  }
  holder.addChild(sprite);
  return holder;
}

async function loadGameArt(onProgress: (progress: number) => void): Promise<GameArt> {
  const entries = Object.entries({ ...ART_FILES.units, ...ART_FILES.world });
  let loaded = 0;
  const textures = await Promise.all(entries.map(async ([name, file]) => {
    const url = new URL(`game-art/${file}`, window.location.href).href;
    const texture = await Assets.load<Texture>({ src: url, data: { autoGenerateMipmaps: true, scaleMode: "linear" } });
    onProgress(++loaded / entries.length);
    return [name, texture] as const;
  }));
  return Object.fromEntries(textures) as GameArt;
}

function tint(color: number, amount: number): number {
  const red = Math.min(255, ((color >> 16) & 255) + amount);
  const green = Math.min(255, ((color >> 8) & 255) + amount);
  const blue = Math.min(255, (color & 255) + amount);
  return (red << 16) | (green << 8) | blue;
}

function polygon(graphics: Graphics, points: number[], color: number, alpha = 1): void {
  graphics.poly(points).fill({ color, alpha });
}

function diamond(cx: number, cy: number, width: number, height: number): number[] {
  return [cx, cy - height, cx + width, cy, cx, cy + height, cx - width, cy];
}

function drawTile(
  root: Container,
  grid: ReturnType<typeof createIsometricGrid>,
  game: GameState,
  tile: GameState["tiles"][number],
  index: number,
  art: GameArt,
  revealMap: boolean,
): void {
  const { tileWidth: width, tileHeight: height } = grid;
  const { x, y } = tileCenter(grid, tile.x, tile.y);
  const unexplored = !revealMap && !tile.explored;
  const variant = (tile.x * 17 + tile.y * 31 + index * 7) % 4;
  const tileTop = [x, y - height, x + width, y, x, y + height, x - width, y];
  const block = new Graphics();
  if (unexplored) {
    polygon(block, tileTop, 0xf7fbff);
    polygon(block, [x, y, x + width, y, x, y + height], 0xffffff, 0.66);
    polygon(block, [x, y, x - width, y, x, y + height], 0xe7f0f7, 0.6);
    block.poly(tileTop).stroke({ color: 0xffffff, width: 0.45, alpha: 0.78 });
  }
  root.addChild(block);
  if (unexplored) return;

  if (tile.terrain === "water" && tile.harvestedBy === "robots") {
    drawDriedLake(root, x, y, width, height, variant);
  } else {
    const terrainSprite = new Sprite(getTerrainTexture(art, tile.terrain, variant));
    terrainSprite.anchor.set(0.5);
    terrainSprite.position.set(x, y);
    fitSprite(terrainSprite, width * 2, height * 2);
    root.addChild(terrainSprite);
  }
}

function drawDriedLake(root: Container, x: number, y: number, width: number, height: number, variant: number): void {
  const lake = new Graphics();
  const tile = diamond(x, y, width, height);
  lake.poly(tile).fill(variant % 2 ? 0xb9a777 : 0xc6b583);
  lake.poly(diamond(x, y, width * 0.86, height * 0.82))
    .fill({ color: 0xd3c18d, alpha: 0.58 })
    .stroke({ color: 0x8e7950, alpha: 0.55, width: width * 0.018 });
  for (let i = 0; i < 4; i++) {
    const offset = (variant + i * 3) % 4;
    const px = x + (offset - 1.5) * width * 0.15;
    const py = y + ((i % 2) - 0.5) * height * 0.42;
    lake.moveTo(px - width * 0.12, py)
      .lineTo(px - width * 0.04, py - height * 0.1)
      .lineTo(px + width * 0.02, py + height * 0.04)
      .lineTo(px + width * 0.12, py - height * 0.03)
      .stroke({ color: 0x927c50, alpha: 0.66, width: width * 0.018 });
  }
  const puddles = [
    { x: x - width * 0.22, y: y - height * 0.1, rx: width * 0.12, ry: height * 0.095 },
    { x: x + width * 0.19, y: y + height * 0.18, rx: width * 0.09, ry: height * 0.07 },
    { x: x + (variant % 2 ? -1 : 1) * width * 0.04, y: y - height * 0.38, rx: width * 0.07, ry: height * 0.05 },
  ];
  for (const puddle of puddles) {
    lake.ellipse(puddle.x, puddle.y, puddle.rx * 1.5, puddle.ry * 1.5)
      .fill({ color: 0xe2d09c, alpha: 0.8 });
    lake.ellipse(puddle.x, puddle.y, puddle.rx, puddle.ry)
      .fill({ color: 0x6da8a0, alpha: 0.88 })
      .stroke({ color: 0xeee0b0, alpha: 0.75, width: width * 0.02 });
  }
  root.addChild(lake);
}

const TERRAIN_ART: Record<TerrainKind, (art: GameArt, variant: number) => Texture> = {
  forest: (art) => art.forestObjectA,
  stumps: (art) => art.stumps,
  mountain: (art, variant) => (variant ? art.mountainObjectB : art.mountainObjectA),
  hike: (art) => art.hike,
  quarry: (art) => art.mine,
};

/**
 * The one shadow on the map: a soft dark ellipse on the ground, centred under an object and inside its tile.
 * The pictures carry no shadow of their own (each generated one had its own direction and fell off the map).
 * A separate Graphics, so a highlight outline on the object does not trace it.
 */
function groundShadow(root: Container, x: number, y: number, radiusX: number, radiusY: number): void {
  const shadow = new Graphics();
  shadow.ellipse(x, y, radiusX, radiusY).fill({ color: 0x0b1a12, alpha: 0.22 });
  root.addChild(shadow);
}

function drawTileDetails(
  root: Container,
  grid: ReturnType<typeof createIsometricGrid>,
  game: GameState,
  tile: GameState["tiles"][number],
  index: number,
  art: GameArt,
  revealMap: boolean,
): void {
  if (!revealMap && !tile.explored) return;
  const { tileWidth: width, tileHeight: height } = grid;
  const { x, y } = tileCenter(grid, tile.x, tile.y);
  const highlighted = Boolean(resourceCity(game, tile));
  // A resource in reach: a white outline around the object itself (silhouette copies, no filter). The static world is not
  // redrawn on zoom, so the width follows the tile, not the screen.
  let outlinedObject = false;
  const place = (sprite: Sprite) => {
    if (!highlighted) return root.addChild(sprite);
    outlinedObject = true;
    return root.addChild(outlined(sprite, 0.95, width * 0.035));
  };
  const variant = (tile.x * 17 + tile.y * 31 + index * 7) % 2;
  const developed = tile.poiClaimed && !tile.poi;
  const kind: TerrainKind | null = tile.terrain === "forest"
    ? (developed ? "stumps" : "forest")
    : tile.terrain === "mountain"
      // A developed mountain is its own picture: the robots' quarry or the Lorgoshki's lit hiking trail.
      ? (developed ? ((tile.harvestedBy ?? game.playerFaction) === "robots" ? "quarry" : "hike") : "mountain")
      : null;
  if (kind) {
    const object = TERRAIN_ART[kind](art, variant);
    // Like a building: the ground under the trees / the mountain's foot is centred on the tile and fills it.
    const layout = buildingLayout(kind, object, width, height);
    const sprite = new Sprite(object);
    sprite.anchor.set(layout.anchorX, layout.anchorY);
    sprite.position.set(x, y);
    sprite.scale.set(layout.scale);
    if (tile.terrain === "forest") groundShadow(root, x, y, width * (kind === "forest" ? 0.6 : 0.5), height * (kind === "forest" ? 0.5 : 0.42));
    if (tile.terrain === "forest" && variant) sprite.scale.x *= -1;
    place(sprite);
  }
  if (tile.geese && !tile.poiClaimed) {
    groundShadow(root, x, y + height * 0.05, width * 0.4, height * 0.3);
    const geese = new Sprite(art.geese);
    geese.anchor.set(0.5, 185 / 256);
    geese.position.set(x, y);
    fitSprite(geese, width * 0.85, height * 1.55);
    place(geese);
  }
  if (tile.terrain === "water" && tile.poiClaimed && !tile.bridge && (tile.harvestedBy ?? game.playerFaction) === "lorgoshki") {
    addWorldSprite(root, art.workationFloats, x, y + height * 0.6, width * 1.8, height * 1.7);
  }
  if (tile.bridge) {
    const bridgeArt = tile.bridge.faction === "robots"
      ? tile.bridge.axis === "x" ? art.bridgeRobotX : art.bridgeRobotY
      : tile.bridge.axis === "x" ? art.bridgeHumanX : art.bridgeHumanY;
    const bridge = new Sprite(bridgeArt);
    bridge.anchor.set(0.5);
    bridge.position.set(x, y);
    fitSprite(bridge, width * 2, height * 2);
    root.addChild(bridge);
  }
  if (tile.poi && !tile.poiClaimed) {
    if (tile.poi === "coffee") {
      const layout = buildingLayout("coffee", art.coffee, width, height);
      groundShadow(root, x, y, width * 0.7, height * 0.6);
      const sprite = new Sprite(art.coffee);
      sprite.anchor.set(layout.anchorX, layout.anchorY);
      sprite.position.set(x, y);
      sprite.scale.set(layout.scale);
      place(sprite);
    } else {
      groundShadow(root, x, y + height * 0.15, width * 0.45, height * 0.35);
      const treasury = new Sprite(art.treasury);
      treasury.anchor.set(0.5, 1);
      treasury.position.set(x, y + height * 0.42);
      fitSprite(treasury, width * 0.8, height * 1.2);
      place(treasury);
    }
  }
  // Water has no object to trace: the tile itself is outlined.
  if (highlighted && !outlinedObject) {
    const tileOutline = new Graphics();
    tileOutline.poly(diamond(x, y, width * 0.95, height * 0.95)).stroke({ color: 0xffffff, width: width * 0.025, alpha: 0.9 });
    root.addChild(tileOutline);
  }
}

function getTerrainTexture(art: GameArt, terrain: Terrain, variant: number): Texture {
  const suffix = variant % 2 === 0 ? "A" : "B";
  if (terrain === "forest") return art[`forest${suffix}`];
  if (terrain === "mountain") return art[`mountain${suffix}`];
  if (terrain === "water") return art[`water${suffix}`];
  return art[`meadow${suffix}`];
}

function addWorldSprite(
  root: Container,
  texture: Texture,
  x: number,
  y: number,
  width: number,
  height: number,
  alpha = 1,
): Sprite {
  const sprite = new Sprite(texture);
  sprite.anchor.set(0.5, 1);
  sprite.position.set(x, y);
  fitSprite(sprite, width, height);
  sprite.alpha = alpha;
  root.addChild(sprite);
  return sprite;
}

function fitSprite(sprite: Sprite, maxWidth: number, maxHeight: number): void {
  const scale = Math.min(maxWidth / sprite.texture.width, maxHeight / sprite.texture.height);
  sprite.scale.set(scale);
}

function drawBase(root: Container, grid: ReturnType<typeof createIsometricGrid>, game: GameState, base: GameState["bases"][number], art: GameArt): void {
  const { x, y } = tileCenter(grid, base.x, base.y);
  const color = base.owner === game.playerFaction ? 0xffbb39 : base.owner === game.botFaction ? 0xff5e83 : 0xffed91;
  const size = grid.tileWidth;
  const baseGlow = new Graphics();
  baseGlow.ellipse(x, y + grid.tileHeight * 0.35, size * 0.69, grid.tileHeight * 0.28)
    .fill({ color, alpha: 0.19 });
  root.addChild(baseGlow);

  const kind = buildingKind(base);
  const city = new Sprite(art[kind]);
  const layout = buildingLayout(kind, city.texture, grid.tileWidth, grid.tileHeight);
  city.anchor.set(layout.anchorX, layout.anchorY);
  city.position.set(x, y);
  city.scale.set(layout.scale);
  root.addChild(city);
}

function getUnitTexture(art: GameArt, unit: Unit): Texture {
  return art[unitArtKey(unit)];
}

function unitAnchorY(unit: Unit): number {
  return 1;
}

function unitPlacement(
  grid: ReturnType<typeof createIsometricGrid>,
  game: GameState,
  unit: Unit,
  position: { x: number; y: number } = unit,
): { x: number; y: number; size: number; tileHeight: number } {
  const center = tileCenter(grid, position.x, position.y);
  const stack = game.units.filter((candidate) => candidate.x === unit.x && candidate.y === unit.y);
  const angle = stack.findIndex((candidate) => candidate.id === unit.id) / stack.length * Math.PI * 2;
  const radius = Math.min(grid.tileWidth * 0.5, grid.tileHeight * 1.7);
  return {
    x: center.x + (stack.length > 1 ? Math.cos(angle) * radius : 0),
    y: center.y + (stack.length > 1 ? Math.sin(angle) * radius * 0.65 : 0),
    size: grid.tileWidth,
    tileHeight: grid.tileHeight,
  };
}

/** Unit sprite height in tile heights: a unit stays below a company building. */
const UNIT_HEIGHT = 1.3;

/**
 * How visible a unit is at a (possibly fractional, mid-animation) position: tile visibility blended bilinearly
 * between the four surrounding tiles. A unit walking into the fog fades out on the way, one walking out fades in.
 */
function unitVisibility(game: GameState, unit: Unit, position: { x: number; y: number }): number {
  const x0 = Math.floor(position.x), y0 = Math.floor(position.y);
  const fx = position.x - x0, fy = position.y - y0;
  const seen = (x: number, y: number) => {
    const cx = Math.min(game.size - 1, Math.max(0, x)), cy = Math.min(game.size - 1, Math.max(0, y));
    return isUnitVisibleTo(game, game.playerFaction, { ...unit, x: cx, y: cy }) ? 1 : 0;
  };
  return seen(x0, y0) * (1 - fx) * (1 - fy) + seen(x0 + 1, y0) * fx * (1 - fy)
    + seen(x0, y0 + 1) * (1 - fx) * fy + seen(x0 + 1, y0 + 1) * fx * fy;
}

function drawUnit(
  parent: Container,
  grid: ReturnType<typeof createIsometricGrid>,
  unit: Unit,
  game: GameState,
  art: GameArt,
  attackable: boolean,
  position?: { x: number; y: number },
  forceVisible = false,
  showShield = true,
  floatingIcons?: FloatingIcon[],
): void {
  const tile = game.tiles[unit.y * game.size + unit.x];
  if (!tile) return;
  // Enemy units on explored tiles, except a hidden virus (visible only in its own company or once spotted).
  // Mid-move the visibility follows the animated position, so enemies roll into and out of the fog smoothly.
  const visibility = forceVisible || unit.faction === game.playerFaction ? 1 : unitVisibility(game, unit, position ?? unit);
  if (visibility <= 0.02) return;
  const root = new Container();
  root.alpha = visibility;
  parent.addChild(root);

  const { x, y, size, tileHeight: unitTileHeight } = unitPlacement(grid, game, unit, position);
  const character = new Sprite(getUnitTexture(art, unit));
  character.anchor.set(0.5, unitAnchorY(unit));
  character.position.set(x, y);
  fitSprite(character, size * 0.66, unitTileHeight * UNIT_HEIGHT);
  const canAct = unit.faction === game.playerFaction && hasUnitAction(game, unit);
  if (attackable) character.tint = 0xff5555;
  else if (unit.faction === game.playerFaction && !canAct) character.tint = 0x888888;
  // Own unit the enemy cannot see (a hidden virus): drawn translucent so its status is clear.
  if (unit.faction === game.playerFaction && isStealthed(game, unit)) character.alpha = 0.5;

  if (attackable) {
    const target = new Graphics();
    target.ellipse(x, y, size * 0.48, unitTileHeight * 0.25)
      .fill({ color: 0xff2020, alpha: 0.45 })
      .stroke({ color: 0xff3434, width: size * 0.1 });
    root.addChild(target);
  }
  const characterDetails = new Graphics();
  characterDetails.ellipse(x, y, size * 0.33, unitTileHeight * 0.15)
    .fill({ color: 0x13263a, alpha: 0.45 })
    // Side ring in the territory border colours (own yellow, rival red): tells sides apart on a small tile.
    .stroke({ color: unit.faction === game.playerFaction ? 0xffe26e : 0xff5555, alpha: 0.9, width: size * 0.0375 });

  const isHuman = unit.faction === game.playerFaction;
  root.addChild(characterDetails);
  if (unit.coffeeMovementBoost || (unit.coffeeBoostTurn === game.turn && !unit.moved)) {
    drawSpeedGhosts(root, unit, character, x, y, size, floatingIcons);
  }
  root.addChild(!attackable && canAct ? outlined(character) : character);
  // Health as a plain number with a dark outline (a bitmap font: glyphs are cached, cheap to redraw every frame).
  // Faction colour as the fill; a wounded unit's number turns red-ish so damage reads at a glance.
  const wounded = unit.hp < UNIT_DEFINITIONS[unit.kind].maxHp;
  const hpFill = wounded ? 0xff8a7a : isHuman ? 0xffdf68 : 0x63ffe1;
  const hpText = new BitmapText({ text: String(unit.hp), style: { fontFamily: hpFont(), fontSize: 28 } });
  const hpHeight = hpNumberHeight(size);
  hpText.scale.set(hpHeight / 28);
  hpText.tint = hpFill;
  hpText.anchor.set(0.5, 0.5);
  hpText.position.set(x, y + unitTileHeight * 0.5);
  root.addChild(hpText);
  if (showShield && hasCover(game, unit)) {
    // Cover: a small narrow shield in the cel style (one fill, one shade, dark contour), top-right of the unit.
    const shield = new Graphics();
    const s = size * 0.11;
    const sx = x + size * 0.27, sy = y - unitTileHeight * UNIT_HEIGHT * 0.85;
    const w = 0.78;
    const outlinePoints = [sx - s * w, sy - s, sx + s * w, sy - s, sx + s * w, sy + s * 0.15, sx, sy + s, sx - s * w, sy + s * 0.15];
    shield.poly(outlinePoints).fill(0x4a9fe0);
    shield.poly([sx, sy - s, sx + s * w, sy - s, sx + s * w, sy + s * 0.15, sx, sy + s]).fill({ color: 0x2c6fb0 });
    shield.poly(outlinePoints).stroke({ color: 0x0d1520, width: s * 0.32, join: "round" });
    root.addChild(shield);
  }
}

/** `group`: the events played together — a framework strike hits every unit in its zone at once. */
type ActiveCombat = { event: CombatEvent; started: number; group: CombatEvent[] };
type ActiveResource = { event: ResourceEvent; started: number };
type ActiveIncome = { event: IncomeEvent; started: number; arrived: number };
type Transformation = { started: number; previous: Base };
/**
 * Sprites animated by the always-running ticker, without redrawing the scene (that runs only while something on the
 * map moves). A badge bobs; with `animate`, the sprite runs its own loop (sweat drops, a pulsing hint).
 */
/**
 * Speed boost as an afterimage made from the unit's own sprite (no extra art). While the unit moves, three cyan copies
 * trail behind it on the spots it just passed, each fainter; at rest one translucent clone breathes just behind it.
 * Trails are screen positions per unit, kept only for rendering (no game state).
 */
const speedTrails = new Map<string, Array<{ x: number; y: number; t: number }>>();
const GHOST_STEPS = [70, 140, 210];
function drawSpeedGhosts(root: Container, unit: Unit, character: Sprite, x: number, y: number, size: number, floatingIcons?: FloatingIcon[]): void {
  const now = performance.now();
  const trail = (speedTrails.get(unit.id) ?? []).filter((point) => now - point.t < 400);
  const last = trail.at(-1);
  const stepped = !last || Math.hypot(last.x - x, last.y - y) > 0.5;
  if (stepped) trail.push({ x, y, t: now });
  speedTrails.set(unit.id, trail);
  const ghost = (alpha: number) => {
    const copy = new Sprite(character.texture);
    copy.anchor.copyFrom(character.anchor);
    copy.scale.copyFrom(character.scale);
    copy.tint = 0x7ff6ff;
    copy.alpha = alpha;
    root.addChild(copy);
    return copy;
  };
  // Moving = this frame moved it and the previous frame did too (a redraw after it stopped shows the resting clone).
  const moving = stepped && trail.length > 1 && now - trail[trail.length - 2].t < 150;
  if (moving) {
    GHOST_STEPS.forEach((delay, index) => {
      // The newest recorded point at least `delay` ms old: where the unit was a moment ago.
      const point = [...trail].reverse().find((entry) => now - entry.t >= delay) ?? trail[0];
      if (Math.hypot(point.x - x, point.y - y) < 1) return;
      ghost(0.42 - index * 0.13).position.set(point.x, point.y);
    });
    return;
  }
  const clone = ghost(0.25);
  clone.position.set(x - size * 0.16, y);
  floatingIcons?.push({ sprite: clone, y, phase: 0, amplitude: 0, animate: (time) => {
    const wave = 0.5 + 0.5 * Math.sin(time / 420);
    clone.x = x - size * (0.1 + 0.12 * wave);
    clone.alpha = 0.14 + 0.16 * wave;
  } });
}

/** `rotation`: the sprite's own turn (an arrow flipped to point up); the bob only wobbles around it. */
type FloatingIcon = { sprite: Container; y: number; phase: number; amplitude: number; rotation?: number; animate?: (now: number) => void };

function drawStaticWorld(
  root: Container,
  app: Application,
  game: GameState,
  art: GameArt,
  revealMap: boolean,
): void {
  clearLayer(root);
  const grid = createIsometricGrid(app.screen.width, app.screen.height, game.size);
  const tiles = [...game.tiles].sort((a, b) => a.x + a.y - b.x - b.y);
  tiles.forEach((tile, index) => drawTile(root, grid, game, tile, index, art, revealMap));
  // Cables lie on the ground: under trees, bridges and other tile objects.
  drawCables(root, grid, game, art, revealMap);
  tiles.forEach((tile, index) => drawTileDetails(root, grid, game, tile, index, art, revealMap));
}

function drawResourceEffect(root: Container, grid: ReturnType<typeof createIsometricGrid>, game: GameState, art: GameArt, active: ActiveResource, now: number, zoom: number): void {
  const progress = (now - active.started) / RESOURCE_DURATION;
  const target = tileCenter(grid, active.event.x, active.event.y);
  const base = game.bases.find((entry) => entry.id === active.event.baseId);
  if (progress < 0.65) {
    const smoke = addWorldSprite(root, art.smoke, target.x, target.y + grid.tileHeight * 0.5, grid.tileWidth * 2, grid.tileHeight * 3);
    smoke.alpha = Math.min(1, progress * 12, (0.65 - progress) * 4);
  }
  const effect = new Graphics();
  if (progress < 0.65) {
    const t = progress / 0.65;
    for (let i = 0; i < 7; i++) {
      const angle = i * Math.PI * 2 / 7;
      const radius = grid.tileWidth * (0.25 + t * 0.65);
      effect.circle(target.x + Math.cos(angle) * radius, target.y - grid.tileHeight + Math.sin(angle) * radius * 0.5, grid.tileWidth * (0.18 + t * 0.16))
        .fill({ color: 0xffffff, alpha: 0.8 * (1 - t) });
    }
  }
  if (base && progress >= 0.48) {
    const destination = tileCenter(grid, base.x, base.y);
    for (let i = 0; i < active.event.progress; i++) {
      const phase = resourceStarProgress(now - active.started, i);
      const star = new Sprite(art.resourceStar);
      star.anchor.set(0.5);
      fitSprite(star, 7 / zoom, 7 / zoom);
      star.position.set(
        target.x + (destination.x - target.x) * phase,
        target.y + (destination.y - target.y) * phase - Math.sin(phase * Math.PI) * 20 / zoom,
      );
      star.alpha = 1 - phase * 0.5;
      root.addChild(star);
    }
  }
  root.addChild(effect);
}

function drawIncomeEffect(root: Container, grid: ReturnType<typeof createIsometricGrid>, active: ActiveIncome, wallet: { x: number; y: number }, now: number, zoom: number): void {
  if (Number.isNaN(active.started)) return;
  const source = tileCenter(grid, active.event.x, active.event.y);
  const coins = new Graphics();
  for (let i = 0; i < incomeCoinCount(active.event.amount); i++) {
    const t = incomeCoinProgress(now - active.started, i);
    if (t <= 0 || t >= 1) continue;
    coins.circle(source.x + (wallet.x - source.x) * t, source.y + (wallet.y - source.y) * t - Math.sin(t * Math.PI) * 35 / zoom, 4 / zoom)
      .fill({ color: 0xffd25c }).stroke({ color: 0x8c5c24, width: 1.5 / zoom });
  }
  root.addChild(coins);
}

function drawCombat(
  root: Container,
  grid: ReturnType<typeof createIsometricGrid>,
  game: GameState,
  art: GameArt,
  event: CombatEvent,
  progress: number,
): void {
  const { attacker, defender } = event;
  // A thrown iced coffee flies even at point-blank range.
  const melee = gridDistance(attacker, defender) === 1 && !event.item;
  if (event.lethal) {
    if (attacker.faction === "lorgoshki" && !melee && progress < 0.68) {
      const from = unitPlacement(grid, game, attacker);
      const to = unitPlacement(grid, game, defender);
      const travel = Math.min(1, progress / 0.6);
      const latte = new Sprite(art.icedLatte);
      latte.anchor.set(0.5);
      latte.position.set(from.x + (to.x - from.x) * travel,
        from.y + (to.y - from.y) * travel - grid.tileHeight * 0.85 - Math.sin(travel * Math.PI) * grid.tileHeight);
      fitSprite(latte, grid.tileWidth * 0.54, grid.tileWidth * 0.75);
      root.addChild(latte);
    }
    const attackerPosition = event.advance ? advancePosition(attacker, defender, progress) : attacker;
    if (event.item !== "framework") drawUnit(root, grid, attacker, game, art, false, attackerPosition, true);
    const point = tileCenter(grid, defender.x, defender.y);
    if (defender.faction === "robots") {
      if (progress < 0.25) drawUnit(root, grid, defender, game, art, false, defender, true);
      for (let i = 0; i < 12; i++) {
        const angle = i * Math.PI * 2 / 12 + event.id;
        const spark = new Sprite(art.electricSpark);
        spark.anchor.set(0.5);
        spark.position.set(point.x + Math.cos(angle) * grid.tileWidth * progress * 1.5,
          point.y - grid.tileHeight + Math.sin(angle) * grid.tileHeight * progress * 2);
        spark.rotation = angle;
        spark.alpha = 1 - progress;
        fitSprite(spark, grid.tileWidth * 0.4, grid.tileHeight * 0.8);
        root.addChild(spark);
      }
    } else {
      const position = fleePosition(attacker, defender, game.size, progress);
      drawUnit(root, grid, defender, game, art, false, position, true, false);
      const location = tileCenter(grid, position.x, position.y);
      const geese = addWorldSprite(root, art.geese, location.x - grid.tileWidth * 0.6, location.y + grid.tileHeight * 0.25, grid.tileWidth * 0.6, grid.tileHeight);
      geese.alpha = Math.min(1, progress * 3);
      const face = new Text({ text: "☹", style: { fontFamily: "Arial", fontSize: grid.tileWidth * 0.4, fill: 0xffd75a, stroke: { color: 0x56391e, width: 2 } } });
      face.anchor.set(0.5, 1);
      face.position.set(location.x, location.y - grid.tileHeight * 2.7);
      root.addChild(face);
      for (let i = 0; i < 2; i++) {
        const tear = new Sprite(art.sweat);
        const tearProgress = Math.min(1, Math.max(0, (progress - 0.16 - i * 0.12) / 0.5));
        tear.anchor.set(0.5);
        tear.position.set(location.x + (i ? 1 : -1) * grid.tileWidth * 0.12,
          location.y - grid.tileHeight * (2.35 - tearProgress * 0.42));
        tear.alpha = Math.sin(tearProgress * Math.PI);
        fitSprite(tear, grid.tileWidth * 0.16, grid.tileHeight * 0.42);
        root.addChild(tear);
      }
    }
    return;
  }
  const lunge = melee ? Math.sin(Math.PI * Math.min(progress / 0.75, 1)) * 0.55 : 0;
  const attackerPosition = {
    x: attacker.x + (defender.x - attacker.x) * lunge,
    y: attacker.y + (defender.y - attacker.y) * lunge,
  };
  drawUnit(root, grid, defender, game, art, false, defender, true);
  // A framework stays where it is (drawn with the other units): its shot and wave are a pulse.
  if (event.item !== "framework") drawUnit(root, grid, attacker, game, art, false, attackerPosition, true);
  const from = unitPlacement(grid, game, attacker, attackerPosition);
  const to = unitPlacement(grid, game, defender);
  const iconSize = grid.tileWidth * 0.3;
  if ((attacker.faction === "robots" || !melee) && event.item !== "framework" && progress < 0.68) {
    const travel = Math.min(1, progress / 0.6);
    const x = from.x + (to.x - from.x) * travel;
    const y = from.y + (to.y - from.y) * travel - grid.tileHeight * 0.85 - Math.sin(travel * Math.PI) * grid.tileHeight;
    if (event.item === "stun") {
      // A support call flies to the target.
      const shot = new Sprite(art.iconStunned);
      shot.anchor.set(0.5);
      shot.position.set(x, y);
      fitSprite(shot, iconSize * 2, iconSize * 2);
      root.addChild(shot);
    } else if (attacker.faction === "lorgoshki") {
      const latte = new Sprite(art.icedLatte);
      latte.anchor.set(0.5);
      latte.position.set(x, y);
      fitSprite(latte, iconSize * 1.8, iconSize * 2.5);
      root.addChild(latte);
    } else {
      for (let i = 0; i < 12; i++) {
        const random = (offset: number) => {
          const value = Math.sin(event.id * 83.3 + i * 19.17 + offset * 31.7) * 43758.5453;
          return value - Math.floor(value);
        };
        const delay = random(1) * 0.17;
        const flight = Math.max(0, Math.min(1, (progress - delay) / (0.6 - delay)));
        const spread = Math.sin(flight * Math.PI);
        const binary = new Text({ text: random(2) > 0.5 ? "1" : "0", resolution: Math.max(3, (window.devicePixelRatio || 1) * 2.2), style: { fontFamily: "monospace", fontWeight: "bold", fontSize: Math.max(8, iconSize * (0.7 + random(3) * 0.5)), fill: 0x48faff, stroke: { color: 0x0b3564, width: 2 } } });
        binary.anchor.set(0.5);
        binary.position.set(from.x + (to.x - from.x) * flight + (random(4) - 0.5) * grid.tileWidth * spread,
          from.y + (to.y - from.y) * flight - grid.tileHeight * 0.85 + (random(5) - 0.8) * grid.tileHeight * 2 * spread);
        binary.alpha = flight > 0 && flight < 1 ? 1 : 0;
        root.addChild(binary);
      }
    }
  }
  const impact = melee ? 0.38 : 0.6;
  if (progress >= impact) {
    const fade = Math.min(1, (1 - progress) / 0.2);
    const effects = new Graphics();
    effects.alpha = fade;
    if (defender.faction === "robots") {
      for (let i = 0; i < 8; i++) {
        const random = (offset: number) => {
          const value = Math.sin(event.id * 83.3 + i * 19.17 + offset * 31.7) * 43758.5453;
          return value - Math.floor(value);
        };
        const start = impact + random(1) * (1 - impact) * 0.65;
        const life = (progress - start) / (0.1 + random(2) * 0.15);
        if (life < 0 || life > 1) continue;
        const spark = new Sprite(art.electricSpark);
        spark.anchor.set(0.5);
        spark.position.set(to.x + (random(3) - 0.5) * grid.tileWidth,
          to.y - random(4) * grid.tileHeight * 2);
        spark.rotation = (random(5) - 0.5) * 2;
        spark.alpha = Math.sin(life * Math.PI) * fade;
        fitSprite(spark, iconSize * 1.5, iconSize * 1.5);
        root.addChild(spark);
      }
    } else if (event.item === "stun") {
      // The call got through: the stun badge pops over the target.
      const pop = Math.min(1, (progress - impact) / 0.15);
      const badge = addWorldSprite(root, art.iconStunned, to.x, to.y - grid.tileHeight * 2.3, iconSize * 2.4 * pop, iconSize * 2.4 * pop);
      badge.alpha = fade;
    } else {
      const x = to.x + iconSize;
      const y = to.y - grid.tileHeight * 2.4 - (progress - impact) * iconSize;
      const r = iconSize * 0.65;
      effects.circle(x, y, r).fill(0xffe66d).stroke({ color: 0x7d4a2d, width: Math.max(1, r * 0.1) });
      effects.circle(x - r * 0.32, y - r * 0.15, r * 0.09).fill(0x523b31);
      effects.circle(x + r * 0.32, y - r * 0.15, r * 0.09).fill(0x523b31);
      effects.moveTo(x - r * 0.35, y + r * 0.45).quadraticCurveTo(x, y + r * 0.05, x + r * 0.35, y + r * 0.45)
        .stroke({ color: 0x523b31, width: Math.max(1, r * 0.12) });
    }
    root.addChild(effects);
  }
}

function drawLatest(
  root: Container,
  world: Container,
  app: Application,
  game: GameState,
  selected: Props["selected"],
  selectedUnitId: Props["selectedUnitId"],
  art: GameArt,
  zoom = 1.35,
  animatedPositions: Map<string, { x: number; y: number }> = new Map(),
  pan = { x: 0, y: 0 },
  combat?: { event: CombatEvent; progress: number; group: CombatEvent[] },
  selectedCityId: string | null = null,
  language: Props["language"] = "en",
  transformations: Map<string, Transformation> = new Map(),
  revealMap = false,
  activeResources: ActiveResource[] = [],
  activeIncome: ActiveIncome[] = [],
  wallet = { x: app.screen.width, y: 0 },
  fogReveals: Map<number, number> = new Map(),
  floatingIcons: FloatingIcon[] = [],
  couriers: ActiveCourier[] = [],
  overlay: MapOverlay = {},
  pulses: ActivePulse[] = [],
  heals: ActiveHeal[] = [],
): void {
  const combatGroup = combat?.group ?? [];
  /** Units drawn by the combat animation instead of the usual pass (a framework itself stays in place). */
  const fighting = new Set(combatGroup.flatMap((event) => (event.item === "framework" ? [event.defender.id] : [event.attacker.id, event.defender.id])));
  const struck = new Set(combatGroup.map((event) => event.defender.id));
  clearLayer(root);
  floatingIcons.length = 0;
  outlineWidth = 1.6 / zoom;
  worldTextResolution = Math.min(32, Math.max(1, zoom * app.renderer.resolution));
  world.pivot.set(app.screen.width / 2, app.screen.height / 2);
  world.position.set(app.screen.width / 2 + pan.x, app.screen.height / 2 + pan.y);
  world.scale.set(zoom);
  root.pivot.set(app.screen.width / 2, app.screen.height / 2);
  root.position.set(app.screen.width / 2 + pan.x, app.screen.height / 2 + pan.y);
  root.scale.set(zoom);
  const grid = createIsometricGrid(app.screen.width, app.screen.height, game.size);
  const city = game.bases.find((base) => base.id === selectedCityId && base.owner !== null);
  if (city) {
    const outline = new Graphics();
    for (const tile of territoryEdges(game, city)) {
      const { x, y } = tileCenter(grid, tile.x, tile.y);
      const vertices = [
        { x, y: y - grid.tileHeight },
        { x: x + grid.tileWidth, y },
        { x, y: y + grid.tileHeight },
        { x: x - grid.tileWidth, y },
      ];
      const start = vertices[tile.edge];
      const end = vertices[(tile.edge + 1) % 4];
      outline.moveTo(start.x, start.y).lineTo(end.x, end.y)
        .stroke({ color: city.owner === game.playerFaction ? 0xffe26e : 0xff5555, alpha: 0.95, width: grid.tileWidth * 0.08 });
    }
    root.addChild(outline);
  }
  const playerUnit = game.units.find((unit) => unit.id === selectedUnitId && unit.faction === game.playerFaction);
  if (selected) {
    const center = tileCenter(grid, selected.x, selected.y);
    const marker = new Graphics();
    marker.poly(diamond(center.x, center.y, grid.tileWidth * 0.94, grid.tileHeight * 0.94))
      .stroke({ color: 0xffffff, alpha: 0.94, width: 2 / zoom });
    root.addChild(marker);
  }
  // Courier order preview: tiles within 2 of a rover the player can see (a delivery there is ruined).
  if (overlay.roverZones || overlay.roverZoneAround) {
    const rovers: Array<{ x: number; y: number }> = overlay.roverZones
      ? game.units.filter((unit) => unit.kind === "rover" && unit.faction !== game.playerFaction && isUnitVisibleTo(game, game.playerFaction, unit))
      : [];
    if (overlay.roverZoneAround) rovers.push(overlay.roverZoneAround);
    const zone = new Graphics();
    for (const tile of game.tiles) {
      if (!rovers.some((rover) => gridDistance(rover, tile) <= ROVER_RADIUS)) continue;
      const { x, y } = tileCenter(grid, tile.x, tile.y);
      const faint = overlay.roverZoneFaint && !overlay.roverZones;
      polygon(zone, diamond(x, y, grid.tileWidth * 0.9, grid.tileHeight * 0.9), faint ? 0xff8a5a : 0xff2a3a, faint ? 0.14 : 0.5);
      zone.poly(diamond(x, y, grid.tileWidth * 0.9, grid.tileHeight * 0.9)).stroke({ color: 0xff8a8a, width: 1.5 / zoom, alpha: faint ? 0.45 : 0.9 });
    }
    root.addChild(zone);
  }
  for (const cell of overlay.throwTargets ?? []) {
    const { x, y } = tileCenter(grid, cell.x, cell.y);
    const marker = new Graphics();
    // Full-tile diamond: its corners stay visible around a company building or a unit standing on the target.
    polygon(marker, diamond(x, y, grid.tileWidth * 0.96, grid.tileHeight * 0.96), 0xff9a1f, 0.42);
    marker.poly(diamond(x, y, grid.tileWidth * 0.96, grid.tileHeight * 0.96)).stroke({ color: 0xffd28a, width: 3 / zoom, alpha: 1 });
    root.addChild(marker);
  }
  // Framework: pale reach (any tile 1–3 away, fog included), then the chosen 3×3 zone — the centre hits hardest.
  if (overlay.strikeRange?.length) {
    const reach = new Graphics();
    for (const cell of overlay.strikeRange) {
      const { x, y } = tileCenter(grid, cell.x, cell.y);
      polygon(reach, diamond(x, y, grid.tileWidth * 0.86, grid.tileHeight * 0.86), 0xff3b30, 0.34);
      reach.poly(diamond(x, y, grid.tileWidth * 0.86, grid.tileHeight * 0.86)).stroke({ color: 0xff8a7a, width: 1.2 / zoom, alpha: 0.8 });
    }
    root.addChild(reach);
  }
  if (overlay.strikeZone) {
    const zone = new Graphics();
    for (const cell of overlay.strikeZone.cells) {
      const center = cell.x === overlay.strikeZone.center.x && cell.y === overlay.strikeZone.center.y;
      const { x, y } = tileCenter(grid, cell.x, cell.y);
      polygon(zone, diamond(x, y, grid.tileWidth * 0.94, grid.tileHeight * 0.94), center ? 0xd23cff : 0xa35cff, center ? 0.6 : 0.34);
      zone.poly(diamond(x, y, grid.tileWidth * 0.94, grid.tileHeight * 0.94)).stroke({ color: 0xf0c8ff, width: (center ? 3 : 1.5) / zoom, alpha: 0.95 });
    }
    root.addChild(zone);
  }

  // Back to front: a building nearer the camera (larger x + y) covers the ones behind it.
  const basesByDepth = [...game.bases].sort((a, b) => a.x + a.y - b.x - b.y || a.x - b.x);
  for (const base of basesByDepth) {
    const transformation = transformations.get(base.id);
    const frame = transformation ? transformationFrame(performance.now() - transformation.started) : undefined;
    if (revealMap || game.tiles[base.y * game.size + base.x]?.explored || base.owner === game.playerFaction) {
      const building = new Container();
      building.x = (frame?.shake ?? 0) * grid.tileWidth * 0.1;
      drawBase(building, grid, game, transformation && frame?.previous ? transformation.previous : base, art);
      root.addChild(building);
    }
    if (frame && (revealMap || game.tiles[base.y * game.size + base.x]?.explored || base.owner === game.playerFaction)) {
      const { x, y } = tileCenter(grid, base.x, base.y);
      const smoke = addWorldSprite(root, art.smoke, x, y + grid.tileHeight * 0.5, grid.tileWidth * 2.3, grid.tileHeight * 3.5);
      smoke.alpha = frame.flash * 0.85;
    }
  }
  // Move targets go over the buildings (a tall company must not hide the tile behind it) but under the units.
  // While aiming a throw, only the throw targets are lit.
  if (selected && !city && playerUnit && !playerUnit.moved && !playerUnit.attacked && !overlay.throwTargets?.length) {
    const markers = new Graphics();
    for (const tile of game.tiles) {
      if (!canMoveTo(game, playerUnit, tile)) continue;
      const { x, y } = tileCenter(grid, tile.x, tile.y);
      polygon(markers, diamond(x, y, grid.tileWidth * 0.55, grid.tileHeight * 0.55), 0x67efff, 0.45);
      markers.poly(diamond(x, y, grid.tileWidth * 0.55, grid.tileHeight * 0.55))
        .stroke({ color: 0x9dffff, width: 1.4 / zoom, alpha: 0.93 });
    }
    root.addChild(markers);
  }
  for (const unit of game.units) {
    if (unit.id === selectedUnitId) continue;
    if (fighting.has(unit.id)) continue;
    const attackable = Boolean(playerUnit && canAttack(game, playerUnit, unit));
    drawUnit(root, grid, unit, game, art, attackable, animatedPositions.get(unit.id), revealMap, true, floatingIcons);
    if (attackable && playerUnit && playerUnit.kind !== "chatbot" && damage(playerUnit, unit, game) >= unit.hp) {
      // Sweat: the hit would be lethal. Three small drops off the head, looping in the ticker for as long as it shows.
      const { x, y, size, tileHeight } = unitPlacement(grid, game, unit);
      const head = y - tileHeight * UNIT_HEIGHT * 0.85;
      for (let i = 0; i < 3; i++) {
        const drop = new Sprite(art.sweat);
        drop.anchor.set(0.5);
        fitSprite(drop, size * 0.09, tileHeight * 0.22);
        const side = (i - 1) * size * 0.2;
        const offset = i / 3;
        const animate = (now: number) => {
          const cycle = (now / 900 + offset) % 1;
          drop.position.set(x + side * (1 + cycle * 0.4), head + cycle * tileHeight * 0.55);
          drop.alpha = Math.sin(cycle * Math.PI);
        };
        animate(performance.now());
        root.addChild(drop);
        floatingIcons.push({ sprite: drop, y: drop.y, phase: 0, amplitude: 0, animate });
      }
    }
  }
  // Thrown effects on companies: a USB stick and/or a capacity cut over the building.
  for (const base of game.bases) {
    if (!base.usb && !base.capacityCut) continue;
    if (!revealMap && base.owner !== game.playerFaction && !game.tiles[base.y * game.size + base.x]?.explored) continue;
    const { x, y } = tileCenter(grid, base.x, base.y);
    const iconSize = grid.tileWidth * 0.5;
    const effects = [base.usb && art.itemUsb, base.capacityCut && art.itemCapacityCut].filter((texture): texture is Texture => Boolean(texture));
    effects.forEach((texture, index) => {
      const iconX = x + grid.tileWidth * 0.55 + index * iconSize * 0.9, iconY = y - grid.tileHeight * 0.4;
      const icon = addWorldSprite(root, texture, iconX, iconY, iconSize, iconSize);
      floatingIcons.push({ sprite: icon, y: iconY, phase: (base.x * 11 + base.y * 5 + index) * 0.3, amplitude: 2 / zoom });
    });
  }
  const selectedInCombat = Boolean(selectedUnitId && fighting.has(selectedUnitId));
  if (combat && !selectedInCombat) for (const event of combat.group) drawCombat(root, grid, game, art, event, combat.progress);
  for (const base of game.bases) {
    if (!base.owner || (!revealMap && !game.tiles[base.y * game.size + base.x]?.explored && base.owner !== game.playerFaction)) continue;
    const kind = buildingKind(base);
    const layout = buildingLayout(kind, art[kind], grid.tileWidth, grid.tileHeight);
    const { x, y } = tileCenter(grid, base.x, base.y);
    const count = cityCapacity(base);
    const occupied = cityOccupancy(game, base);
    // A share of the tile, like the building under it (a screen-size minimum made it outgrow the company on 24×24).
    const cell = grid.tileWidth * 0.3;
    const gap = grid.tileWidth * 0.1;
    const top = y - art[kind].height * layout.scale * layout.anchorY - cell * 1.3;
    const bar = new Graphics();
    const progress = base.rank >= 4 ? count : base.progress;
    for (let i = 0; i < count; i++) {
      const cellX = x - (count * cell + (count - 1) * gap) / 2 + i * (cell + gap);
      bar.roundRect(cellX, top, cell, cell * 0.62, cell * 0.16)
        .fill(0x243b4c).stroke({ color: 0xffffff, width: 0.65 / zoom });
      bar.circle(cellX + cell / 2, top + cell * 0.31, cell * 0.14)
        .fill(i < occupied ? 0xffdc5d : 0x132331)
        .stroke({ color: i < occupied ? 0xfff0a3 : 0x7d8b8b, width: 0.35 / zoom });
      bar.roundRect(cellX + cell * 0.12, top + cell * 0.49, cell * 0.76, cell * 0.09, 1)
        .fill(i < progress ? 0xffdc5d : 0x132331);
    }
    root.addChild(bar);
  }
  if (playerUnit && !fighting.has(playerUnit.id)) {
    drawUnit(root, grid, playerUnit, game, art, false, animatedPositions.get(playerUnit.id), revealMap, true, floatingIcons);
  }
  if (combat && selectedInCombat) for (const event of combat.group) drawCombat(root, grid, game, art, event, combat.progress);
  // Attack previews after every unit (and its sweat drops), so no other unit covers the numbers.
  if (playerUnit && playerUnit.kind !== "chatbot") {
    for (const unit of game.units) {
      if (unit.id !== playerUnit.id && !fighting.has(unit.id) && canAttack(game, playerUnit, unit)) drawAttackPreview(root, grid, game, playerUnit, unit);
    }
  }
  // Badges over units, after every unit (the selected one too), so no unit covers someone's badge: one row right
  // above each unit's head (actions first, then statuses).
  const badges = unitBadges(game, revealMap, playerUnit ?? undefined);
  for (const unit of game.units) {
    const list = badges.get(unit.id);
    if (!list?.length || struck.has(unit.id)) continue;
    // A badge never tells more than the unit itself: an enemy the player cannot see shows none.
    if (!revealMap && unit.faction !== game.playerFaction && !isUnitVisibleTo(game, game.playerFaction, unit)
      && !list.some((badge) => badge.texture.startsWith("capture"))) continue;
    const frames = badgeFrames(grid, game, unit, list.length, animatedPositions.get(unit.id));
    const phase = (unit.x * 13 + unit.y * 7) * 0.21;
    list.forEach((badge, index) => {
      const frame = frames[index];
      const icon = addWorldSprite(root, art[badge.texture], frame.x, frame.y, frame.size, frame.size, badge.alpha ?? 1);
      // A tappable badge gets the outline; the floating bob then moves the whole outlined group.
      let floating: Container = icon;
      if (badge.tap) {
        root.removeChild(icon);
        floating = root.addChild(outlined(icon));
      }
      if (badge.pulse) floatingIcons.push({ sprite: floating, y: frame.y, phase, amplitude: 0, animate: (now) => { icon.alpha = 0.55 + Math.sin(now / 300) * 0.2; } });
      else floatingIcons.push({ sprite: floating, y: frame.y, phase, amplitude: 2.5 / zoom });
      if (badge.label) {
        // A small digit on the icon's top-right corner, in the same crisp bitmap font as the health numbers.
        const label = new BitmapText({ text: badge.label, style: { fontFamily: hpFont(), fontSize: 28 } });
        label.scale.set((frame.size * 0.42) / 28);
        label.tint = 0xffe46a;
        label.anchor.set(0.5, 0.5);
        label.position.set(frame.x + frame.size * 0.42, frame.y - frame.size * 0.86);
        root.addChild(label);
      }
    });
  }
  for (const [index, started] of fogReveals) {
    const elapsed = performance.now() - started;
    if (elapsed >= FOG_REVEAL_DURATION) {
      fogReveals.delete(index);
      continue;
    }
    const tile = game.tiles[index];
    if (!tile) continue;
    const center = tileCenter(grid, tile.x, tile.y);
    const fog = new Graphics();
    polygon(fog, diamond(center.x, center.y, grid.tileWidth, grid.tileHeight), 0xe9f3f6, fogRevealAlpha(elapsed));
    root.addChild(fog);
  }
  for (const resource of activeResources) drawResourceEffect(root, grid, game, art, resource, performance.now(), zoom);
  for (const income of activeIncome) drawIncomeEffect(root, grid, income, wallet, performance.now(), zoom);
  for (const courier of couriers) drawCourier(root, grid, game, art, courier, performance.now());
  for (const pulse of pulses) drawPulse(root, grid, game, art, pulse, performance.now(), zoom);
  for (const heal of heals) drawHeal(root, grid, game, art, heal, performance.now(), zoom, revealMap);
  if (overlay.tutorialTile) {
    const target = overlay.tutorialTile;
    const below = game.units.some((unit) => unit.x === target.x && unit.y === target.y && Boolean(badges.get(unit.id)?.length));
    drawTutorialPointer(root, grid, target, floatingIcons, zoom, below);
  }
}

/**
 * Attack preview over a target in range: "−damage" and, if it survives and can answer, "↩counterattack"
 * (red with a skull when the answer would kill the attacker). Polytopia-style combat makes the answer matter.
 */
function drawAttackPreview(root: Container, grid: ReturnType<typeof createIsometricGrid>, game: GameState, attacker: Unit, target: Unit): void {
  const dealt = damage(attacker, target, game);
  const survives = dealt < target.hp;
  const back = survives && canCounterattack(game, target, gridDistance(attacker, target))
    ? retaliation(attacker, { ...target, hp: target.hp - dealt }, game) : 0;
  const deadly = back >= attacker.hp;
  const { x, y, size, tileHeight } = unitPlacement(grid, game, target);
  // 30% smaller than the health number under the unit, and scaled with the map exactly like it.
  const fontSize = hpNumberHeight(size) * 0.7;
  const style = (fill: number) => ({ fontFamily: "Arial", fontWeight: "900" as const, fontSize, fill, stroke: { color: 0x111820, width: Math.max(2, fontSize * 0.24), join: "round" as const } });
  const hit = new Text({ text: `−${dealt}`, resolution: worldTextResolution, style: style(0xffe26e) });
  const parts: Text[] = [hit];
  if (back > 0) parts.push(new Text({ text: `↩${back}${deadly ? " ☠" : ""}`, resolution: worldTextResolution, style: style(deadly ? 0xff4d4d : 0xffb0a0) }));
  const gap = fontSize * 0.45;
  const width = parts.reduce((sum, part) => sum + part.width, 0) + gap * (parts.length - 1);
  let left = x - width / 2;
  const top = y - tileHeight * (UNIT_HEIGHT + 0.55);
  const pad = fontSize * 0.25;
  const plate = new Graphics();
  plate.roundRect(left - pad, top - fontSize * 1.2 - pad * 0.5, width + pad * 2, fontSize * 1.2 + pad, pad * 1.5)
    .fill({ color: 0x111820, alpha: 0.72 });
  root.addChild(plate);
  for (const part of parts) {
    part.anchor.set(0, 1);
    part.position.set(left, top);
    left += part.width + gap;
    root.addChild(part);
  }
}

/** Healing: three hearts float up over a Lorgosh, a screwdriver spins over a robot; "+N" rises with them. */
function drawHeal(root: Container, grid: ReturnType<typeof createIsometricGrid>, game: GameState, art: GameArt, heal: ActiveHeal, now: number, zoom: number, revealMap: boolean): void {
  const unit = game.units.find((entry) => entry.id === heal.unitId);
  if (!unit || (!revealMap && !isUnitVisibleTo(game, game.playerFaction, unit))) return;
  const t = Math.min(1, (now - heal.started) / HEAL_DURATION);
  const { x, y, size, tileHeight } = unitPlacement(grid, game, unit);
  const top = y - tileHeight * UNIT_HEIGHT;
  const fade = t < 0.75 ? 1 : 1 - (t - 0.75) / 0.25;
  const icon = size * 0.36;
  if (unit.faction === "lorgoshki") {
    for (let i = 0; i < 3; i++) {
      const local = Math.max(0, Math.min(1, (t - i * 0.14) / 0.7));
      if (local <= 0) continue;
      const heart = new Sprite(art.healHeart);
      heart.anchor.set(0.5);
      heart.position.set(x + (i - 1) * size * 0.2 + Math.sin(local * Math.PI * 2 + i) * size * 0.04, top - local * tileHeight * 0.9);
      fitSprite(heart, icon * (0.8 + local * 0.3), icon * (0.8 + local * 0.3));
      heart.alpha = Math.sin(local * Math.PI) * fade;
      root.addChild(heart);
    }
  } else {
    const tool = new Sprite(art.healScrewdriver);
    tool.anchor.set(0.5);
    tool.position.set(x, top - tileHeight * 0.25 - t * tileHeight * 0.3);
    fitSprite(tool, icon * 1.3, icon * 1.3);
    tool.rotation = t * Math.PI * 4;
    tool.alpha = fade;
    root.addChild(tool);
  }
  const fontSize = Math.max(12 / zoom, Math.min(size * 0.32, 18 / zoom));
  const label = new Text({ text: `+${heal.amount}`, resolution: worldTextResolution, style: { fontFamily: "monospace", fontWeight: "700", fontSize, fill: 0x7dff9a, stroke: { color: 0x0d1520, width: fontSize * 0.28 } } });
  label.anchor.set(0.5, 1);
  label.position.set(x + size * 0.35, top - t * tileHeight * 0.7);
  label.alpha = fade;
  root.addChild(label);
}

/**
 * Scan wave: a diamond ring sweeping out from the auditor to the audit radius, the tiles it passes lit for a moment;
 * every exposed virus flashes with a red ring once the wave reaches it. A spotted virus gets a short red ping.
 */
function drawPulse(root: Container, grid: ReturnType<typeof createIsometricGrid>, game: GameState, art: GameArt, pulse: ActivePulse, now: number, zoom: number): void {
  const { x: cx, y: cy, radius, kind, found, from } = pulse.event;
  const elapsed = now - pulse.started;
  if (kind === "shock") {
    drawShock(root, grid, art, pulse.event, Math.min(1, elapsed / SHOCK_DURATION), zoom);
    return;
  }
  if (kind === "reboot") {
    drawReboot(root, grid, pulse.event, Math.min(1, elapsed / PULSE_DURATION), zoom);
    return;
  }
  // A framework strike: first the shot flies to the chosen tile (as long as a combat's projectile), then the wave.
  const flight = kind === "strike" && from ? STRIKE_FLIGHT : 0;
  const center = tileCenter(grid, cx, cy);
  if (flight && elapsed < flight) {
    const travel = elapsed / flight;
    const start = tileCenter(grid, from!.x, from!.y);
    const shot = new Sprite(art.frameworkStrike);
    shot.anchor.set(0.5);
    shot.position.set(start.x + (center.x - start.x) * travel,
      start.y + (center.y - start.y) * travel - grid.tileHeight * 0.85 * (1 - travel) - Math.sin(travel * Math.PI) * grid.tileHeight * 1.4);
    shot.rotation = travel * Math.PI * 2;
    fitSprite(shot, grid.tileWidth * 0.6, grid.tileWidth * 0.6);
    root.addChild(shot);
    return;
  }
  const t = Math.min(1, (elapsed - flight) / (pulseDuration(pulse.event) - flight));
  const color = kind === "security" ? 0x7df9ff : kind === "strike" ? 0xd23cff : 0xff5a4a;
  const sweep = Math.min(1, t / 0.7);
  // The wave is a circle on the ground (an ellipse 2:1 on screen) that grows until it has passed every tile of the zone.
  // Just past the farthest tile centre of the zone (its corners), not the corners of the corner tiles.
  const maxReach = Math.max(radius + 0.5, radius * Math.SQRT2 + 0.05);
  const reach = (1 - (1 - sweep) ** 2) * maxReach;
  const fade = t < 0.7 ? 1 : 1 - (t - 0.7) / 0.3;
  const wave = new Graphics();
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const tx = cx + dx, ty = cy + dy;
      if (tx < 0 || ty < 0 || tx >= game.size || ty >= game.size) continue;
      const distance = Math.hypot(dx, dy);
      if (distance > reach) continue;
      const front = Math.max(0, 1 - Math.abs(reach - distance - 0.5));
      const { x, y } = tileCenter(grid, tx, ty);
      polygon(wave, diamond(x, y, grid.tileWidth * 0.92, grid.tileHeight * 0.92), color, (0.12 + front * 0.3) * fade);
    }
  }
  const rx = reach * Math.SQRT2 * grid.tileWidth, ry = reach * Math.SQRT2 * grid.tileHeight;
  if (reach > 0) {
    wave.ellipse(center.x, center.y, rx, ry).stroke({ color, width: 3 / zoom, alpha: 0.95 * fade });
    if (kind === "strike") wave.ellipse(center.x, center.y, rx * 0.8, ry * 0.8).stroke({ color: 0xf0c8ff, width: 1.5 / zoom, alpha: 0.7 * fade });
  }
  root.addChild(wave);
  if (kind === "strike") return; // hit units react through their combat events
  for (const id of found) {
    const unit = game.units.find((entry) => entry.id === id);
    if (!unit) continue;
    if (Math.hypot(unit.x - cx, unit.y - cy) > reach) continue;
    const { x, y } = tileCenter(grid, unit.x, unit.y);
    const flash = new Graphics();
    const grow = 1 + Math.sin(now / 90) * 0.12;
    flash.ellipse(x, y, grid.tileWidth * 0.45 * grow, grid.tileHeight * 0.45 * grow).stroke({ color: 0xff3b30, width: 3.5 / zoom, alpha: fade });
    root.addChild(flash);
  }
}

/** Short circuit on an infected cable: a bolt strikes the unit, sparks fly, the HP loss floats up. */
/**
 * Reboot: a green wave runs out from the rebooter along the cleared cable (its segments glow as the front passes,
 * then settle into a fading green), so it is clear the cable works again. A rebooted company gets a green ring.
 */
function drawReboot(root: Container, grid: ReturnType<typeof createIsometricGrid>, event: PulseEvent, t: number, zoom: number): void {
  const cells = event.cells ?? [];
  if (!cells.length) return;
  const origin = { x: event.x, y: event.y };
  const reach = Math.max(1, ...cells.map((cell) => gridDistance(origin, cell)));
  const front = t * (reach + 2);
  const fade = t < 0.75 ? 1 : 1 - (t - 0.75) / 0.25;
  const glow = new Graphics();
  const strength = (cell: { x: number; y: number }) => {
    const passed = front - gridDistance(origin, cell);
    if (passed < 0) return 0;
    return (passed < 1.2 ? 1 - passed / 1.2 * 0.6 : 0.4) * fade;
  };
  for (let i = 1; i < cells.length; i++) {
    const a = cells[i - 1], b = cells[i];
    if (gridDistance(a, b) !== 1) continue; // the next cable starts here
    const power = Math.max(strength(a), strength(b));
    if (power <= 0) continue;
    const pa = tileCenter(grid, a.x, a.y), pb = tileCenter(grid, b.x, b.y);
    glow.moveTo(pa.x, pa.y).lineTo(pb.x, pb.y).stroke({ color: 0x5dff8a, width: grid.tileHeight * 0.75, alpha: power * 0.35, cap: "round" });
    glow.moveTo(pa.x, pa.y).lineTo(pb.x, pb.y).stroke({ color: 0xd8ffe2, width: grid.tileHeight * 0.22, alpha: power * 0.9, cap: "round" });
  }
  if (cells.length === 1) {
    const { x, y } = tileCenter(grid, cells[0].x, cells[0].y);
    const ring = 0.6 + t * 0.5;
    glow.poly(diamond(x, y, grid.tileWidth * ring, grid.tileHeight * ring)).stroke({ color: 0x5dff8a, width: 4 / zoom, alpha: fade });
  }
  root.addChild(glow);
}

function drawShock(root: Container, grid: ReturnType<typeof createIsometricGrid>, art: GameArt, event: PulseEvent, t: number, zoom: number): void {
  const { x, y } = tileCenter(grid, event.x, event.y);
  const fade = t < 0.75 ? 1 : 1 - (t - 0.75) / 0.25;
  const bolt = new Graphics();
  // Two flickers of a zigzag bolt from above onto the unit.
  if (t < 0.18 || (t > 0.26 && t < 0.4)) {
    const top = y - grid.tileHeight * 4.2, bottom = y - grid.tileHeight * 0.6;
    const points: number[] = [];
    for (let i = 0; i <= 6; i++) {
      const k = i / 6;
      const wiggle = i === 0 || i === 6 ? 0 : (i % 2 ? 1 : -1) * grid.tileWidth * 0.18;
      points.push(x + wiggle, top + (bottom - top) * k);
    }
    bolt.poly(points, false).stroke({ color: 0xfff27a, width: 6 / zoom, alpha: 0.5 });
    bolt.poly(points, false).stroke({ color: 0xffffff, width: 2.5 / zoom, alpha: 1 });
  }
  // The infected cable under the unit flashes.
  polygon(bolt, diamond(x, y, grid.tileWidth * 0.9, grid.tileHeight * 0.9), 0xfff27a, 0.35 * fade * (0.6 + 0.4 * Math.sin(t * 40)));
  root.addChild(bolt);
  for (let i = 0; i < 8; i++) {
    const angle = i * Math.PI / 4 + event.id;
    const spread = Math.min(1, t * 2.2);
    const spark = new Sprite(art.electricSpark);
    spark.anchor.set(0.5);
    spark.position.set(x + Math.cos(angle) * grid.tileWidth * 0.6 * spread, y - grid.tileHeight * 1.2 + Math.sin(angle) * grid.tileHeight * 1.1 * spread);
    spark.rotation = angle;
    spark.alpha = (1 - spread * 0.6) * fade;
    fitSprite(spark, grid.tileWidth * 0.32, grid.tileHeight * 0.6);
    root.addChild(spark);
  }
  if (event.amount) {
    const label = new Text({ text: `−${event.amount}`, resolution: worldTextResolution, style: { fontFamily: "Arial", fontWeight: "900", fontSize: Math.max(14 / zoom, grid.tileWidth * 0.42), fill: 0xff5a4a, stroke: { color: 0x1a0d08, width: 4 / zoom } } });
    label.anchor.set(0.5, 1);
    label.position.set(x + grid.tileWidth * 0.35, y - grid.tileHeight * (1.9 + t * 0.6));
    label.alpha = fade;
    root.addChild(label);
  }
}

/** Tutorial pointer: a bright outline on the tile and an arrow above it, drawn over buildings and units. */
/**
 * The coach's pointer: a yellow ring on the tile and a slim arrow. The arrow comes from above, or from below the tile
 * (pointing up) when a unit there has badges, so it never covers the badge the player is told to tap.
 */
function drawTutorialPointer(root: Container, grid: ReturnType<typeof createIsometricGrid>, tile: { x: number; y: number }, floatingIcons: FloatingIcon[], zoom: number, below = false): void {
  const { x, y } = tileCenter(grid, tile.x, tile.y);
  const ring = new Graphics();
  ring.poly(diamond(x, y, grid.tileWidth, grid.tileHeight)).stroke({ color: 0x1b1206, width: 7 / zoom, alpha: 0.55 });
  ring.poly(diamond(x, y, grid.tileWidth, grid.tileHeight)).stroke({ color: 0xffd23f, width: 3.5 / zoom, alpha: 1 });
  root.addChild(ring);
  const size = Math.max(14 / zoom, Math.min(grid.tileWidth * 0.45, 34 / zoom));
  const arrowY = below ? y + grid.tileHeight * 1.15 : y - grid.tileHeight * 2.1;
  const arrow = new Graphics();
  arrow.poly([-size * 0.2, -size, size * 0.2, -size, size * 0.2, -size * 0.45, size * 0.48, -size * 0.45, 0, 0, -size * 0.48, -size * 0.45, -size * 0.2, -size * 0.45])
    .fill({ color: 0xffd23f }).stroke({ color: 0x1b1206, width: 2.5 / zoom });
  arrow.position.set(x, arrowY);
  if (below) arrow.rotation = Math.PI;
  root.addChild(arrow);
  floatingIcons.push({ sprite: arrow, y: arrowY, phase: 0, amplitude: 6 / zoom, rotation: arrow.rotation });
}

const ITEM_ICONS: Record<DeliveryItem, "icedLatte" | "itemUsb" | "itemCapacityCut" | "itemMedkit"> = {
  icedCoffee: "icedLatte", usb: "itemUsb", capacityCut: "itemCapacityCut", medkit: "itemMedkit",
};

/** A courier shows up next to the recipient, the parcel arcs over to it (or a red cross if a rover took it), and it leaves. */
function drawCourier(root: Container, grid: ReturnType<typeof createIsometricGrid>, game: GameState, art: GameArt, active: ActiveCourier, now: number): void {
  const progress = Math.min(1, (now - active.started) / COURIER_DURATION);
  const { event } = active;
  const from = tileCenter(grid, event.from.x, event.from.y);
  const to = tileCenter(grid, event.to.x, event.to.y);
  // Couriers are men and women in turn (by event id: deterministic, no Math.random).
  const courier = new Sprite(event.id % 2 === 0 ? art.courierWoman : art.courierMan);
  courier.anchor.set(0.5, 0.92);
  courier.position.set(from.x, from.y + grid.tileHeight * 0.2);
  fitSprite(courier, grid.tileWidth * 0.9, grid.tileHeight * 2.2);
  courier.alpha = progress < 0.2 ? progress / 0.2 : progress > 0.8 ? (1 - progress) / 0.2 : 1;
  root.addChild(courier);
  const size = grid.tileWidth * 0.45;
  if (event.failed) {
    if (progress > 0.25) {
      const cross = new Text({ text: "✕", style: { fontFamily: "Arial", fontWeight: "700", fontSize: size, fill: 0xff4d4d, stroke: { color: 0x2a0d0d, width: 3 } } });
      cross.anchor.set(0.5);
      cross.position.set(from.x, from.y - grid.tileHeight * 2.4);
      cross.alpha = courier.alpha;
      root.addChild(cross);
    }
    return;
  }
  if (progress < 0.25 || progress > 0.75) return;
  const travel = (progress - 0.25) / 0.5;
  const parcel = new Sprite(art[ITEM_ICONS[event.item]]);
  parcel.anchor.set(0.5);
  parcel.position.set(from.x + (to.x - from.x) * travel, from.y + (to.y - from.y) * travel - grid.tileHeight * 1.2 - Math.sin(travel * Math.PI) * grid.tileHeight);
  fitSprite(parcel, size, size);
  root.addChild(parcel);
}

export default function MapView({ game, selected, selectedUnitId, selectedCityId, language, revealMap, combatEvents, resourceEvents, incomeEvents, movementEvents, courierEvents, pulseEvents, overlay, focusTarget, onFocusArrived, onIncomeArrived, onResourceArrived, onAnimationsFinished, onTileClick, onSelectCoffee, onCapture, onCollectCoins, onPromote, onUnitAction }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const appRef = useRef<Application | null>(null);
  const rootRef = useRef<Container | null>(null);
  const worldRef = useRef<Container | null>(null);
  const callbackRef = useRef(onTileClick);
  const coffeeRef = useRef(onSelectCoffee);
  const incomeArrivedRef = useRef(onIncomeArrived);
  const resourceArrivedRef = useRef(onResourceArrived);
  const animationsFinishedRef = useRef(onAnimationsFinished);
  const focusArrivedRef = useRef(onFocusArrived);
  const captureRef = useRef(onCapture);
  const collectCoinsRef = useRef(onCollectCoins);
  const promoteRef = useRef(onPromote);
  const unitActionRef = useRef(onUnitAction);
  const selectedRef = useRef(selected);
  const selectedUnitIdRef = useRef(selectedUnitId);
  const selectedCityIdRef = useRef(selectedCityId);
  const languageRef = useRef(language);
  const revealMapRef = useRef(revealMap);
  const gameRef = useRef(game);
  const artRef = useRef<GameArt | null>(null);
  const zoomRef = useRef(1.35);
  const zoomSetterRef = useRef<(zoom: number) => void>(() => undefined);
  const drawRef = useRef<() => void>(() => undefined);
  const previousUnitsRef = useRef(new Map<string, { x: number; y: number }>());
  const previousUnitBoostsRef = useRef(new Map<string, boolean>());
  const previousUnitHealthRef = useRef(new Map<string, { hp: number; kind: UnitKind }>());
  const activeHealsRef = useRef<ActiveHeal[]>([]);
  const previousBasesRef = useRef(new Map<string, Base>());
  const transformationsRef = useRef(new Map<string, Transformation>());
  const animationsRef = useRef(new Map<string, { from: { x: number; y: number }; to: { x: number; y: number }; path?: Array<{ x: number; y: number }>; started: number; duration?: number }>());
  const lastMovementIdRef = useRef(0);
  const combatQueueRef = useRef<CombatEvent[]>([]);
  const activeCombatRef = useRef<ActiveCombat | null>(null);
  const lastCombatIdRef = useRef(0);
  const lastPositionCombatIdRef = useRef(0);
  const lastResourceIdRef = useRef(0);
  const activeResourcesRef = useRef<ActiveResource[]>([]);
  const lastIncomeIdRef = useRef(0);
  const activeIncomeRef = useRef<ActiveIncome[]>([]);
  const fogRevealsRef = useRef(new Map<number, number>());
  const previousExploredRef = useRef<Map<number, boolean> | null>(null);
  const floatingIconsRef = useRef<FloatingIcon[]>([]);
  const activeCouriersRef = useRef<ActiveCourier[]>([]);
  const lastCourierIdRef = useRef(0);
  const activePulsesRef = useRef<ActivePulse[]>([]);
  const lastPulseIdRef = useRef(0);
  const overlayRef = useRef(overlay);
  const panRef = useRef({ x: 0, y: 0 });
  const cameraRef = useRef<{ id: number; from: { x: number; y: number }; to: { x: number; y: number }; started: number } | null>(null);
  const dragRef = useRef<{ pointerId: number; x: number; y: number; panX: number; panY: number; moved: boolean } | null>(null);
  const pointerPositionsRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchStartRef = useRef<{ distance: number; zoom: number; world: { x: number; y: number } } | null>(null);
  const [zoom, setZoom] = useState(1.35);
  const [ready, setReady] = useState(false);
  const [loadingProgress, setLoadingProgress] = useState(0);
  const [loadingError, setLoadingError] = useState<string | null>(null);
  const [clouds] = useState(() => Array.from({ length: 6 }, () => ({
    top: `${Math.round(Math.random() * 85)}%`,
    width: `${10 + Math.round(Math.random() * 10)}%`,
    animationDuration: `${60 + Math.round(Math.random() * 50)}s`,
    animationDelay: `${-Math.round(Math.random() * 100)}s`,
  })));

  useEffect(() => { callbackRef.current = onTileClick; }, [onTileClick]);
  useEffect(() => { coffeeRef.current = onSelectCoffee; }, [onSelectCoffee]);
  useEffect(() => { incomeArrivedRef.current = onIncomeArrived; }, [onIncomeArrived]);
  useEffect(() => { resourceArrivedRef.current = onResourceArrived; }, [onResourceArrived]);
  useEffect(() => { animationsFinishedRef.current = onAnimationsFinished; }, [onAnimationsFinished]);
  useEffect(() => { focusArrivedRef.current = onFocusArrived; }, [onFocusArrived]);
  useEffect(() => { captureRef.current = onCapture; }, [onCapture]);
  useEffect(() => { collectCoinsRef.current = onCollectCoins; }, [onCollectCoins]);
  useEffect(() => { promoteRef.current = onPromote; }, [onPromote]);
  useEffect(() => { unitActionRef.current = onUnitAction; }, [onUnitAction]);
  useEffect(() => { selectedRef.current = selected; }, [selected]);
  useEffect(() => { overlayRef.current = overlay; }, [overlay]);
  useEffect(() => {
    const incoming = courierEvents.filter((event) => event.id > lastCourierIdRef.current);
    if (incoming.length) {
      activeCouriersRef.current.push(...incoming.map((event) => ({ event, started: performance.now() })));
      lastCourierIdRef.current = incoming[incoming.length - 1].id;
    }
  }, [courierEvents]);
  useEffect(() => {
    const incoming = pulseEvents.filter((event) => event.id > lastPulseIdRef.current);
    if (incoming.length) {
      activePulsesRef.current.push(...incoming.map((event) => ({ event, started: performance.now() })));
      lastPulseIdRef.current = incoming[incoming.length - 1].id;
    }
  }, [pulseEvents]);
  useEffect(() => { selectedUnitIdRef.current = selectedUnitId; }, [selectedUnitId]);
  useEffect(() => { selectedCityIdRef.current = selectedCityId; }, [selectedCityId]);
  useEffect(() => { languageRef.current = language; }, [language]);
  useEffect(() => { revealMapRef.current = revealMap; }, [revealMap]);
  useEffect(() => { gameRef.current = game; }, [game]);
  useEffect(() => { zoomRef.current = zoom; }, [zoom]);
  useEffect(() => {
    zoomSetterRef.current = (nextZoom) => {
      zoomRef.current = nextZoom;
      setZoom(nextZoom);
      drawRef.current();
    };
  }, []);

  useEffect(() => {
    const app = appRef.current;
    if (!focusTarget || !app) return;
    const grid = createIsometricGrid(app.screen.width, app.screen.height, gameRef.current.size);
    const target = tileCenter(grid, focusTarget.x, focusTarget.y);
    cameraRef.current = {
      id: focusTarget.id,
      from: { ...panRef.current },
      to: { x: (app.screen.width / 2 - target.x) * zoomRef.current, y: (app.screen.height / 2 - target.y) * zoomRef.current },
      started: performance.now(),
    };
  }, [focusTarget, ready]);

  useEffect(() => {
    const world = worldRef.current;
    const app = appRef.current;
    const art = artRef.current;
    if (ready && world && app && art) drawStaticWorld(world, app, game, art, revealMap);
  }, [game, ready, revealMap]);

  useEffect(() => {
    const incoming = combatEvents.filter((event) => event.id > lastCombatIdRef.current);
    if (incoming.length) {
      combatQueueRef.current.push(...incoming);
      lastCombatIdRef.current = incoming[incoming.length - 1].id;
      const lethal = [...incoming].reverse().find((event) => event.lethal);
      const app = appRef.current;
      if (lethal && app) {
        const target = lethal.counterattack ? lethal.attacker : lethal.defender;
        const grid = createIsometricGrid(app.screen.width, app.screen.height, gameRef.current.size);
        const center = tileCenter(grid, target.x, target.y);
        cameraRef.current = {
          id: 0,
          from: { ...panRef.current },
          to: {
            x: (app.screen.width / 2 - center.x) * zoomRef.current,
            y: (app.screen.height / 2 - center.y) * zoomRef.current,
          },
          started: performance.now(),
        };
      }
    }
  }, [combatEvents]);

  useEffect(() => {
    const incoming = resourceEvents.filter((event) => event.id > lastResourceIdRef.current);
    if (incoming.length) {
      activeResourcesRef.current.push(...incoming.map((event) => ({ event, started: performance.now() })));
      lastResourceIdRef.current = incoming[incoming.length - 1].id;
    }
  }, [resourceEvents]);

  useEffect(() => {
    const incoming = incomeEvents.filter((event) => event.id > lastIncomeIdRef.current);
    if (incoming.length) {
      // The clock starts on the first animation frame, not now: the state update that brings the event takes a while,
      // and the coins would otherwise appear halfway and jerk forward.
      activeIncomeRef.current.push(...incoming.map((event) => ({ event, started: Number.NaN, arrived: 0 })));
      lastIncomeIdRef.current = incoming[incoming.length - 1].id;
    }
  }, [incomeEvents]);

  useEffect(() => {
    const previous = previousUnitsRef.current;
    const previousBoosts = previousUnitBoostsRef.current;
    const now = performance.now();
    const previousExplored = previousExploredRef.current;
    if (previousExplored) {
      game.tiles.forEach((tile, index) => {
        if (!previousExplored.get(index) && tile.explored) fogRevealsRef.current.set(index, now);
      });
    }
    previousExploredRef.current = new Map(game.tiles.map((tile, index) => [index, tile.explored]));
    for (const unit of game.units) {
      const oldPosition = previous.get(unit.id);
      const combatAdvance = combatEvents.some((event) => event.id > lastPositionCombatIdRef.current && event.advance && event.attacker.id === unit.id);
      if (!combatAdvance && unit.faction === game.playerFaction && oldPosition && (oldPosition.x !== unit.x || oldPosition.y !== unit.y)) {
        animationsRef.current.set(unit.id, { from: oldPosition, to: { x: unit.x, y: unit.y }, started: now });
      } else if (unit.coffeeMovementBoost && !previousBoosts.get(unit.id)) {
        animationsRef.current.set(unit.id, {
          from: { x: unit.x, y: unit.y },
          to: { x: unit.x, y: unit.y },
          started: now,
          duration: 900,
        });
      }
    }
    let start = Math.max(now, ...Array.from(animationsRef.current.values(), (animation) => animation.duration ? now : animation.started + 220));
    const incoming = movementEvents.filter((event) => event.id > lastMovementIdRef.current);
    for (const event of incoming) {
      if (game.units.some((unit) => unit.id === event.unitId)) {
        animationsRef.current.set(event.unitId, { from: event.from, to: event.to, path: event.path, started: start });
        start += 220;
      }
      lastMovementIdRef.current = event.id;
    }
    previousUnitsRef.current = new Map(game.units.map((unit) => [unit.id, { x: unit.x, y: unit.y }]));
    previousUnitBoostsRef.current = new Map(game.units.map((unit) => [unit.id, unit.coffeeMovementBoost ?? false]));
    // Health going up without a promotion is a heal: show where it happened.
    for (const unit of game.units) {
      const before = previousUnitHealthRef.current.get(unit.id);
      if (before && before.kind === unit.kind && unit.hp > before.hp) activeHealsRef.current.push({ unitId: unit.id, amount: unit.hp - before.hp, started: now });
    }
    previousUnitHealthRef.current = new Map(game.units.map((unit) => [unit.id, { hp: unit.hp, kind: unit.kind }]));
    if (combatEvents.length) lastPositionCombatIdRef.current = combatEvents[combatEvents.length - 1].id;
    for (const base of game.bases) {
      const previous = previousBasesRef.current.get(base.id);
      if (previous && (previous.owner !== base.owner || previous.rank !== base.rank) && game.tiles[base.y * game.size + base.x]?.explored) {
        transformationsRef.current.set(base.id, { started: now, previous });
      }
    }
    previousBasesRef.current = new Map(game.bases.map((base) => [base.id, { ...base }]));
  }, [game, movementEvents, combatEvents]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let active = true;
    let root: Container | null = null;
    let world: Container | null = null;
    let animateFloatingIcons: () => void = () => undefined;
    const app = new Application();

    const draw = () => {
      const currentRoot = rootRef.current;
      const currentWorld = worldRef.current;
      const currentApp = appRef.current;
      if (currentRoot && currentWorld && currentApp && artRef.current) {
        drawLatest(currentRoot, currentWorld, currentApp, gameRef.current, selectedRef.current, selectedUnitIdRef.current, artRef.current, zoomRef.current, new Map(), panRef.current, undefined, selectedCityIdRef.current, languageRef.current, transformationsRef.current, revealMapRef.current, [], [], undefined, fogRevealsRef.current, floatingIconsRef.current, activeCouriersRef.current, overlayRef.current, activePulsesRef.current, activeHealsRef.current);
      }
    };
    drawRef.current = draw;

    const drawAll = () => {
      const currentWorld = worldRef.current;
      const currentApp = appRef.current;
      if (currentWorld && currentApp && artRef.current) {
        drawStaticWorld(currentWorld, currentApp, gameRef.current, artRef.current, revealMapRef.current);
      }
      draw();
    };

    const handleClick = (event: PointerEvent) => {
      const drag = dragRef.current;
      dragRef.current = null;
      if (drag?.moved) return;
      const width = app.screen.width;
      const height = app.screen.height;
      const currentGame = gameRef.current;
      const grid = createIsometricGrid(width, height, currentGame.size);
      const point = {
        x: event.offsetX * width / app.canvas.clientWidth,
        y: event.offsetY * height / app.canvas.clientHeight,
      };
      const centerX = width / 2;
      const centerY = height / 2;
      const unscaledPoint = {
        x: (point.x - centerX - panRef.current.x) / zoomRef.current + centerX,
        y: (point.y - centerY - panRef.current.y) / zoomRef.current + centerY,
      };
      // Badges over units: the same rows as drawn (the float of a couple of pixels is ignored).
      let tapped: BadgeTap | undefined;
      for (const [unitId, list] of unitBadges(currentGame, revealMapRef.current)) {
        const unit = currentGame.units.find((candidate) => candidate.id === unitId);
        if (!unit) continue;
        const frames = badgeFrames(grid, currentGame, unit, list.length);
        list.forEach((badge, index) => {
          const frame = frames[index];
          const reach = Math.max(frame.size * 0.6, BADGE_TAP_RADIUS / zoomRef.current);
          const middle = frame.y - frame.size / 2;
          if (badge.tap && Math.abs(unscaledPoint.x - frame.x) <= reach && Math.abs(unscaledPoint.y - middle) <= reach) tapped = badge.tap;
        });
        if (tapped) break;
      }
      if (tapped) {
        if (tapped.type === "coins") collectCoinsRef.current(tapped.unitId);
        else if (tapped.type === "promote") promoteRef.current(tapped.unitId);
        else if (tapped.type === "cable") unitActionRef.current(tapped.unitId, tapped.action);
        else if (tapped.type === "coffee") coffeeRef.current(tapped.unitId);
        else if (tapped.type === "capture") captureRef.current(tapped.baseId, tapped.unitId);
        return;
      }
      const tile = screenToTile(grid, unscaledPoint);
      const selectedMover = currentGame.units.find((unit) => unit.id === selectedUnitIdRef.current && unit.faction === currentGame.playerFaction);
      if (tile) {
        const center = tileCenter(grid, tile.x, tile.y);
        const markerDistance = Math.abs(unscaledPoint.x - center.x) / grid.tileWidth
          + Math.abs(unscaledPoint.y - center.y) / grid.tileHeight;
        const tileData = currentGame.tiles[tile.y * currentGame.size + tile.x];
        if ((selectedMover && canMoveTo(currentGame, selectedMover, tile))
          || (markerDistance <= 0.55 && !selectedMover && (tileData.poi || resourceCity(currentGame, tileData)))) {
          callbackRef.current(tile.x, tile.y);
          return;
        }
      }
      if (artRef.current
        && (!tile || !currentGame.units.some((unit) => unit.x === tile.x && unit.y === tile.y
          && (unit.faction === currentGame.playerFaction || currentGame.tiles[tile.y * currentGame.size + tile.x]?.explored)))) {
        const art = artRef.current;
        const contains = (position: { x: number; y: number }, texture: Texture, layout: ReturnType<typeof buildingLayout>) => {
          const center = tileCenter(grid, position.x, position.y);
          const width = texture.width * layout.scale, height = texture.height * layout.scale;
          return unscaledPoint.x >= center.x - width * layout.anchorX && unscaledPoint.x <= center.x + width * (1 - layout.anchorX)
            && unscaledPoint.y >= center.y - height * layout.anchorY && unscaledPoint.y <= center.y + height * (1 - layout.anchorY);
        };
        const hit = [...currentGame.bases].reverse().find((base) => {
          if (!revealMapRef.current && !currentGame.tiles[base.y * currentGame.size + base.x]?.explored && base.owner !== currentGame.playerFaction) return false;
          if (selectedMover && !canMoveTo(currentGame, selectedMover, base)) return false;
          const kind = buildingKind(base);
          return contains(base, art[kind], buildingLayout(kind, art[kind], grid.tileWidth, grid.tileHeight));
        });
        if (hit) {
          callbackRef.current(hit.x, hit.y);
          return;
        }
        const coffeeShop = [...currentGame.tiles].reverse().find((entry) => entry.poi === "coffee" && !entry.poiClaimed
          && (entry.explored || revealMapRef.current) && (!selectedMover || canMoveTo(currentGame, selectedMover, entry))
          && contains(entry, art.coffee, buildingLayout("coffee", art.coffee, grid.tileWidth, grid.tileHeight)));
        if (coffeeShop) {
          callbackRef.current(coffeeShop.x, coffeeShop.y);
          return;
        }
      }
      if (tile) callbackRef.current(tile.x, tile.y);
    };

    const handlePointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      app.canvas.setPointerCapture(event.pointerId);
      pointerPositionsRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointerPositionsRef.current.size === 1) {
        dragRef.current = {
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          panX: panRef.current.x,
          panY: panRef.current.y,
          moved: false,
        };
        return;
      }
      dragRef.current = null;
      const points = [...pointerPositionsRef.current.values()];
      const first = points[0], second = points[1];
      const center = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
      const rect = app.canvas.getBoundingClientRect();
      const screenCenter = { x: app.screen.width / 2, y: app.screen.height / 2 };
      const screenPoint = {
        x: (center.x - rect.left) * app.screen.width / rect.width,
        y: (center.y - rect.top) * app.screen.height / rect.height,
      };
      pinchStartRef.current = {
        distance: Math.hypot(second.x - first.x, second.y - first.y),
        zoom: zoomRef.current,
        world: {
          x: (screenPoint.x - screenCenter.x - panRef.current.x) / zoomRef.current + screenCenter.x,
          y: (screenPoint.y - screenCenter.y - panRef.current.y) / zoomRef.current + screenCenter.y,
        },
      };
    };
    const handlePointerMove = (event: PointerEvent) => {
      if (!pointerPositionsRef.current.has(event.pointerId)) return;
      pointerPositionsRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointerPositionsRef.current.size >= 2 && pinchStartRef.current) {
        const points = [...pointerPositionsRef.current.values()].slice(0, 2);
        const first = points[0], second = points[1];
        const center = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
        const rect = app.canvas.getBoundingClientRect();
        const screenCenter = { x: app.screen.width / 2, y: app.screen.height / 2 };
        const screenPoint = {
          x: (center.x - rect.left) * app.screen.width / rect.width,
          y: (center.y - rect.top) * app.screen.height / rect.height,
        };
        const maximum = window.matchMedia("(max-width: 720px)").matches ? 16 : 3.5;
        const nextZoom = Math.min(maximum, Math.max(0.8, pinchStartRef.current.zoom
          * Math.hypot(second.x - first.x, second.y - first.y) / Math.max(1, pinchStartRef.current.distance)));
        zoomRef.current = nextZoom;
        setZoom(nextZoom);
        panRef.current = {
          x: screenPoint.x - screenCenter.x - (pinchStartRef.current.world.x - screenCenter.x) * nextZoom,
          y: screenPoint.y - screenCenter.y - (pinchStartRef.current.world.y - screenCenter.y) * nextZoom,
        };
        draw();
        return;
      }
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      panRef.current = { x: drag.panX + dx, y: drag.panY + dy };
      draw();
    };
    const handlePointerUp = (event: PointerEvent) => {
      const wasPinching = pinchStartRef.current !== null;
      if (!wasPinching && pointerPositionsRef.current.size === 1) handleClick(event);
      pointerPositionsRef.current.delete(event.pointerId);
      if (pointerPositionsRef.current.size < 2) pinchStartRef.current = null;
      const remaining = [...pointerPositionsRef.current.entries()][0];
      if (remaining) {
        dragRef.current = {
          pointerId: remaining[0],
          x: remaining[1].x,
          y: remaining[1].y,
          panX: panRef.current.x,
          panY: panRef.current.y,
          moved: true,
        };
      } else {
        dragRef.current = null;
      }
    };
    const handlePointerCancel = (event: PointerEvent) => {
      pointerPositionsRef.current.delete(event.pointerId);
      pinchStartRef.current = null;
      dragRef.current = null;
    };

    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        const maximum = window.matchMedia("(max-width: 720px)").matches ? 16 : 3.5;
        zoomSetterRef.current(Math.min(maximum, Math.max(0.8, zoomRef.current + (event.deltaY < 0 ? 0.1 : -0.1))));
      } else {
        const factor = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? app.screen.height : 1;
        panRef.current = { x: panRef.current.x - event.deltaX * factor, y: panRef.current.y - event.deltaY * factor };
        draw();
      }
    };

    const initialize = async () => {
      const mobile = window.matchMedia("(max-width: 720px)").matches;
      await app.init({
        resizeTo: host,
        backgroundAlpha: 0,
        // Phones draw at 1.5× at most: a 3× screen at full density is 4× the pixels for little visible gain.
        // Full screen density (up to 3× phones): at 2× units looked soft at the default zoom.
        resolution: Math.min(window.devicePixelRatio || 1, 3),
        antialias: true,
        autoDensity: true,
      });
      if (!active) {
        app.destroy(true, { children: true });
        return;
      }
      const art = await loadGameArt((progress) => {
        if (active) setLoadingProgress(progress);
      });
      if (!active) {
        app.destroy(true, { children: true });
        return;
      }
      artRef.current = art;
      appRef.current = app;
      host.appendChild(app.canvas);
      // One cap only (a redraw of the whole scene takes ~1–3 ms): a second "skip if under 33 ms" check used to drop
      // every other frame now and then, and flights jumped by 66 ms steps.
      app.ticker.maxFPS = mobile ? 30 : 60;
      animateFloatingIcons = () => {
        const time = performance.now() / 360;
        for (const icon of floatingIconsRef.current) {
          if (!icon.sprite.parent) continue;
          if (icon.animate) {
            icon.animate(performance.now());
            continue;
          }
          const offset = Math.sin(time + icon.phase) * icon.amplitude;
          icon.sprite.y = icon.y + offset;
          icon.sprite.rotation = (icon.rotation ?? 0) + Math.sin(time + icon.phase) * 0.025;
        }
      };
      app.ticker.add(animateFloatingIcons);
      world = new Container();
      root = new Container();
      app.stage.addChild(world, root);
      worldRef.current = world;
      rootRef.current = root;
      const initialZoom = initialMapZoom(
        createIsometricGrid(app.screen.width, app.screen.height, gameRef.current.size),
        mobile,
      );
      zoomRef.current = initialZoom;
      setZoom(initialZoom);
      const startUnit = gameRef.current.units.find((unit) => unit.faction === gameRef.current.playerFaction);
      if (startUnit) {
        const grid = createIsometricGrid(app.screen.width, app.screen.height, gameRef.current.size);
        const center = tileCenter(grid, startUnit.x, startUnit.y);
        panRef.current = {
          x: (app.screen.width / 2 - center.x) * initialZoom,
          y: (app.screen.height / 2 - center.y) * initialZoom,
        };
      }
      app.canvas.setAttribute("aria-label", "Яркая изометрическая карта. Нажмите на клетку, чтобы выбрать или переместить фигуру.");
      app.canvas.addEventListener("pointerup", handlePointerUp);
      app.canvas.addEventListener("pointerdown", handlePointerDown);
      app.canvas.addEventListener("pointermove", handlePointerMove);
      app.canvas.addEventListener("pointercancel", handlePointerCancel);
      host.addEventListener("wheel", handleWheel, { passive: false });
      drawAll();
      setReady(true);
    };

    initialize().catch((error: unknown) => {
      if (active) {
        const message = error instanceof Error ? `Не удалось загрузить игровой ресурс: ${error.message}` : "Не удалось загрузить игровые ресурсы.";
        host.dataset.error = message;
        setLoadingError(message);
      }
    });
    const observer = new ResizeObserver(drawAll);
    observer.observe(host);
    return () => {
      active = false;
      observer.disconnect();
      host.removeEventListener("wheel", handleWheel);
      if (appRef.current) {
        appRef.current.ticker.remove(animateFloatingIcons);
        appRef.current.canvas.removeEventListener("pointerup", handlePointerUp);
        appRef.current.canvas.removeEventListener("pointerdown", handlePointerDown);
        appRef.current.canvas.removeEventListener("pointermove", handlePointerMove);
        appRef.current.canvas.removeEventListener("pointercancel", handlePointerCancel);
        appRef.current.destroy(true, { children: true });
        appRef.current = null;
        rootRef.current = null;
        worldRef.current = null;
        artRef.current = null;
      }
      drawRef.current = () => undefined;
    };
  }, []);

  useEffect(() => {
    const root = rootRef.current;
    const world = worldRef.current;
    const app = appRef.current;
    if (!root || !world || !app) return;
    if (!cameraRef.current && !animationsRef.current.size && !combatQueueRef.current.length && !activeCombatRef.current && !transformationsRef.current.size && !activeResourcesRef.current.length && !activeIncomeRef.current.length && !activeCouriersRef.current.length && !activePulsesRef.current.length && !activeHealsRef.current.length && !fogRevealsRef.current.size) {
      if (artRef.current) drawLatest(root, world, app, game, selected, selectedUnitId, artRef.current, zoomRef.current, new Map(), panRef.current, undefined, selectedCityId, language, new Map(), revealMap, [], [], undefined, fogRevealsRef.current, floatingIconsRef.current, activeCouriersRef.current, overlayRef.current, activePulsesRef.current, activeHealsRef.current);
      if (game.status !== "running") animationsFinishedRef.current();
      return;
    }
    const tick = () => {
      const now = performance.now();
      const camera = cameraRef.current;
      if (camera) {
        const progress = Math.min(1, (now - camera.started) / BOT_FOCUS_DURATION);
        const eased = progress * progress * (3 - 2 * progress);
        panRef.current = {
          x: camera.from.x + (camera.to.x - camera.from.x) * eased,
          y: camera.from.y + (camera.to.y - camera.from.y) * eased,
        };
        if (progress === 1) {
          cameraRef.current = null;
          focusArrivedRef.current(camera.id);
        }
      }
      activeResourcesRef.current = activeResourcesRef.current.filter((entry) => {
        if (now - entry.started < RESOURCE_ARRIVAL) return true;
        resourceArrivedRef.current(entry.event.id);
        return false;
      });
      for (const entry of activeIncomeRef.current) {
        if (Number.isNaN(entry.started)) entry.started = now;
        const count = incomeCoinCount(entry.event.amount);
        while (entry.arrived < count && incomeCoinProgress(now - entry.started, entry.arrived) >= 1) {
          incomeArrivedRef.current(entry.event.id, incomeCoinAmount(entry.event.amount, entry.arrived), entry.arrived === count - 1);
          entry.arrived++;
        }
      }
      activeIncomeRef.current = activeIncomeRef.current.filter((entry) => now - entry.started < INCOME_DURATION);
      activeCouriersRef.current = activeCouriersRef.current.filter((entry) => now - entry.started < COURIER_DURATION);
      activePulsesRef.current = activePulsesRef.current.filter((entry) => now - entry.started < pulseDuration(entry.event));
      activeHealsRef.current = activeHealsRef.current.filter((entry) => now - entry.started < HEAL_DURATION);
      for (const [id, transformation] of transformationsRef.current) {
        if (now - transformation.started >= TRANSFORMATION_DURATION) transformationsRef.current.delete(id);
      }
      for (const [index, started] of fogRevealsRef.current) {
        if (now - started >= FOG_REVEAL_DURATION) fogRevealsRef.current.delete(index);
      }
      if (!activeCombatRef.current && combatQueueRef.current.length) {
        const queue = combatQueueRef.current;
        const event = queue.shift()!;
        const group = [event];
        // One framework release: every unit in the zone reacts at once (the shot and the wave are its pulse).
        if (event.item === "framework") while (queue[0]?.item === "framework" && queue[0].attacker.id === event.attacker.id) group.push(queue.shift()!);
        activeCombatRef.current = { event, started: now, group };
      }
      const activeCombat = activeCombatRef.current;
      const combat = activeCombat ? { event: activeCombat.event, progress: Math.min(1, (now - activeCombat.started) / COMBAT_DURATION), group: activeCombat.group } : undefined;
      const positions = new Map<string, { x: number; y: number }>();
      for (const [id, animation] of animationsRef.current) {
        const progress = Math.max(0, Math.min(1, (now - animation.started) / (animation.duration ?? 220)));
        const eased = 1 - (1 - progress) ** 3;
        const path = animation.path ?? [animation.to];
        const step = Math.min(path.length - 1, Math.floor(eased * path.length));
        const from = step ? path[step - 1] : animation.from;
        const to = path[step];
        const fraction = Math.min(1, eased * path.length - step);
        positions.set(id, {
          x: from.x + (to.x - from.x) * fraction,
          y: from.y + (to.y - from.y) * fraction,
        });
        if (progress === 1) animationsRef.current.delete(id);
      }
      const walletRect = document.querySelector(".wallet")?.getBoundingClientRect();
      const hostRect = hostRef.current?.getBoundingClientRect();
      const wallet = walletRect && hostRect ? {
        x: ((walletRect.left + walletRect.width / 2 - hostRect.left) * app.screen.width / hostRect.width - app.screen.width / 2 - panRef.current.x) / zoomRef.current + app.screen.width / 2,
        y: ((walletRect.top + walletRect.height / 2 - hostRect.top) * app.screen.height / hostRect.height - app.screen.height / 2 - panRef.current.y) / zoomRef.current + app.screen.height / 2,
      } : { x: app.screen.width, y: 0 };
      if (artRef.current) drawLatest(root, world, app, gameRef.current, selectedRef.current, selectedUnitIdRef.current, artRef.current, zoomRef.current, positions, panRef.current, combat, selectedCityIdRef.current, languageRef.current, transformationsRef.current, revealMapRef.current, activeResourcesRef.current, activeIncomeRef.current, wallet, fogRevealsRef.current, floatingIconsRef.current, activeCouriersRef.current, overlayRef.current, activePulsesRef.current, activeHealsRef.current);
      if (combat?.progress === 1) activeCombatRef.current = null;
      if (gameRef.current.status !== "running" && !animationsRef.current.size && !combatQueueRef.current.length && !activeCombatRef.current && !transformationsRef.current.size && !activeResourcesRef.current.length && !activeIncomeRef.current.length) {
        animationsFinishedRef.current();
      }
      if (!cameraRef.current && !animationsRef.current.size && !combatQueueRef.current.length && !activeCombatRef.current && !transformationsRef.current.size && !activeResourcesRef.current.length && !activeIncomeRef.current.length && !activeCouriersRef.current.length && !activePulsesRef.current.length && !activeHealsRef.current.length && !fogRevealsRef.current.size) {
        if (artRef.current) drawLatest(root, world, app, gameRef.current, selectedRef.current, selectedUnitIdRef.current, artRef.current, zoomRef.current, positions, panRef.current, undefined, selectedCityIdRef.current, languageRef.current, new Map(), revealMapRef.current, [], [], undefined, fogRevealsRef.current, floatingIconsRef.current, activeCouriersRef.current, overlayRef.current, activePulsesRef.current, activeHealsRef.current);
        app.ticker.remove(tick);
      }
    };
    app.ticker.add(tick);
    return () => { if (appRef.current === app) app.ticker.remove(tick); };
  }, [game, selected, selectedUnitId, selectedCityId, language, combatEvents, resourceEvents, incomeEvents, courierEvents, pulseEvents, overlay, ready, revealMap, focusTarget]);

  return <div className="map-canvas" ref={hostRef}>
    <div className="cloud-sky" aria-hidden="true">
      {clouds.map((cloud, index) => <img key={index} className="server-cloud" style={cloud} src="game-art/world/cloud-server.png" alt="" />)}
    </div>
    {!ready && <div className="map-loader" role="status" aria-live="polite">
      {loadingError ? <>
        <strong>{language === "ru" ? "Не удалось загрузить карту" : "Map failed to load"}</strong>
        <span>{loadingError}</span>
      </> : <>
        <span className="map-loader-icon" aria-hidden="true">▧</span>
        <strong>{language === "ru" ? "Готовим игровое поле" : "Preparing the game world"}</strong>
        <div className="map-loader-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(loadingProgress * 100)}>
          <span style={{ width: `${Math.round(loadingProgress * 100)}%` }} />
        </div>
        <small>{Math.round(loadingProgress * 100)}%</small>
      </>}
    </div>}
  </div>;
}

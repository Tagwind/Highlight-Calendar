import { HouseMap, HouseRoom } from '../models';

/**
 * The house map's pixel art: a 16-bit, top-down look drawn from code (no tileset). The floors, walls and furniture
 * are worked out pixel by pixel once (drawBase); the lighting, selection, labels and the vacuum are drawn over them
 * each frame by <hl-house-map>.
 */

/** Pixels per tile. */
export const TILE = 16;

export const OUTSIDE = ' ';
export const BLOCKED = '#';

type Rgb = readonly [number, number, number];
export type FloorStyle = 'wood' | 'carpet' | 'tile' | 'stairs';

/** Which floor a room gets, from its name. */
export function floorStyle(name: string): FloorStyle {
  const n = name.toLowerCase();
  if (/stair/.test(n)) return 'stairs';
  if (/bath|laundry|shoe|kitchen|mud|utility|pantry|toilet|wc/.test(n)) return 'tile';
  if (/bed|kid|nursery|guest|office|toy|play|den/.test(n)) return 'carpet';
  return 'wood';
}

/** The tile at (x, y); outside the grid counts as outside. */
export function tileAt(map: HouseMap, x: number, y: number): string {
  return map.tiles[y]?.[x] ?? OUTSIDE;
}

/** The room at a tile, or null for outside, walls and furniture. */
export function roomAt(map: HouseMap, x: number, y: number): HouseRoom | null {
  const id = tileAt(map, x, y);
  return map.rooms.find((r) => r.id === id) ?? null;
}

/**
 * Blocked tiles that are walls: those joined (through other blocked tiles) to the outside. The rest stand inside a
 * room on their own, so they are furniture. Returns "x,y" keys.
 */
export function wallTiles(map: HouseMap): Set<string> {
  const walls = new Set<string>();
  const queue: [number, number][] = [];
  for (let y = 0; y < map.height; y++) {
    for (let x = 0; x < map.width; x++) {
      if (tileAt(map, x, y) !== BLOCKED) continue;
      const touchesOutside = [
        [x - 1, y],
        [x + 1, y],
        [x, y - 1],
        [x, y + 1],
      ].some(([nx, ny]) => tileAt(map, nx, ny) === OUTSIDE);
      if (touchesOutside) {
        walls.add(`${x},${y}`);
        queue.push([x, y]);
      }
    }
  }
  while (queue.length) {
    const [x, y] = queue.pop()!;
    for (const [nx, ny] of [
      [x - 1, y],
      [x + 1, y],
      [x, y - 1],
      [x, y + 1],
    ]) {
      const key = `${nx},${ny}`;
      if (tileAt(map, nx, ny) === BLOCKED && !walls.has(key)) {
        walls.add(key);
        queue.push([nx, ny]);
      }
    }
  }
  return walls;
}

/** Where to put each room's name: the room's tile nearest the middle of its tiles (in tiles, at a tile's centre). */
export function roomCentres(map: HouseMap): Map<string, { x: number; y: number }> {
  const sums = new Map<string, { x: number; y: number; n: number }>();
  for (let y = 0; y < map.height; y++) {
    for (let x = 0; x < map.width; x++) {
      const id = tileAt(map, x, y);
      if (id === OUTSIDE || id === BLOCKED) continue;
      const s = sums.get(id) ?? { x: 0, y: 0, n: 0 };
      sums.set(id, { x: s.x + x, y: s.y + y, n: s.n + 1 });
    }
  }
  const centres = new Map<string, { x: number; y: number }>();
  for (const [id, s] of sums) {
    const mx = s.x / s.n;
    const my = s.y / s.n;
    let best = { x: mx, y: my, d: Infinity };
    for (let y = 0; y < map.height; y++) {
      for (let x = 0; x < map.width; x++) {
        if (tileAt(map, x, y) !== id) continue;
        const d = (x - mx) ** 2 + (y - my) ** 2;
        if (d < best.d) best = { x, y, d };
      }
    }
    centres.set(id, { x: best.x + 0.5, y: best.y + 0.5 });
  }
  return centres;
}

/** The edges of a room's outline, as pixel line segments [x1, y1, x2, y2], for the selection marker. */
export function roomOutline(map: HouseMap, id: string): [number, number, number, number][] {
  const lines: [number, number, number, number][] = [];
  for (let y = 0; y < map.height; y++) {
    for (let x = 0; x < map.width; x++) {
      if (tileAt(map, x, y) !== id) continue;
      const px = x * TILE;
      const py = y * TILE;
      if (tileAt(map, x, y - 1) !== id) lines.push([px, py, px + TILE, py]);
      if (tileAt(map, x, y + 1) !== id) lines.push([px, py + TILE, px + TILE, py + TILE]);
      if (tileAt(map, x - 1, y) !== id) lines.push([px, py, px, py + TILE]);
      if (tileAt(map, x + 1, y) !== id) lines.push([px + TILE, py, px + TILE, py + TILE]);
    }
  }
  return lines;
}

// ── Palette ──────────────────────────────────────────────────────────────────────────────────────────────────────

const GRASS: Rgb = [31, 58, 43];
const GRASS_DARK: Rgb = [24, 47, 35];
const GRASS_LIGHT: Rgb = [46, 80, 57];
const STONE: Rgb = [74, 78, 105];
const STONE_MORTAR: Rgb = [55, 58, 82];
const STONE_TOP: Rgb = [112, 117, 148];
const WOOD_EDGE: Rgb = [70, 46, 28];
const WOOD_TOP: Rgb = [128, 88, 52];
const WOOD_GRAIN: Rgb = [112, 76, 44];
const WOOD_SHINE: Rgb = [150, 108, 66];
const ROOM_SEAM: Rgb = [58, 50, 72];

/** Each room's floor colours, picked by its place in the list so neighbours tend to differ. */
const WOODS: Rgb[] = [
  [176, 122, 67],
  [160, 106, 58],
  [190, 138, 82],
];
const CARPETS: Rgb[] = [
  [92, 108, 168],
  [146, 94, 146],
  [84, 138, 118],
  [168, 98, 88],
  [118, 118, 160],
];
const TILES: [Rgb, Rgb][] = [
  [
    [216, 221, 228],
    [190, 198, 208],
  ],
  [
    [204, 218, 230],
    [178, 196, 212],
  ],
  [
    [220, 214, 196],
    [196, 188, 168],
  ],
];

function shade(c: Rgb, by: number): Rgb {
  return [c[0] + by, c[1] + by, c[2] + by];
}

/** A steady pseudo-random number in [0, 1) for a point, so the texture is the same on every draw. */
function noise(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function floorPixel(style: FloorStyle, index: number, gx: number, gy: number): Rgb {
  switch (style) {
    case 'wood': {
      const base = WOODS[index % WOODS.length];
      const plank = gy >> 2; // planks 4px tall, running left to right
      if ((gy & 3) === 3) return shade(base, -34);
      if ((gx + plank * 11) % 24 === 0) return shade(base, -28); // the planks' ends, staggered
      const tone = noise(Math.floor((gx + plank * 11) / 24), plank) * 14 - 7;
      return shade(base, (gy & 3) === 0 ? tone + 10 : tone);
    }
    case 'carpet': {
      const base = CARPETS[index % CARPETS.length];
      if ((gx & 3) === 0 && (gy & 3) === 0) return shade(base, 14);
      if (((gx + 2) & 3) === 0 && ((gy + 2) & 3) === 0) return shade(base, -10);
      return noise(gx, gy) < 0.08 ? shade(base, -6) : base;
    }
    case 'tile': {
      const [light, dark] = TILES[index % TILES.length];
      if ((gx & 7) === 0 || (gy & 7) === 0) return shade(dark, -26); // grout
      const c = ((gx >> 3) + (gy >> 3)) & 1 ? dark : light;
      return (gx & 7) === 1 || (gy & 7) === 1 ? shade(c, 10) : c;
    }
    case 'stairs': {
      const step = gy % 6;
      if (step === 5) return [92, 64, 38];
      if (step === 0) return [206, 160, 104];
      return [170, 120, 70];
    }
  }
}

/** Draws the floors, walls, furniture and grass into an image the size of the map in pixels. */
export function drawBase(map: HouseMap): ImageData {
  const width = map.width * TILE;
  const height = map.height * TILE;
  const data = new Uint8ClampedArray(width * height * 4);
  const walls = wallTiles(map);
  const rooms = new Map(map.rooms.map((r, i) => [r.id, { style: floorStyle(r.name), index: i }]));
  const isRoom = (x: number, y: number) => rooms.has(tileAt(map, x, y));
  // Bits of wall out on their own (no room beside them, not even corner to corner) are left out: the lawn
  const nearRoom = (x: number, y: number) => [-1, 0, 1].some((dy) => [-1, 0, 1].some((dx) => isRoom(x + dx, y + dy)));
  const isFurniture = (x: number, y: number) => tileAt(map, x, y) === BLOCKED && !walls.has(`${x},${y}`);
  const isWall = (x: number, y: number) => walls.has(`${x},${y}`) && nearRoom(x, y);
  const isOutside = (x: number, y: number) =>
    tileAt(map, x, y) === OUTSIDE || (walls.has(`${x},${y}`) && !nearRoom(x, y));
  const stone = (gx: number, gy: number, top: boolean): Rgb => {
    const row = gy >> 2;
    if (top) return STONE_TOP;
    if ((gy & 3) === 3 || ((gx + (row & 1) * 4) & 7) === 7) return STONE_MORTAR;
    return shade(STONE, Math.round(noise(gx >> 3, row) * 10 - 5));
  };

  for (let gy = 0; gy < height; gy++) {
    for (let gx = 0; gx < width; gx++) {
      const tx = gx >> 4;
      const ty = gy >> 4;
      const lx = gx & 15;
      const ly = gy & 15;
      const t = tileAt(map, tx, ty);
      let c: Rgb;

      if (isOutside(tx, ty)) {
        const n = noise(gx >> 1, gy >> 1);
        c = n < 0.18 ? GRASS_DARK : n > 0.94 ? GRASS_LIGHT : GRASS;
        // the house's shadow on the grass, below and to the right of it
        if (!isOutside(tx, ty - 1) && ly < 5) c = shade(c, -12);
        if (!isOutside(tx - 1, ty) && lx < 4) c = shade(c, -10);
      } else if (isWall(tx, ty)) {
        c = stone(gx, gy, !isWall(tx, ty - 1) && ly < 3); // the top catches the light
      } else if (t === BLOCKED) {
        const edge =
          (lx < 2 && !isFurniture(tx - 1, ty)) ||
          (lx > 13 && !isFurniture(tx + 1, ty)) ||
          (ly < 2 && !isFurniture(tx, ty - 1)) ||
          (ly > 12 && !isFurniture(tx, ty + 1));
        if (edge) c = WOOD_EDGE;
        else if (ly < 4 && !isFurniture(tx, ty - 1)) c = WOOD_SHINE;
        else c = gy % 3 === 0 ? WOOD_GRAIN : WOOD_TOP;
      } else {
        const room = rooms.get(t) ?? { style: 'wood' as FloorStyle, index: 0 };
        c = floorPixel(room.style, room.index, gx, gy);
        // where two rooms meet, a low wall between them
        const left = tileAt(map, tx - 1, ty);
        const up = tileAt(map, tx, ty - 1);
        const right = tileAt(map, tx + 1, ty);
        const down = tileAt(map, tx, ty + 1);
        const other = (n: string) => n !== t && rooms.has(n);
        // the shadow a wall casts on the floor below it
        if (ly < 3 && (isWall(tx, ty - 1) || isOutside(tx, ty - 1))) c = shade(c, -24 + ly * 6);
        // an inside wall between rooms
        if ((lx < 2 && other(left)) || (lx > 13 && other(right)) || (ly < 2 && other(up)) || (ly > 13 && other(down))) {
          c = ROOM_SEAM;
        }
        // the outside wall, where a room meets the lawn
        const outLeft = isOutside(tx - 1, ty);
        const outRight = isOutside(tx + 1, ty);
        const outUp = isOutside(tx, ty - 1);
        const outDown = isOutside(tx, ty + 1);
        if ((lx < 4 && outLeft) || (lx > 11 && outRight) || (ly < 4 && outUp) || (ly > 11 && outDown)) {
          c = stone(gx, gy, ly < 2 && outUp);
        }
      }

      const i = (gy * width + gx) * 4;
      data[i] = c[0];
      data[i + 1] = c[1];
      data[i + 2] = c[2];
      data[i + 3] = 255;
    }
  }
  return new ImageData(data, width, height);
}

// ── The vacuum ───────────────────────────────────────────────────────────────────────────────────────────────────

const ROBOT_SPRITE = [
  '....kkkk....',
  '..kkwwwwkk..',
  '.kwwwwwwwwk.',
  '.kwwwddwwwk.',
  'kwwwdeedwwwk',
  'kwwwddddwwwk',
  'kwwwwwwwwwwk',
  'kgwwwwwwwwgk',
  '.kggwwwwggk.',
  '.kggggggggk.',
  '..kkggggkk..',
  '....kkkk....',
];
const ROBOT_COLOURS: Record<string, string> = {
  k: '#22222e',
  w: '#d9dce6',
  g: '#9ea4b6',
  d: '#3a3f52',
  e: '#5dff8a',
};

/** Draws the vacuum, centred on (x, y) in pixels. ledOn: its light (it blinks while cleaning). */
export function drawRobot(ctx: CanvasRenderingContext2D, x: number, y: number, ledOn: boolean): void {
  const left = Math.round(x - ROBOT_SPRITE[0].length / 2);
  const top = Math.round(y - ROBOT_SPRITE.length / 2);
  ROBOT_SPRITE.forEach((row, ry) => {
    for (let rx = 0; rx < row.length; rx++) {
      const key = row[rx];
      if (key === '.') continue;
      ctx.fillStyle = key === 'e' && !ledOn ? ROBOT_COLOURS['d'] : ROBOT_COLOURS[key];
      ctx.fillRect(left + rx, top + ry, 1, 1);
    }
  });
}

// ── Drawing in ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Where the map starts drawing from: the vacuum's dock (it mapped the house), else the middle. In tiles. */
export function drawingStart(map: HouseMap): { x: number; y: number } {
  return map.dock ? { x: map.dock[0] + 0.5, y: map.dock[1] + 0.5 } : { x: map.width / 2, y: map.height / 2 };
}

/**
 * The house's outline as ink strokes, in the order they're drawn: every edge where a room meets something else
 * (another room, a wall, the outside), nearest the start first, with a little wobble so it spreads like a hand
 * sketching rather than a perfect circle. Pixel segments [x1, y1, x2, y2].
 */
export function inkStrokes(map: HouseMap): [number, number, number, number][] {
  const start = drawingStart(map);
  const isRoom = (x: number, y: number) => {
    const t = tileAt(map, x, y);
    return t !== OUTSIDE && t !== BLOCKED;
  };
  const strokes: { line: [number, number, number, number]; order: number }[] = [];
  const add = (x1: number, y1: number, x2: number, y2: number, tx: number, ty: number) =>
    strokes.push({
      line: [x1 * TILE, y1 * TILE, x2 * TILE, y2 * TILE],
      order: Math.hypot(tx + 0.5 - start.x, ty + 0.5 - start.y) + noise(tx * 7, ty * 13) * 3,
    });
  for (let y = 0; y < map.height; y++) {
    for (let x = 0; x < map.width; x++) {
      if (!isRoom(x, y)) continue;
      const t = tileAt(map, x, y);
      // each edge once: a room's top and left always, its bottom and right only where it meets a non-room
      if (tileAt(map, x, y - 1) !== t) add(x, y, x + 1, y, x, y);
      if (tileAt(map, x - 1, y) !== t) add(x, y, x, y + 1, x, y);
      if (!isRoom(x, y + 1)) add(x, y + 1, x + 1, y + 1, x, y);
      if (!isRoom(x + 1, y)) add(x + 1, y, x + 1, y + 1, x, y);
    }
  }
  return strokes.sort((a, b) => a.order - b.order).map((s) => s.line);
}

/**
 * When each tile's colour washes in: its distance from the start in tiles, ragged by a little noise. Indexed
 * [y * width + x]. The largest is returned too, to scale the wave to the house.
 */
export function revealOrder(map: HouseMap): { order: Float32Array; max: number } {
  const start = drawingStart(map);
  const order = new Float32Array(map.width * map.height);
  let max = 0;
  for (let y = 0; y < map.height; y++) {
    for (let x = 0; x < map.width; x++) {
      const d = Math.hypot(x + 0.5 - start.x, y + 0.5 - start.y) + noise(x * 3 + 1, y * 5 + 2) * 2.5;
      order[y * map.width + x] = d;
      max = Math.max(max, d);
    }
  }
  return { order, max };
}

/** Old map paper: warm, blotchy, darker at the edges, with a faint grid. */
export function drawParchment(width: number, height: number): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  const cx = width / 2;
  const cy = height / 2;
  const reach = Math.hypot(cx, cy);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const blotch = noise(x >> 3, y >> 3) * 10 + noise(x >> 1, y >> 1) * 6;
      const edge = (Math.hypot(x - cx, y - cy) / reach) ** 2 * 46;
      const grid = x % TILE === 0 || y % TILE === 0 ? 8 : 0;
      const i = (y * width + x) * 4;
      data[i] = 236 - blotch - edge - grid;
      data[i + 1] = 220 - blotch - edge * 1.1 - grid;
      data[i + 2] = 182 - blotch - edge * 1.4 - grid;
      data[i + 3] = 255;
    }
  }
  return new ImageData(data, width, height);
}

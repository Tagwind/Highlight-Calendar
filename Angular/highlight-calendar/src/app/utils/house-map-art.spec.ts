import { HouseMap } from '../models';
import {
  floorStyle,
  inkStrokes,
  revealOrder,
  roomAt,
  roomCentres,
  roomOutline,
  TILE,
  wallTiles,
} from './house-map-art';

const MAP: HouseMap = {
  width: 7,
  height: 5,
  // A wall round two rooms, with a table (not joined to the wall) in room 2
  tiles: ['#######', '#11#22#', '#11#2##', '#11222#', '#######'],
  rooms: [
    { id: '1', segment: 1, name: 'Hall', area_id: null },
    { id: '2', segment: 2, name: 'Kids Room', area_id: null },
  ],
  dock: null,
  vacuum: 'vacuum.x',
  floor: '',
};

describe('house map art', () => {
  it('gives rooms a floor by their name', () => {
    expect(floorStyle('Master bedroom')).toBe('carpet');
    expect(floorStyle('Primary Bath')).toBe('tile');
    expect(floorStyle('Laundry Room')).toBe('tile');
    expect(floorStyle('Stairs')).toBe('stairs');
    expect(floorStyle('Main room')).toBe('wood');
  });

  it('finds the room at a tile', () => {
    expect(roomAt(MAP, 1, 1)?.name).toBe('Hall');
    expect(roomAt(MAP, 4, 3)?.name).toBe('Kids Room');
    expect(roomAt(MAP, 0, 0)).toBeNull();
    expect(roomAt(MAP, 99, 99)).toBeNull();
  });

  it('tells walls (joined to the outside) from furniture', () => {
    const map = {
      ...MAP,
      width: 9,
      height: 7,
      tiles: ['         ', ' ####### ', ' #11122# ', ' #1#122# ', ' #11122# ', ' ####### ', '         '],
    };
    const walls = wallTiles(map);
    expect(walls.has('1,1')).toBe(true);
    expect(walls.has('3,3')).toBe(false); // the table in the middle of room 1
  });

  it('puts each room’s name on one of its own tiles', () => {
    const centres = roomCentres(MAP);
    for (const [id, c] of centres) expect(MAP.tiles[Math.floor(c.y)][Math.floor(c.x)]).toBe(id);
  });

  it('outlines a room along its edges', () => {
    const lines = roomOutline(MAP, '1');
    // room 1 is 2 by 3 tiles: 2 + 2 + 3 + 3 edges
    expect(lines.length).toBe(10);
    expect(lines).toContainEqual([TILE, TILE, TILE * 2, TILE]);
  });
});

describe('house map drawing in', () => {
  const HOUSE: HouseMap = {
    width: 7,
    height: 5,
    tiles: ['       ', ' 11122 ', ' 1#122 ', ' 11122 ', '       '],
    rooms: [
      { id: '1', segment: 1, name: 'Hall', area_id: null },
      { id: '2', segment: 2, name: 'Bedroom', area_id: null },
    ],
    dock: [1, 1],
    vacuum: 'vacuum.x',
    floor: '',
  };

  it('inks every edge where a room meets something else, once, starting near the dock', () => {
    const strokes = inkStrokes(HOUSE);
    const keys = strokes.map((s) => s.join(','));
    expect(new Set(keys).size).toBe(keys.length);
    // the outside: 5 across top and bottom, 3 down each side; the table: 4; between rooms 1 and 2: 3
    expect(strokes.length).toBe(5 + 5 + 3 + 3 + 4 + 3);
    const [x1, y1] = strokes[0];
    expect(Math.hypot(x1 / TILE - 1.5, y1 / TILE - 1.5)).toBeLessThan(3);
  });

  it('washes the colour in from the dock outwards', () => {
    const { order, max } = revealOrder(HOUSE);
    expect(order.length).toBe(HOUSE.width * HOUSE.height);
    expect(order[1 * HOUSE.width + 1]).toBeLessThan(order[3 * HOUSE.width + 5]);
    expect(max).toBeCloseTo(Math.max(...order), 4);
  });
});

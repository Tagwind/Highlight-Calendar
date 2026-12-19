"""Turns a Roborock vacuum's map picture (Home Assistant's image.<vacuum>_<map> entity) into a tile grid for the Smart
Home screen's house map.

The picture is drawn by vacuum-map-parser-roborock (what HA's Roborock integration uses). Each room ("segment") is filled
with a fixed colour for its number, walls and obstacles are slate grey, and outside the house is black. The cleaning
path, the carpet hatching and the robot are drawn on top, so each tile is decided by a vote of its pixels.

The grid is a list of strings, one per row, one character per tile:
    " "  outside            "#"  wall or furniture (blocked)
    "1"-"9", "a"-"z"        a room: its segment number in base 36 (1-35)
"""
import io
from collections import Counter

from PIL import Image

# vacuum-map-parser-roborock's room colours, by segment number
ROOM_COLOURS = {
    1: (240, 178, 122),
    2: (133, 193, 233),
    3: (217, 136, 128),
    4: (52, 152, 219),
    5: (205, 97, 85),
    6: (243, 156, 18),
    7: (88, 214, 141),
    8: (245, 176, 65),
    9: (252, 212, 81),
    10: (72, 201, 176),
    11: (84, 153, 199),
    12: (255, 129, 110),
    13: (236, 240, 241),
    14: (245, 183, 177),
    15: (255, 160, 122),
}
GREY = (93, 109, 126)  # walls and obstacles
BLACK = (0, 0, 0)  # outside (the picture's transparent background)
CHARGER = (102, 254, 218)  # the dock's glow
ROBOT = (255, 255, 255)
# Drawn over the rooms: they say nothing about which room a pixel is in
OVERLAYS = (
    (147, 194, 238),  # the cleaning path (close to room 2's blue, hence matching the nearest colour, not the first)
    (169, 247, 169),  # carpet / mopped hatching
    CHARGER,
    ROBOT,
)

TARGET_COLUMNS = 56  # about how many tiles across the map comes out
MAX_DISTANCE = 24  # how far (in RGB) a pixel may be from a colour and still count as it (JPEG noise)

OUTSIDE, BLOCKED = " ", "#"
DIGITS = "0123456789abcdefghijklmnopqrstuvwxyz"


def room_char(segment):
    return DIGITS[segment]


def _near(a, b):
    return sum((x - y) ** 2 for x, y in zip(a, b)) <= MAX_DISTANCE**2


_KNOWN = [(BLACK, "black"), (GREY, "grey")] + [(c, "floor") for c in OVERLAYS] + [
    (c, f"room:{n}") for n, c in ROOM_COLOURS.items()
]


def _classify_colour(colour):
    """'room:<n>', 'grey', 'black', or 'floor' (something drawn over a room: path, hatching, robot, or unknown)."""
    best, kind = min(((sum((x - y) ** 2 for x, y in zip(colour, c)), k) for c, k in _KNOWN))
    return kind if best <= MAX_DISTANCE**2 else "floor"


def _centre(image, colour):
    xs = ys = n = 0
    width, height = image.size
    pixels = image.load()
    for y in range(0, height, 2):
        for x in range(0, width, 2):
            if _near(pixels[x, y], colour):
                xs, ys, n = xs + x, ys + y, n + 1
    return (xs / n, ys / n) if n else None


def build(picture, room_names=None):
    """The map from the picture's bytes. room_names: {segment number: name} from roborock.get_maps.

    Returns {"width", "height", "tiles": [row strings], "rooms": [{"id", "segment", "name"}], "dock": [x, y] | None}.
    Raises ValueError when the picture has no rooms in it.
    """
    image = Image.open(io.BytesIO(picture)).convert("RGB")
    width, height = image.size
    size = max(6, round(width / TARGET_COLUMNS))
    columns, rows = (width + size - 1) // size, (height + size - 1) // size
    pixels = image.load()
    cache = {}

    grid = []
    for row in range(rows):
        line = []
        for column in range(columns):
            votes = Counter()
            for y in range(row * size, min(height, (row + 1) * size), 2):
                for x in range(column * size, min(width, (column + 1) * size), 2):
                    colour = pixels[x, y]
                    kind = cache.get(colour) or cache.setdefault(colour, _classify_colour(colour))
                    votes[kind] += 1
            total = sum(votes.values())
            rooms = {k: v for k, v in votes.items() if k.startswith("room:")}
            floor = sum(rooms.values()) + votes["floor"]
            if votes["black"] >= total * 0.5 or (not floor and not votes["grey"]):
                line.append(OUTSIDE)
            elif votes["grey"] > floor:
                line.append(BLOCKED)
            elif rooms:
                line.append(room_char(int(max(rooms, key=rooms.get).split(":")[1])))
            else:
                line.append("?")  # floor with only path or hatching on it: takes its neighbours' room below
        grid.append(line)

    _fill_unknown(grid)
    _smooth(grid)
    tiles = _trim(grid)
    found = sorted({c for line in tiles[0] for c in line if c not in (OUTSIDE, BLOCKED)}, key=DIGITS.index)
    if not found:
        raise ValueError("No rooms found in the vacuum's map")

    names = {int(k): v for k, v in (room_names or {}).items()}
    dock = _centre(image, CHARGER) or _centre(image, ROBOT)
    if dock:
        dock = [round(dock[0] / size) - tiles[1], round(dock[1] / size) - tiles[2]]
    return {
        "width": len(tiles[0][0]),
        "height": len(tiles[0]),
        "tiles": tiles[0],
        "rooms": [
            {"id": c, "segment": DIGITS.index(c), "name": names.get(DIGITS.index(c)) or f"Room {DIGITS.index(c)}"}
            for c in found
        ],
        "dock": dock,
    }


def _neighbours(grid, row, column):
    for dr, dc in ((-1, 0), (1, 0), (0, -1), (0, 1)):
        r, c = row + dr, column + dc
        if 0 <= r < len(grid) and 0 <= c < len(grid[0]):
            yield grid[r][c]


def _fill_unknown(grid):
    """Gives each '?' tile the room most of its neighbours are in, spreading until none is left."""
    for _ in range(len(grid) + len(grid[0])):
        changed = False
        for r, line in enumerate(grid):
            for c, tile in enumerate(line):
                if tile != "?":
                    continue
                around = Counter(t for t in _neighbours(grid, r, c) if t not in ("?", OUTSIDE, BLOCKED))
                if around:
                    line[c] = around.most_common(1)[0][0]
                    changed = True
        if not changed:
            break
    for line in grid:
        for c, tile in enumerate(line):
            if tile == "?":
                line[c] = BLOCKED


def _smooth(grid):
    """A room tile whose four neighbours are all one other room joins it (stray specks along room edges)."""
    for r, line in enumerate(grid):
        for c, tile in enumerate(line):
            if tile in (OUTSIDE, BLOCKED):
                continue
            around = list(_neighbours(grid, r, c))
            if len(around) == 4 and len(set(around)) == 1 and around[0] not in (tile, OUTSIDE, BLOCKED):
                line[c] = around[0]


def _trim(grid):
    """The grid without its empty border (one tile of outside is kept), and how much was cut from the left and top."""
    used = [(r, c) for r, line in enumerate(grid) for c, t in enumerate(line) if t != OUTSIDE]
    if not used:
        return ["".join(line) for line in grid], 0, 0
    top = max(0, min(r for r, _ in used) - 1)
    bottom = min(len(grid) - 1, max(r for r, _ in used) + 1)
    left = max(0, min(c for _, c in used) - 1)
    right = min(len(grid[0]) - 1, max(c for _, c in used) + 1)
    return ["".join(line[left : right + 1]) for line in grid[top : bottom + 1]], left, top

"""
Grocery items that are the same thing, combined: adding "1 cup milk" to a list that has "2 cups milk" makes that item
"3 cups milk" instead of adding a second line. Used when a recipe's ingredients go on a list
(POST /api/lists/<id>/items/combine, blueprints/lists.py).

  * An item is read as amount, unit and name: "1 1/2 cups flour (sifted)" is 3/2, cup, "flour". Amounts may be
    fractions ("½", "2¼", "1 1/2"), decimals, or ranges ("2-3", "1 3/4 to 2": the larger is used, to buy enough).
  * Two items are alike when their names match once notes, sizes and plurals are left out: "2 large eggs, beaten"
    and "1 egg" are alike, "egg yolk" is not.
  * Alike items add up when their units do: the same unit, or units of one kind (tsp, tbsp and cups; oz and lb; g and
    kg; ml and l). The total is shown in the largest unit that reads well ("4 tbsp" + "1/2 cup" = "3/4 cup"),
    rounded up a little at most (to the next 1/8) rather than as "17 tbsp".
  * An item with no amount ("Milk" typed by hand, "salt to taste", "a pinch of salt") already covers any amount, so
    the list stays as it is. Alike items whose units don't add up (cups and grams) stay separate lines.

Only open items are combined with: one already ticked off was bought, so the new one goes on the list again.
Standard library only.
"""

import math
import re
from dataclasses import dataclass
from fractions import Fraction

_UNICODE_FRACTIONS = {
    "½": "1/2", "⅓": "1/3", "⅔": "2/3", "¼": "1/4", "¾": "3/4", "⅕": "1/5", "⅖": "2/5", "⅗": "3/5", "⅘": "4/5",
    "⅙": "1/6", "⅚": "5/6", "⅛": "1/8", "⅜": "3/8", "⅝": "5/8", "⅞": "7/8",
}

# unit -> (singular, plural, kind, size in the kind's smallest unit, offered for totals of other units of its kind)
_UNITS = {
    "tsp": ("tsp", "tsp", "us volume", Fraction(1), True),
    "tbsp": ("tbsp", "tbsp", "us volume", Fraction(3), True),
    "fl oz": ("fl oz", "fl oz", "us volume", Fraction(6), False),
    "cup": ("cup", "cups", "us volume", Fraction(48), True),
    "pint": ("pint", "pints", "us volume", Fraction(96), False),
    "quart": ("quart", "quarts", "us volume", Fraction(192), False),
    "gallon": ("gallon", "gallons", "us volume", Fraction(768), False),
    "oz": ("oz", "oz", "us weight", Fraction(1), True),
    "lb": ("lb", "lb", "us weight", Fraction(16), True),
    "ml": ("ml", "ml", "metric volume", Fraction(1), True),
    "l": ("l", "l", "metric volume", Fraction(1000), True),
    "g": ("g", "g", "metric weight", Fraction(1), True),
    "kg": ("kg", "kg", "metric weight", Fraction(1000), True),
}
# Units that only add up with themselves: each is its own kind
_COUNTED = {
    "can": "cans", "clove": "cloves", "package": "packages", "stick": "sticks", "slice": "slices",
    "bunch": "bunches", "head": "heads", "jar": "jars", "bottle": "bottles", "bag": "bags", "box": "boxes",
    "container": "containers", "sprig": "sprigs", "piece": "pieces", "envelope": "envelopes", "loaf": "loaves",
    "dozen": "dozen",
}
for _unit, _plural in _COUNTED.items():
    _UNITS[_unit] = (_unit, _plural, _unit, Fraction(1), False)

# How units are written -> the unit
_ALIASES = {
    "t": None,  # "t" and "T" mean tsp and tbsp to some, and a word to others: never guessed
    "tsp": "tsp", "tsps": "tsp", "teaspoon": "tsp", "teaspoons": "tsp",
    "tbsp": "tbsp", "tbsps": "tbsp", "tbs": "tbsp", "tbl": "tbsp", "tablespoon": "tbsp", "tablespoons": "tbsp",
    "floz": "fl oz",
    "cup": "cup", "cups": "cup",
    "pint": "pint", "pints": "pint", "pt": "pint",
    "quart": "quart", "quarts": "quart", "qt": "quart",
    "gallon": "gallon", "gallons": "gallon", "gal": "gallon",
    "oz": "oz", "ounce": "oz", "ounces": "oz",
    "lb": "lb", "lbs": "lb", "pound": "lb", "pounds": "lb",
    "ml": "ml", "milliliter": "ml", "milliliters": "ml", "millilitre": "ml", "millilitres": "ml",
    "l": "l", "liter": "l", "liters": "l", "litre": "l", "litres": "l",
    "g": "g", "gr": "g", "gram": "g", "grams": "g",
    "kg": "kg", "kilogram": "kg", "kilograms": "kg",
    "pkg": "package", "pkgs": "package", "packet": "package", "packets": "package",
    "cans": "can", "cloves": "clove", "packages": "package", "sticks": "stick", "slices": "slice",
    "bunches": "bunch", "heads": "head", "jars": "jar", "bottles": "bottle", "bags": "bag", "boxes": "box",
    "containers": "container", "sprigs": "sprig", "pieces": "piece", "envelopes": "envelope", "loaves": "loaf",
}
_ALIASES.update({u: u for u in _COUNTED})
_ALIASES = {k: v for k, v in _ALIASES.items() if v}
# Amounts too small to shop for: read as no amount, so they never change the list
_TINY = {"pinch", "pinches", "dash", "dashes", "splash", "drizzle", "sprinkle"}
# Words left out when deciding whether two items are alike
_DESCRIBING = {
    "large", "medium", "small", "extra", "jumbo", "fresh", "freshly", "chopped", "diced", "minced", "sliced",
    "grated", "shredded", "finely", "roughly", "coarsely", "thinly", "peeled", "softened", "melted", "packed",
    "cubed", "crushed", "halved", "quartered", "beaten", "divided", "room", "temperature", "cold", "warm",
}

_NUM = r"\d+\s+\d+/\d+|\d+/\d+|\d+(?:\.\d+)?"
_AMOUNT = re.compile(rf"^\(?({_NUM})\)?(?:\s*(?:-|–|to)\s*({_NUM}))?(?=\s|$)\s*", re.IGNORECASE)
# How much rounding may change a total before a smaller unit is used instead
_ROUNDING = Fraction(12, 100)
# A total this little over a round amount is shown as that amount: 3 cups and a teaspoon is 3 cups
_SLIVER = Fraction(5, 100)
# Amounts under 1 read well only in these units ("1/2 cup", not "3/4 tbsp")
# The finest amount shown in a unit; 1/8 when not listed
_STEP = {"tbsp": Fraction(1, 2)}
_SMALLEST_SHOWN = {"cup": Fraction(1, 4), "lb": Fraction(1, 4), "gallon": Fraction(1, 4)}


@dataclass
class Item:
    amount: Fraction | None
    unit: str | None
    name: str  # as written, without the amount, unit and notes
    key: str  # what alike items share; "" when there is no name


def _number(text):
    return sum((Fraction(part) for part in text.split()), Fraction(0))


def _plain_fractions(text):
    """'2¼' -> '2 1/4', '½' -> '1/2', '1⁄2' -> '1/2'."""
    text = text.replace("⁄", "/")
    return re.sub(
        "(\\d)?\\s*([" + "".join(_UNICODE_FRACTIONS) + "])",
        lambda m: (m.group(1) + " " if m.group(1) else "") + _UNICODE_FRACTIONS[m.group(2)],
        text,
    )


def _core(name):
    """The name without notes: '(softened)', '[85 g]', ', diced', 'to taste'."""
    previous = None
    while previous != name:  # "((barely softened))"
        previous = name
        name = re.sub(r"\([^()]*\)|\[[^\[\]]*\]", " ", name)
    name = name.split(",")[0]
    name = re.sub(r"\b(?:to taste|for serving|for garnish|as needed|optional)\b.*$", "", name, flags=re.IGNORECASE)
    return " ".join(name.split()).strip(" .-;:")


def _singular(word):
    if len(word) <= 3 or word.endswith(("ss", "us", "is")):
        return word
    if word.endswith("ies"):
        return word[:-3] + "y"
    if word.endswith(("ches", "shes", "sses", "xes", "oes")):
        return word[:-2]
    return word[:-1] if word.endswith("s") else word


def _plural(word):
    lower = word.lower()
    if re.search(r"[^aeiou]y$", lower):
        return word[:-1] + "ies"
    if re.search(r"(?:s|x|z|ch|sh|[^aeiou]o)$", lower):
        return word + "es"
    return word + "s"


def _key(name):
    words = re.sub(r"[^a-z0-9 ]", " ", name.lower().replace("-", " ")).split()
    kept = [w for w in words if w not in _DESCRIBING] or words
    return " ".join(_singular(w) for w in kept)


def parse(text):
    """An item's amount, unit and name. Text that doesn't start with an amount has none."""
    rest = _plain_fractions(" ".join(text.split()))
    amount = None
    match = _AMOUNT.match(rest)
    if match:
        amount = _number(match.group(2) or match.group(1))
        rest = rest[match.end():]
    elif re.match(r"^an?\s", rest, re.IGNORECASE):  # "a pinch of salt", "a can of beans"
        amount, rest = Fraction(1), rest.split(" ", 1)[1]

    unit = None
    words = rest.split(" ")
    first = words[0].lower().rstrip(".") if words else ""
    if first in _TINY:
        amount, rest = None, " ".join(words[1:])
    elif amount is not None:
        two = "".join(w.lower().rstrip(".") for w in words[:2])
        if two in ("floz", "fluidounce", "fluidounces"):
            unit, rest = "fl oz", " ".join(words[2:])
        elif first in _ALIASES:
            unit, rest = _ALIASES[first], " ".join(words[1:])
    rest = re.sub(r"^of\s+", "", rest, flags=re.IGNORECASE)
    name = _core(rest)
    return Item(amount, unit, name, _key(name))


def _ceil(value, step):
    return Fraction(math.ceil(value / step)) * step


def _metric(kind):
    return kind.startswith("metric")


def _tidy(value, metric, unit=None):
    """A total as it reads well: in eighths (tablespoons in halves; cups in thirds too), or two decimals at most
    (metric). Rounded up, to buy enough, except that a sliver over (a teaspoon on 3 cups) is dropped."""
    if metric:
        return _ceil(value, Fraction(1, 100))
    step = _STEP.get(unit, Fraction(1, 8))
    if (value / step).denominator == 1 or (unit == "cup" and value.denominator == 3):
        return value
    below = Fraction(math.floor(value / step)) * step
    if below and (value - below) / value <= _SLIVER:
        return below
    return _ceil(value, step)


def _in_best_unit(total, kind, involved):
    """(unit, amount) for a total in the kind's smallest unit: the largest unit it reads well in. A unit is tried when
    it is a usual one for the kind (tsp, tbsp, cup) or one of the items used it (pints)."""
    candidates = sorted(
        (u for u, (_, _, k, _, offered) in _UNITS.items() if k == kind and (offered or u in involved)),
        key=lambda u: _UNITS[u][3],
        reverse=True,
    )
    metric = _metric(kind)
    for i, unit in enumerate(candidates):
        value = total / _UNITS[unit][3]
        last = i == len(candidates) - 1
        if not last and value < (1 if metric else _SMALLEST_SHOWN.get(unit, 1)):
            continue
        shown = _tidy(value, metric, unit)
        if last or abs(shown - value) / value <= _ROUNDING:
            return unit, shown
    raise AssertionError("unreachable: the last candidate always fits")


def _format(value, metric):
    if metric:
        return f"{float(value):.2f}".rstrip("0").rstrip(".")
    whole = math.floor(value)
    part = value - whole
    if not part:
        return str(whole)
    return f"{whole} {part}" if whole else str(part)


def _text(amount, unit, name):
    """An item written back out: '3/4 cup unsalted butter', '3 onions'."""
    if unit:
        singular, plural, kind, _, _ = _UNITS[unit]
        return f"{_format(amount, _metric(kind))} {plural if amount > 1 else singular} {name}"
    words = name.split(" ")
    if amount > 1 and words and _singular(words[-1].lower()) == words[-1].lower():
        words[-1] = _plural(words[-1])
    return f"{_format(amount, False)} {' '.join(words)}"


# _added_up's answer when the item on the list already covers the new one
COVERED = "covered"


def _added_up(old, new):
    """(amount, unit) old becomes with new added; COVERED when old has no amount or new has none (nothing changes);
    None when they don't add up (units of different kinds)."""
    if old.amount is None or new.amount is None:
        return COVERED
    if old.unit is None and new.unit is None:
        return _tidy(old.amount + new.amount, False), None
    if old.unit is None or new.unit is None or _UNITS[old.unit][2] != _UNITS[new.unit][2]:
        return None
    if old.unit in _COUNTED:  # cans, cloves: a kind of their own, so the same unit
        return _tidy(old.amount + new.amount, False), old.unit
    total = old.amount * _UNITS[old.unit][3] + new.amount * _UNITS[new.unit][3]
    unit, amount = _in_best_unit(total, _UNITS[old.unit][2], {old.unit, new.unit})
    return amount, unit


def combine(existing, new_texts):
    """
    existing: the list's open items, as [(id, text)]. new_texts: what to add, in order.
    Returns (changed, added, combined): changed is {id: new text} for existing items that grew, added the texts of the
    new items to make, and combined how many of new_texts went into another item rather than a line of their own.
    New items combine with each other too ("1/4 tsp salt" twice in one recipe makes one line).
    """
    entries = [[item_id, parse(text)] for item_id, text in existing]
    changed, added, combined = {}, [], 0
    for text in new_texts:
        new = parse(text)
        for entry in entries:
            old = entry[1]
            if not new.key or old.key != new.key:
                continue
            result = _added_up(old, new)
            if result is None:
                continue
            if result != COVERED:
                amount, unit = result
                entry[1] = Item(amount, unit, old.name, old.key)
                grown = _text(amount, unit, old.name)
                if isinstance(entry[0], tuple):  # made in this call
                    added[entry[0][1]] = grown
                else:
                    changed[entry[0]] = grown
            combined += 1
            break
        else:
            entries.append([("new", len(added)), new])
            added.append(text)
    return changed, added, combined

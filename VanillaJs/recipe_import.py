"""
Reads a recipe from a web page or a photo, as a draft for the recipe form. Nothing is saved here: the app opens the
draft in the recipe form, where it is checked and saved through POST /api/recipes.

A web page is fetched here (so the address checks below apply), then read in three ways, the first that works:
  1. The recipe data most recipe sites put in the page for search engines (schema.org Recipe, as JSON-LD). Exact,
     and needs no AI. Read here first: it keeps a recipe's sections ("For the sauce:") as the library doesn't.
  2. recipe-scrapers, for the rest: parsers written for hundreds of recipe sites, and the same recipe data put in
     as microdata (itemprop="recipeIngredient") rather than JSON-LD, as older sites and plugins do.
  3. The AI (ask_ollama in ai_event_pipeline.py), given the page's main text: its <main> or <article>, without
     menus, sidebars and comments.
When a site won't let the app in (bot protection) or there is no recipe to be found, the phone offers the other
ways in: the recipe's text, copied from the page and pasted (recipe_from_text), or a screenshot (recipe_from_image).
A photo (a recipe card, a cookbook page, a screenshot) always goes to the AI.

Only public web pages are fetched: an address on the home network (the router, the Pi, ...) is refused, since the
server would otherwise open pages for whoever can reach the app that they couldn't open themselves. Set
RECIPE_FETCH_ALLOW_PRIVATE=1 in .env to allow them (e.g. a recipe server of your own on the network).

The draft's shape is the recipe API's: {title, description, ingredients: [str], steps: [str], category, servings,
prep_minutes, cook_minutes, image_url, source_url, notes}. category is the recipe box's section, guessed from what
the page calls the recipe (recipeCategory: "Dessert", "Main Course", ...) or by the AI. Anything not found is null (or an empty list).
"""

import ipaddress
import json
import logging
import os
import re
import socket
from html import unescape
from html.parser import HTMLParser
from urllib.parse import urljoin, urlsplit

import requests

from ai_event_pipeline import AiError, ask_ollama

logger = logging.getLogger(__name__)

try:
    from recipe_scrapers import scrape_html
except ImportError:  # not installed yet (pip install -r requirements.txt): the other ways of reading still work
    scrape_html = None
    logger.warning("recipe-scrapers isn't installed: recipe links are read from their JSON-LD or by the AI only")

FETCH_TIMEOUT_SECONDS = 15
MAX_REDIRECTS = 5
# Recipe pages are big (ads, comments). The recipe data sits well inside this; past it the page is cut off.
MAX_PAGE_BYTES = 5 * 1024 * 1024
# The page text given to the AI: the recipe is in there, and with the prompt and answer it fits the 8k context
MAX_AI_TEXT = 12_000
# How the app asks for a page. Honestly, as an app and not a browser: bot protection (Cloudflare) sees through a
# request that claims to be Chrome without being it, and challenges it, where an app that says what it is gets the
# page (tried on 20 recipe sites, Dec 2026: claiming to be Chrome lost three sites and won none; sending no name at
# all lost more). Sites that still refuse are left to the phone: pasting the recipe's text, or a screenshot.
REQUEST_HEADERS = {
    "User-Agent": "Mozilla/5.0 (compatible; HighlightCalendar/1.0; recipe import)",
    "Accept": "text/html,application/xhtml+xml",
    "Accept-Language": "en-US,en;q=0.9",
}
# The main part of a page (its <main> or <article>) is given to the AI instead of the whole page when it holds at
# least this much text
MIN_MAIN_TEXT = 500
# Pasted text: more than any recipe, less than a whole book
MAX_PASTED_TEXT = 100_000

# The recipe box's sections. A meal slot's name is the same word (dessert has no slot of its own).
RECIPE_CATEGORIES = ("breakfast", "lunch", "dinner", "snack", "dessert")

MAX_TITLE = 200
MAX_TEXT = 2000
MAX_LINE = 500
MAX_LINES = 150
MAX_SERVINGS = 60
MAX_URL = 2000
MAX_MINUTES = 10_000

RECIPE_SCHEMA = {
    "type": "object",
    "properties": {
        "title": {"type": "string"},
        "description": {"type": ["string", "null"]},
        "servings": {"type": ["string", "null"], "description": "as written, e.g. '4' or 'Makes 24 cookies'"},
        "prep_minutes": {"type": ["integer", "null"]},
        "cook_minutes": {"type": ["integer", "null"]},
        "ingredients": {"type": "array", "items": {"type": "string"}},
        "steps": {"type": "array", "items": {"type": "string"}},
        "category": {"type": ["string", "null"], "enum": [*RECIPE_CATEGORIES, None]},
        "notes": {"type": ["string", "null"]},
    },
    "required": ["title", "description", "servings", "prep_minutes", "cook_minutes", "ingredients", "steps",
                 "category", "notes"],
}

_RECIPE_RULES = (
    "- title: the dish's name.\n"
    "- description: one or two sentences about it, else null.\n"
    "- servings: how many it serves or makes, as written, else null.\n"
    "- prep_minutes / cook_minutes: whole minutes, else null.\n"
    "- ingredients: one entry per ingredient, with its amount, as written.\n"
    "- steps: the method, one entry per step, in order, without step numbers.\n"
    "- category: when it is usually eaten: breakfast, lunch, dinner (a main dish), snack (or a starter or a "
    "drink), dessert (or a sweet bake), else null.\n"
    "- notes: tips, variations or storage notes worth keeping, in a sentence or two, else null.\n"
    "Only use what is given. If there is no recipe, return an empty title and empty lists."
)


class RecipeImportError(AiError):
    """Something the user should be told, with the HTTP status to answer with. A problem with the site is a 422, not
    a 502-504: the app takes those to mean the calendar server itself can't be reached."""


# ---------------------------------------------------------------------------------------------------------------
# Cleaning a draft (also used on what the AI answers)
# ---------------------------------------------------------------------------------------------------------------

_TAG = re.compile(r"<[^>]+>")
_BREAK = re.compile(r"<\s*(?:br|/p|/li|/div|/h\d)\s*/?\s*>", re.IGNORECASE)
_STEP_NUMBER = re.compile(r"^(?:step\s*)?\d{1,2}\s*[.):\-]\s+", re.IGNORECASE)


def _text(value, limit):
    """One line of plain text: tags removed, entities decoded, spacing tidied. None when empty."""
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        value = str(value)
    if not isinstance(value, str):
        return None
    value = " ".join(unescape(_TAG.sub(" ", value)).split())
    return value[:limit] or None


def _lines(values):
    """A list of short texts, blanks dropped."""
    if not isinstance(values, list):
        return []
    out = [line for line in (_text(v, MAX_LINE) for v in values) if line]
    return out[:MAX_LINES]


def _minutes(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return int(value) if 0 <= value <= MAX_MINUTES else None


def _http_url(value):
    if not isinstance(value, str):
        return None
    value = value.strip()
    return value if len(value) <= MAX_URL and urlsplit(value).scheme in ("http", "https") else None


# What sites call a recipe (schema.org recipeCategory), to a section. Checked in this order, so "Dessert" or
# "Breakfast Cookies" is placed before a vaguer word like "Main" could place it.
_CATEGORY_WORDS = (
    ("dessert", re.compile(r"dessert|pudding|\bcakes?\b|cupcake|cookie|brownie|\bpies?\b|\btarts?\b|\bsweets\b|candy|ice cream",
                           re.IGNORECASE)),  # whole words: not the cake in pancakes, the tart in starter
    ("breakfast", re.compile(r"breakfast|brunch|pancake|waffle|porridge|oatmeal", re.IGNORECASE)),
    ("snack", re.compile(r"snack|appeti[sz]er|starter|\bdips?\b|finger food|drink|beverage|smoothie",
                         re.IGNORECASE)),
    ("lunch", re.compile(r"lunch|sandwich", re.IGNORECASE)),
    ("dinner", re.compile(r"dinner|supper|\bmains?\b|main (?:course|dish)|entr[eé]e", re.IGNORECASE)),
)


def category_from(value):
    """A recipe box section from a category as given: one of ours, or what a page calls it ("Main Course",
    ["Dessert", "Baking"]). None when it says nothing we can place (e.g. "Side Dish")."""
    if isinstance(value, str):
        value = re.split(r"[,;/|]", value)
    if not isinstance(value, list):
        return None
    texts = [v.strip() for v in value if isinstance(v, str) and v.strip()]
    for text in texts:
        if text.lower() in RECIPE_CATEGORIES:
            return text.lower()
    for category, words in _CATEGORY_WORDS:
        if any(words.search(text) for text in texts):
            return category
    return None


def clean_draft(raw):
    """A draft in the recipe API's shape, from what a page or the AI gave. Never raises."""
    raw = raw if isinstance(raw, dict) else {}
    steps = [_STEP_NUMBER.sub("", s) for s in _lines(raw.get("steps"))]
    return {
        "title": _text(raw.get("title"), MAX_TITLE),
        "description": _text(raw.get("description"), MAX_TEXT),
        "ingredients": _lines(raw.get("ingredients")),
        "steps": [s for s in steps if s],
        "category": category_from(raw.get("category")),
        "servings": _text(raw.get("servings"), MAX_SERVINGS),
        "prep_minutes": _minutes(raw.get("prep_minutes")),
        "cook_minutes": _minutes(raw.get("cook_minutes")),
        "image_url": _http_url(raw.get("image_url")),
        # A picture kept in the database (recipe_pictures.py): the photo the recipe was read from
        "image_id": _image_id(raw.get("image_id")),
        "source_url": _http_url(raw.get("source_url")),
        "notes": _text(raw.get("notes"), MAX_TEXT),
    }


def _image_id(value):
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


# ---------------------------------------------------------------------------------------------------------------
# Fetching a page
# ---------------------------------------------------------------------------------------------------------------

def check_url(url):
    """Refuses anything but a public http(s) address. Raises RecipeImportError."""
    if not isinstance(url, str) or len(url) > MAX_URL:
        raise RecipeImportError("Paste the web address of the recipe", 400)
    parts = urlsplit(url.strip())
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise RecipeImportError("Paste a web address starting with http:// or https://", 400)
    if os.environ.get("RECIPE_FETCH_ALLOW_PRIVATE") == "1":
        return
    try:
        port = parts.port or (443 if parts.scheme == "https" else 80)
        infos = socket.getaddrinfo(parts.hostname, port, proto=socket.IPPROTO_TCP)
    except (socket.gaierror, ValueError):
        raise RecipeImportError(f"Couldn't find the site {parts.hostname}. Check the address.", 400)
    for info in infos:
        ip = ipaddress.ip_address(info[4][0].split("%")[0])
        if getattr(ip, "ipv4_mapped", None):
            ip = ip.ipv4_mapped
        if not ip.is_global:
            raise RecipeImportError("That address is on a private network: only public web pages can be read.",
                                    400)


def fetch_page(url):
    """(html, final url) of a public web page. Redirects are followed by hand so each address is checked."""
    for _ in range(MAX_REDIRECTS + 1):
        check_url(url)
        try:
            response = requests.get(
                url, timeout=FETCH_TIMEOUT_SECONDS, allow_redirects=False, stream=True,
                headers=REQUEST_HEADERS,
            )
        except requests.Timeout:
            raise RecipeImportError("The site took too long to answer. Try again later.", 422)
        except requests.RequestException as exc:
            logger.info("Fetching %s failed: %s", url, exc)
            raise RecipeImportError("Couldn't open that page. Check the address.", 422)
        with response:
            if response.is_redirect:
                url = urljoin(url, response.headers.get("Location", ""))
                continue
            # A bot check: refused outright, or a "checking your browser" page in place of the recipe
            if response.status_code in (401, 403, 429) or response.headers.get("cf-mitigated") == "challenge":
                raise RecipeImportError("The site wouldn't let the app read that page.", 422)
            if response.status_code == 404:
                raise RecipeImportError("That page doesn't exist. Check the address.", 400)
            if not response.ok:
                raise RecipeImportError(f"The site answered with an error ({response.status_code}).", 422)
            content_type = response.headers.get("Content-Type", "").lower()
            if content_type and "html" not in content_type:
                raise RecipeImportError("That link isn't a web page.", 400)
            body = bytearray()
            for chunk in response.iter_content(64 * 1024):
                body += chunk
                if len(body) >= MAX_PAGE_BYTES:
                    break
            encoding = response.encoding if "charset=" in content_type else None
            try:
                return bytes(body).decode(encoding or "utf-8", errors="replace"), url
            except LookupError:
                return bytes(body).decode("utf-8", errors="replace"), url
    raise RecipeImportError("That page sent the app round in circles (too many redirects).", 422)


# ---------------------------------------------------------------------------------------------------------------
# Reading a page
# ---------------------------------------------------------------------------------------------------------------

class _PageReader(HTMLParser):
    """Collects a page's JSON-LD blocks, its share image, and its visible text, both all of it and that of its main
    part (<main>, <article>), leaving out menus, sidebars and comments."""

    _VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track",
             "wbr"}
    # Never text worth reading: code, pictures, menus, sidebars
    _SKIP = {"script", "style", "noscript", "svg", "template", "iframe", "nav", "aside"}
    _MAIN = {"main", "article"}
    _BLOCK = {"p", "div", "li", "br", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "section", "article", "ul", "ol"}
    # The comments under a post: id="comments", class="comment-list", ... (but not <body class="comments-open">)
    _COMMENTS = re.compile(r"\bcomments?\b", re.IGNORECASE)
    _NEVER_COMMENTS = {"html", "body", "main", "article"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.json_ld = []
        self.image = None
        self.title = None
        self._text = []
        self._main = []
        self._open = []  # (tag, skipped, main) of each element we are inside
        self._skipping = 0
        self._in_main = 0
        self._in_ld = False
        self._in_title = False
        self._buffer = []

    def _skipped(self, tag, attrs):
        if tag in self._SKIP:
            return True
        # The site's own header and footer, but not an article's (which may hold the recipe's name)
        if tag in ("header", "footer") and not self._in_main:
            return True
        names = f"{attrs.get('id') or ''} {attrs.get('class') or ''}"
        return tag not in self._NEVER_COMMENTS and bool(self._COMMENTS.search(names))

    def _newline(self):
        self._text.append("\n")
        if self._in_main:
            self._main.append("\n")

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "script" and (attrs.get("type") or "").lower().strip() == "application/ld+json":
            self._in_ld = True
            self._buffer = []
        if tag == "meta" and (attrs.get("property") or attrs.get("name")) in ("og:image", "twitter:image"):
            self.image = self.image or attrs.get("content")
        if tag == "title" and not self._skipping and self.title is None:  # not an <svg>'s own <title>
            self._in_title = True
        if tag in self._BLOCK:
            self._newline()
        if tag in self._VOID:
            return
        skipped = self._skipped(tag, attrs)
        main = tag in self._MAIN or (attrs.get("role") or "").lower() == "main"
        self._open.append((tag, skipped, main))
        self._skipping += skipped
        self._in_main += main

    def handle_endtag(self, tag):
        if tag == "script" and self._in_ld:
            self._in_ld = False
            self.json_ld.append("".join(self._buffer))
        if tag == "title":
            self._in_title = False
        if tag in self._BLOCK:
            self._newline()
        # Close it, and whatever was left open inside it. A closing tag with nothing to close is ignored.
        if any(open_tag == tag for open_tag, _, _ in self._open):
            while self._open:
                open_tag, skipped, main = self._open.pop()
                self._skipping -= skipped
                self._in_main -= main
                if open_tag == tag:
                    break

    def handle_data(self, data):
        if self._in_ld:
            self._buffer.append(data)
        elif self._in_title:
            self.title = (self.title or "") + data
        elif not self._skipping:
            self._text.append(data)
            if self._in_main:
                self._main.append(data)

    @staticmethod
    def _tidy(parts):
        lines = (" ".join(line.split()) for line in "".join(parts).splitlines())
        return "\n".join(line for line in lines if line)

    def visible_text(self):
        return self._tidy(self._text)

    def main_text(self):
        """The text of the page's main part, or of the whole page when it has none worth the name."""
        main = self._tidy(self._main)
        return main if len(main) >= MIN_MAIN_TEXT else self.visible_text()


def _is_recipe(node):
    kind = node.get("@type")
    kinds = kind if isinstance(kind, list) else [kind]
    return any(isinstance(k, str) and k.rsplit("/", 1)[-1] == "Recipe" for k in kinds)


def _find_recipe(node, depth=0):
    """The first schema.org Recipe in a JSON-LD block, looking through lists, @graph and mainEntity."""
    if depth > 6:
        return None
    if isinstance(node, list):
        for item in node:
            found = _find_recipe(item, depth + 1)
            if found:
                return found
    elif isinstance(node, dict):
        if _is_recipe(node):
            return node
        for key in ("@graph", "mainEntity", "itemListElement"):
            found = _find_recipe(node.get(key), depth + 1)
            if found:
                return found
    return None


_DURATION = re.compile(r"^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:[\d.]+S)?)?$", re.IGNORECASE)


def _duration_minutes(value):
    """Minutes in an ISO 8601 duration like PT1H30M."""
    if not isinstance(value, str):
        return None
    match = _DURATION.match(value.strip())
    if not match or not any(match.groups()):
        return None
    days, hours, minutes = (int(g or 0) for g in match.groups())
    return days * 1440 + hours * 60 + minutes


def _steps_from(value):
    """recipeInstructions in any of its shapes: a text (maybe HTML), a list of texts, HowToSteps, HowToSections."""
    if isinstance(value, str):
        return [line for line in (_text(part, MAX_LINE) for part in _BREAK.sub("\n", value).splitlines()) if line]
    if isinstance(value, dict):
        if "itemListElement" in value:
            section = _text(value.get("name"), MAX_LINE)
            steps = _steps_from(value["itemListElement"])
            return ([f"{section}:"] if section and steps else []) + steps
        text = value.get("text") or value.get("name")
        return [text] if isinstance(text, str) and text.strip() else []
    if isinstance(value, list):
        return [step for item in value for step in _steps_from(item)]
    return []


def _servings_from(value):
    if isinstance(value, list):
        texts = [t for t in (_text(v, MAX_SERVINGS) for v in value) if t]
        return max(texts, key=len) if texts else None
    return _text(value, MAX_SERVINGS)


def _image_from(value):
    if isinstance(value, list):
        return next((url for url in map(_image_from, value) if url), None)
    if isinstance(value, dict):
        return _image_from(value.get("url") or value.get("contentUrl"))
    return _http_url(value)


def recipe_from_json_ld(blocks):
    """A draft from the page's schema.org Recipe, or None when it has none."""
    for block in blocks:
        try:
            data = json.loads(block.strip())
        except ValueError:
            continue
        recipe = _find_recipe(data)
        if not recipe:
            continue
        draft = clean_draft({
            "title": recipe.get("name") or recipe.get("headline"),
            "description": recipe.get("description"),
            "ingredients": recipe.get("recipeIngredient") or recipe.get("ingredients"),
            "steps": _steps_from(recipe.get("recipeInstructions")),
            "category": recipe.get("recipeCategory"),
            "servings": _servings_from(recipe.get("recipeYield")),
            "prep_minutes": _duration_minutes(recipe.get("prepTime")),
            "cook_minutes": _duration_minutes(recipe.get("cookTime")),
            "image_url": _image_from(recipe.get("image")),
        })
        # Only the total given: show it as cooking time rather than lose it
        if draft["prep_minutes"] is None and draft["cook_minutes"] is None:
            draft["cook_minutes"] = _minutes(_duration_minutes(recipe.get("totalTime")))
        if draft["title"]:
            return draft
    return None


def _scraped(scraper, field):
    """One field from recipe-scrapers, or None when the page hasn't it (each field raises in its own way)."""
    try:
        return getattr(scraper, field)()
    except Exception:
        return None


def recipe_from_scraper(html, url):
    """A draft read by recipe-scrapers, or None when it finds no recipe (or isn't installed)."""
    if scrape_html is None:
        return None
    try:
        scraper = scrape_html(html, org_url=url, supported_only=False)
    except Exception as exc:  # no recipe data on a site it has no parser for, or a page it can't make sense of
        logger.info("recipe-scrapers couldn't read %s: %s", url, exc)
        return None
    image = _scraped(scraper, "image")
    draft = clean_draft({
        "title": _scraped(scraper, "title"),
        "description": _scraped(scraper, "description"),
        "ingredients": _scraped(scraper, "ingredients"),
        "steps": _scraped(scraper, "instructions_list"),
        "category": _scraped(scraper, "category"),
        "servings": _scraped(scraper, "yields"),
        "prep_minutes": _scraped(scraper, "prep_time"),
        "cook_minutes": _scraped(scraper, "cook_time"),
        "image_url": urljoin(url, image) if isinstance(image, str) and image else None,
    })
    if draft["prep_minutes"] is None and draft["cook_minutes"] is None:
        draft["cook_minutes"] = _minutes(_scraped(scraper, "total_time"))
    if not draft["title"] or not (draft["ingredients"] or draft["steps"]):
        return None
    return draft


def _from_ai(prompt, image_bytes=None, *, what):
    draft = clean_draft(ask_ollama(prompt, RECIPE_SCHEMA, image_bytes, what=what))
    if not draft["title"] or not (draft["ingredients"] or draft["steps"]):
        return None
    return draft


def recipe_from_html(html, url):
    """A draft from a page's HTML: its recipe data if it has some, else what the AI makes of its main text. None
    when there is no recipe in it."""
    reader = _PageReader()
    try:
        reader.feed(html)
        reader.close()
    except Exception:  # a page broken enough to trip the parser: use what was read so far
        logger.info("Couldn't parse all of %s", url, exc_info=True)
    draft = recipe_from_json_ld(reader.json_ld) or recipe_from_scraper(html, url)
    if draft is None:
        text = reader.main_text()
        if len(text) < 80:
            return None
        title = _text(reader.title, MAX_TITLE) or ""
        prompt = (
            f"Below is the text of the web page \"{title}\". Find the recipe on it and give it back.\n"
            f"{_RECIPE_RULES}\n\n--- PAGE TEXT ---\n{text[:MAX_AI_TEXT]}"
        )
        draft = _from_ai(prompt, what="the page")
        if draft is None:
            return None
    draft["source_url"] = _http_url(url)
    draft["image_url"] = draft["image_url"] or _http_url(urljoin(url, reader.image) if reader.image else None)
    return draft


def recipe_from_url(url):
    """A draft read from a web page. Raises RecipeImportError (or AiError) for anything the user should see."""
    html, final_url = fetch_page(url.strip() if isinstance(url, str) else url)
    draft = recipe_from_html(html, final_url)
    if draft is None:
        raise RecipeImportError("No recipe was found on that page.", 422)
    return draft


def recipe_from_text(text, url=None):
    """A draft read by the AI from a recipe's text, copied from a page the app couldn't open (or from anywhere).
    `url` is the page it came from, if known. Raises RecipeImportError (or AiError) for anything the user should see."""
    if not isinstance(text, str) or not text.strip():
        raise RecipeImportError("Paste the recipe's text", 400)
    text = text.strip()[:MAX_PASTED_TEXT]
    prompt = (
        "Below is text someone copied from a recipe: maybe the whole page, with other things around the recipe. "
        "Find the recipe in it and give it back.\n"
        f"{_RECIPE_RULES}\n\n--- TEXT ---\n{text[:MAX_AI_TEXT]}"
    )
    draft = _from_ai(prompt, what="the text")
    if draft is None:
        raise RecipeImportError("No recipe was found in that text. Copy the ingredients and the steps too.", 422)
    draft["source_url"] = _http_url(url)
    return draft


def recipe_from_image(image_bytes):
    """A draft read from a photo of a recipe. Raises AiError for anything the user should see."""
    prompt = (
        "This is a photo of a recipe: a recipe card, a cookbook or magazine page, a handwritten note or a "
        "screenshot. Read the recipe in it and give it back.\n" + _RECIPE_RULES
    )
    draft = _from_ai(prompt, image_bytes, what="the photo")
    if draft is None:
        raise RecipeImportError("No recipe was found in the photo. Try a closer, sharper photo.", 422)
    return draft

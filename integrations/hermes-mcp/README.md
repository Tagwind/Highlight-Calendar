# Highlight calendar tools for Hermes (MCP server)

Lets Hermes Agent hand events it finds to the Highlight calendar, and answer questions about the household. Email a flyer photo, or write "dinner at Joe's Friday at 7", to Hermes, and the event appears in the app under **To review**. Email "what's on Saturday?" or "send me the grocery list", and Hermes emails back the answer.

**Nothing goes on the calendar without a person checking it.** Every tool here only adds to the review list, or only reads. A misread photo, or a hostile email that gets past the sender allowlist, can at worst leave something there to dismiss.

## Tools

| Tool | What it does |
|---|---|
| `read_events_from_image` | Reads a photo Hermes received and puts every event in it on the review list. Converts any format (HEIC, WebP, GIF...) to a small JPEG first. |
| `add_event_for_review` | Puts one event described in words on the review list. |
| `list_events_for_review` | What's waiting on the review list. |
| `list_profiles` | The household's profiles, so Hermes can tell the sender which names exist. |
| `calendar_today` | Today's date in the calendar's time zone, for "next Friday" and the like. |
| `calendar_events` | What's on the calendar from one day to another, in the calendar's time zone. |
| `planned_meals` | The meals planned from one day to another. |
| `find_recipe` | A recipe from the recipe box, with its ingredients and steps. |
| `get_list` | What's still on a list (Groceries by default, To-Dos, or one by name), without ticked-off items. Used for "send me the grocery list". |
| `chores` | Each person's chores for a day, done or not, and their stars. |
| `weather_forecast` | The weather now and for the coming days, at the weather location set in the app. |
| `get_meal_plan_request` | A "Plan with AI" request from the meals screen: the empty meals to fill, its rules, the recipe box and recent meals. |
| `suggest_meals` | Answers it: puts the picks on the meal plan as suggestions to keep or remove. The app checks each against the rules. |
| `report_meal_plan_problem` | Answers it when nothing can be planned, with why. |

The meal-plan tools are used by the `highlight-meal-plan` webhook route (docs/SETUP_NOTES.md, "Plan with AI").

Photos are read only from Hermes' own image caches (`/opt/data/cache`, `/opt/data/image_cache`), so the model can't be talked into sending any other file from the container.

## How it runs

Hermes starts the server itself (over stdio) inside its container, using the Python that comes with Hermes. That Python already has `mcp`, `requests`, Pillow and HEIC support, so nothing needs installing. The server calls the calendar's API:
- `POST /api/events/from-image`, which reads a photo with Ollama and saves what it finds as pending events.
- `POST` and `GET /api/pending-events`.
- `GET /api/settings/time`.
- For questions, only reads: `GET /api/events`, `/api/meals`, `/api/recipes`, `/api/lists`, `/api/tasks/today`, `/api/settings/weather` and `/api/weather`.

## Setup

1. **Restart the calendar (Flask)** so it has the routes this uses.

2. **Mount this folder into the Hermes container.** In the Docker Compose file, under `hermes:` → `volumes:`:
   ```yaml
       - "E:/Github/Highlight Calendar/integrations/hermes-mcp:/opt/highlight-mcp:ro"
   ```
   Then `docker compose up -d hermes` to recreate the container.

3. **Tell Hermes about the server.** In `C:\Users\<you>\.hermes\config.yaml`, add at the top level:
   ```yaml
   mcp_servers:
     highlight-calendar:
       command: /opt/hermes/.venv/bin/python
       args: ["/opt/highlight-mcp/highlight_calendar_mcp.py"]
       env:
         # Flask on the same PC as Docker. On the Pi: http://<Pi's IP>:5000
         HIGHLIGHT_URL: "http://host.docker.internal:5000"
   ```

4. **Give the email channel only these tools.** In the same file, under the existing `platform_toolsets:`:
   ```yaml
     email: [highlight-calendar]
   ```
   A server's name in a platform's list works as an allowlist. Email then gets the calendar tools and nothing else: no terminal, web or file tools that an email could try to misuse.

   Hermes also adds its `mobile_device` tools to every platform, allowlist or not. Turn them off in the same file:
   ```yaml
   agent:
     disabled_toolsets: [mobile_device]
   ```
   This applies to every platform; nothing here uses those tools.

5. **Set up the email channel**, if it isn't already: `docker exec -it hermes hermes gateway setup`, then choose Email. Set `EMAIL_ALLOWED_USERS` and `EMAIL_AUTHSERV_ID` (see `docs/SETUP_NOTES.md`, section 5).

6. `docker restart hermes`, then check:
   - `docker exec hermes hermes tools --summary` should list the `highlight-calendar` tools for email.
   - `docker logs hermes` should show no errors starting the server.

## Trying it

Email the Hermes address from an allowed sender, with a flyer photo attached. Within a minute (more if the model has to load), Hermes should reply with what it found, and the companion app's **To review** tile should count it. Each event shows "Emailed by ...". On a large screen, the notification center says "N events ready for review" (within a minute); clicking it opens the list.

### Asking questions

Email a question instead: "what's on this weekend?", "what's for dinner tonight?", "what do I need for the lasagna?", "has Jack done his chores?", "will it snow tomorrow?". For **"send me the grocery list"**, Hermes' reply is the list, one item per line. The subject doesn't matter for questions. Only the allowed senders get answers, as with flyers.

If Settings > Time zone is left empty in the app (each screen uses its own), the tools take the weather location's time zone for "today" and event times.

### Replies to flyers

Hermes' reply only summarises what went on the review list. It can't approve events, so it won't ask you to; approving is done in the app.

### Who the events are for

Put profile names in the subject, separated by commas, for example **`Emma, Jack`**. The model never handles the subject: the server reads it, and the sender, from the email itself in Hermes' session store (`/opt/data/state.db`, read-only), and decides whether it names profiles. Hermes saves the incoming email there, starting with `[Subject: ...]`, before it runs any tool. With a photo, the server finds the email that photo came in; for an event described in words, it takes the latest email (within 30 minutes). Asking the small model to copy the subject proved unreliable: it put the subject in the sender field, left it out, or made one up from the flyer's title. The events then show "For Emma, Jack" in the review list, and those profiles are filled in when you open the event to add it.
- Matching ignores case and extra spaces. A first name works if only one profile has it ("Emma" finds "Emma Smith").
- Small typos are forgiven: a letter missing, extra or wrong, or two letters swapped ("Emmma", "Jakc"). One typo is allowed in names up to 5 letters, two in longer ones, none in names under 3 letters. A typo is only corrected when exactly one profile is that close, and Hermes' reply says what it assumed ("Taken as typos: 'Emmma' as Emma Smith").
- Names that match no profile are left off, and Hermes' reply says which ones, with the list of profiles.
- "Fwd:" and "Re:" are ignored. But a *reply* in an existing thread doesn't reach Hermes with its subject at all (the email plugin drops subjects starting with "Re:"), so start a new email to name profiles.
- A subject that isn't a list of names (e.g. "Soccer flyer") is ignored. Leave the subject empty, or use something like that, for events that are for nobody in particular.

## Notes

- **The PC has to be on:** Ollama and Hermes run there.
- **Moving Flask to the Pi:** set `HIGHLIGHT_URL` to the Pi's address, and make sure the Pi is reachable from the PC.
- **After updating these tools**, `docker restart hermes`. Hermes keeps the server running, so it only sees new tools after a restart.
- **Model swapping:** Hermes and the photo reading share the `qwen3.5:9b` model, but at different context sizes (64k and 8k). Ollama reloads the model when switching between them, which takes a few seconds.
- **One conversation per sender.** Hermes keeps every email from a sender in one ongoing conversation, so it can pick up old habits from earlier replies. Email `/new` (empty subject, `/new` as the whole body) to start fresh, e.g. after changing these instructions.
- **The inbox isn't cleaned up.** Hermes marks mail it has read as read, but never deletes it. Gmail's 15GB takes years to fill with flyer photos. To keep it tidy anyway, use a Google Apps Script in the Hermes Gmail account with a daily trigger that trashes read mail older than 30 days (see `docs/SETUP_NOTES.md`, section 5).
- **Testing the server without Hermes running:** start a throwaway container from the Hermes image with this folder mounted at `/opt/highlight-mcp`, and connect an MCP client to `/opt/hermes/.venv/bin/python /opt/highlight-mcp/highlight_calendar_mcp.py` over stdio. This is how it was tested.

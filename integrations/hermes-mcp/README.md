# Highlight calendar tools for Hermes (MCP server)

Lets Hermes Agent hand events it finds to the Highlight calendar. Email a flyer photo, or write "dinner at Joe's Friday at 7", to Hermes, and the event appears in the app under **To review**.

**Nothing goes on the calendar without a person checking it.** Every tool here only adds to the review list. A misread photo, or a hostile email that gets past the sender allowlist, can at worst leave something there to dismiss.

## Tools

| Tool | What it does |
|---|---|
| `read_events_from_image` | Reads a photo Hermes received and puts every event in it on the review list. Converts any format (HEIC, WebP, GIF...) to a small JPEG first. |
| `add_event_for_review` | Puts one event described in words on the review list. |
| `list_events_for_review` | What's waiting on the review list. |
| `calendar_today` | Today's date in the calendar's time zone, for "next Friday" and the like. |

Photos are read only from Hermes' own image caches (`/opt/data/cache`, `/opt/data/image_cache`), so the model can't be talked into sending any other file from the container.

## How it runs

Hermes starts the server itself (over stdio) inside its container, using the Python that comes with Hermes. That Python already has `mcp`, `requests`, Pillow and HEIC support, so nothing needs installing. The server calls the calendar's API:
- `POST /api/events/from-image`, which reads a photo with Ollama and saves what it finds as pending events.
- `POST` and `GET /api/pending-events`.
- `GET /api/settings/time`.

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

5. **Set up the email channel**, if it isn't already: `docker exec -it hermes hermes gateway setup`, then choose Email. Set `EMAIL_ALLOWED_USERS` and `EMAIL_AUTHSERV_ID` (see `docs/SETUP_NOTES.md`, section 5).

6. `docker restart hermes`, then check:
   - `docker exec hermes hermes tools --summary` should list the `highlight-calendar` tools for email.
   - `docker logs hermes` should show no errors starting the server.

## Trying it

Email the Hermes address from an allowed sender, with a flyer photo attached. Within a minute (more if the model has to load), Hermes should reply with what it found, and the companion app's **To review** tile should count it. Each event shows "Emailed by ...".

## Notes

- **The PC has to be on:** Ollama and Hermes run there.
- **Moving Flask to the Pi:** set `HIGHLIGHT_URL` to the Pi's address, and make sure the Pi is reachable from the PC.
- **Model swapping:** Hermes and the photo reading share the `qwen3.5:9b` model, but at different context sizes (64k and 8k). Ollama reloads the model when switching between them, which takes a few seconds.
- **Testing the server without Hermes running:** start a throwaway container from the Hermes image with this folder mounted at `/opt/highlight-mcp`, and connect an MCP client to `/opt/hermes/.venv/bin/python /opt/highlight-mcp/highlight_calendar_mcp.py` over stdio. This is how it was tested.

# Setup notes

Working notes on everything it takes to set up Highlight Calendar from scratch. These are the raw material for:

1. **Setup instructions** for someone installing it.
2. **A first-run setup wizard** in the app (a future feature).

Keep this file up to date when a feature adds a setup step. Steps marked 🧙 could go in the wizard; the rest happen before the app can run, so instructions (or a setup check) have to cover them.

---

## The pieces

| Piece | Runs on | Needed? |
|---|---|---|
| Flask backend + the built Angular app | Raspberry Pi (the wall display), or any PC while developing | Yes |
| SQLite database (`calendar.db`) | Same machine as Flask | Yes, created automatically |
| Google Calendar sync | Google Cloud, through OAuth | Optional |
| Ollama (AI that reads photos) | A PC with an NVIDIA GPU, in Docker | Optional, for "Scan event" |
| Hermes Agent (AI assistant) | Same PC, in Docker | Optional, planned for email-to-event |
| Phone | Any phone on the home network | Optional, opens the companion app |
| An email account to send from (SMTP) | Any provider, e.g. the Hermes Gmail account | Optional, for reward emails |

---

## 1. Backend (Flask)

Python app in `VanillaJs/`.

1. Create a virtual environment and install `requirements.txt`.
2. Create `VanillaJs/.env` (never commit it). Settings it reads:

| Setting | Required | What it is |
|---|---|---|
| `FLASK_SECRET_KEY` | Yes | Any long random string. Signs the session cookie used during Google sign-in. |
| `TOKEN_ENCRYPTION_KEY` | Yes | Encrypts Google tokens in the database. Generate once: `python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"`. **Back it up**: losing it means reconnecting every calendar account. |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | For Google sync | From the Google Cloud OAuth client (section 3). |
| `OAUTH_REDIRECT_BASE` | For Google sync | The address the app is opened at, for Google's redirect. Default `http://localhost:5000`. |
| `ALLOWED_ORIGINS` | Sometimes | Extra origins allowed to send changes, comma-separated, e.g. `http://localhost:4200` for the Angular dev server. |
| `CALENDAR_DB_PATH` | No | Where the database lives. Default: `calendar.db` next to `app.py`. |
| `FLASK_DEBUG` | No | `1` turns on the debugger. **Development only, never on the Pi**: it runs any code it's sent. |
| `OLLAMA_URL` | For Scan event | Where Ollama listens. Default `http://localhost:11434`. On the Pi: the PC's address, e.g. `http://192.168.1.20:11434`. |
| `OLLAMA_VISION_MODEL` | No | Default `qwen3.5:9b`. Must be a model with vision. |
| `SMTP_HOST` | For reward emails | The mail server to send through, e.g. `smtp.gmail.com`. Email is off while this is empty. |
| `SMTP_PORT` | No | `587` (STARTTLS, the default) or `465` (TLS from the start). |
| `SMTP_USERNAME` / `SMTP_PASSWORD` | For reward emails | The account to sign in as. For Gmail, an **app password** (needs 2-step verification), not the normal password. The Hermes Gmail account and its app password work. |
| `SMTP_FROM` | No | The From address. Default: `SMTP_USERNAME`. |

3. Run it:
   - Development: `python app.py` (port 5000).
   - Pi: `gunicorn -c gunicorn.conf.py app:app`, as a systemd service (`highlight.service`) so it starts on boot. One worker on purpose (see `gunicorn.conf.py`).

**Gotchas**
- The app has no sign-in. Anyone on the home network can use it, so it must never be exposed to the internet.
- `build.sh` copies the backend files to the Pi over SSH (`pi@highlight`).

## 2. Frontend (Angular)

App in `Angular/highlight-calendar/`.

- Development: `npx ng serve` (port 4200). It forwards `/api` and `/auth` to Flask on 5000 (`proxy.conf.json`).
- To test on a phone: `npx ng serve --host 0.0.0.0`, then open `http://<PC's IP>:4200`. Windows Firewall may ask to allow it.
- Production: `npx ng build`, then the output is served by Flask from `VanillaJs/frontend/`.
- ❓ To confirm: the exact step that copies `dist/highlight-calendar` into `VanillaJs/frontend/`, and how it gets to the Pi.

## 3. Google Calendar (optional)

1. In Google Cloud Console, create a project and enable the **Google Calendar API**.
2. Set up the OAuth consent screen. While it's in testing, add each Google account that will connect as a test user.
3. Create an **OAuth client ID** (web application). Add the redirect URI **exactly** as `<OAUTH_REDIRECT_BASE>/auth/google/callback`, e.g. `http://localhost:5000/auth/google/callback`.
4. Put the client ID and secret in `.env`.

**Gotchas**
- Google allows plain `http` only for `localhost`. Signing in from any other address (like `http://highlight:5000` from a laptop) needs https, or has to be done on the Pi itself.
- Scopes asked for: read calendars, plus read and write events (for two-way sync).
- 🧙 Connecting accounts already has a wizard: `complex/wizards/connect-calendar-wizard` (Settings → Calendars).

## 4. AI: Ollama for "Scan event" (optional)

Lets the companion app read a photo of a flyer or calendar and suggest events.

**Needs:** a PC with an NVIDIA GPU (8GB works), Docker Desktop with WSL2 GPU support, and the PC switched on whenever scanning is used.

The Docker Compose file that works (Ollama and Hermes together):

```yaml
services:
  ollama:
    image: ollama/ollama
    container_name: ollama
    restart: unless-stopped
    ports:
      - "11434:11434"
    volumes:
      - ollama:/root/.ollama
    environment:
      - OLLAMA_CONTEXT_LENGTH=65536   # for Hermes; the app asks for 8192 per request
      - OLLAMA_FLASH_ATTENTION=1
      - OLLAMA_KV_CACHE_TYPE=q8_0
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: all
              capabilities: [gpu]

  hermes:
    image: nousresearch/hermes-agent:latest
    container_name: hermes
    restart: unless-stopped
    command: gateway run
    volumes:
      - C:/Users/<you>/.hermes:/opt/data

volumes:
  ollama:
    external: true
    name: ollama
```

Steps:
1. `docker compose up -d`.
2. `docker exec ollama ollama pull qwen3.5:9b`. It's about 6.6GB, and it does vision and tools, so the photo feature and Hermes share it.
3. **Check the GPU is used:** send any request, then `docker exec ollama ollama ps`. It should say `100% GPU` at an 8192 context.
4. If Flask isn't on the same PC, set `OLLAMA_URL` in `.env` and allow port 11434 through the PC's firewall. **Never forward 11434 on the router**: Ollama has no password.

What was measured on an RTX 3070 Ti (8GB) with `qwen3.5:9b`:

| Context | Where it runs | Speed |
|---|---|---|
| 8192 | 100% GPU | ~2s per photo once loaded, ~30s for the first photo after 5 idle minutes |
| 16384 | 85% GPU | slower |
| 65536 | 72% GPU | ~9 tokens/s (Hermes was slow because of this) |

The app asks for 8192 on each request and turns reasoning off, so the large default for Hermes doesn't slow photos down. Switching between Hermes and the app reloads the model, which takes a few seconds.

**Gotchas**
- HEIC photos: an iPhone converts them to JPEG when uploading through the app. An HEIC file picked on Android may fail to open ("couldn't be opened as a picture"); ❓ untested. A script reading files straight from disk needs JPG or PNG.
- 🧙 A wizard step could ask for the Ollama address and run a "Test connection" check: is it reachable, is the model there, is it on the GPU?

## 5. AI: Hermes Agent (optional)

Goal: email (or Telegram) a flyer from anywhere, and the events land in the app's pending list for approval.

- Hermes reads a mailbox (or chat) itself, so nothing on the home network needs to accept connections from the internet.
- Hermes calls the app's own API through MCP tools. The calendar logic stays in Flask. **Built:** `integrations/hermes-mcp/` (its README has the setup: a compose volume, `mcp_servers` in Hermes' config.yaml, and `platform_toolsets: email: [highlight-calendar]` so email gets only the calendar tools).
- **Security:** only accept mail from an allowlist of senders. Turn off Hermes' terminal and web tools for this agent, since an email could try to trick it.
- **Email is supported** through a plugin bundled with Hermes (`/opt/hermes/plugins/platforms/email/` in the image, checked 2026-12-16). It checks an IMAP mailbox every 15s (`EMAIL_POLL_INTERVAL`) and replies over SMTP. Image attachments (jpg, png, gif, webp) are passed to the agent.
  - Required: `EMAIL_ADDRESS`, `EMAIL_PASSWORD` (for Gmail, an app password), `EMAIL_SMTP_HOST`.
  - Optional: `EMAIL_IMAP_HOST`, `EMAIL_SMTP_PORT`.
  - `EMAIL_ALLOWED_USERS`: the sender allowlist, comma-separated.
  - `EMAIL_AUTHSERV_ID`: e.g. `mx.google.com` for Gmail. Makes Hermes check the mail server's verdict that the sender is genuine, so a forged From address isn't let in. Leave `EMAIL_TRUST_FROM_HEADER` off.
  - It ignores no-reply, bulk and auto-reply mail by itself.
  - Set up with `docker exec -it hermes hermes gateway setup`, or put the settings in `~/.hermes/.env`.
- Hermes' model is configured in `~/.hermes/config.yaml`. Use `http://ollama:11434/v1` when both containers are in the same compose file.
- **Working** (2026-12-16) with a dedicated Gmail account for Hermes, using 2-step verification and an app password.
  - The app password can be pasted with or without its spaces.
  - After changing `EMAIL_PASSWORD`, `docker restart hermes`. An `AUTHENTICATIONFAILED` in the logs usually means Hermes still has the old password.
- Hermes adds its `mobile_device` tools to every platform, even one with an allowlist. Turned off with `agent: disabled_toolsets: [mobile_device]` in config.yaml.
- **Profiles from the subject:** "Emma, Jack" as the subject puts the events under those profiles (names are matched to profiles; unknown names are reported back in the reply). See the MCP README.
- **Inbox cleanup:** Hermes only marks mail as read and never deletes it. Optional tidy-up in the Hermes Gmail account: script.google.com → new project, paste the code below, then Triggers → add a daily time-driven trigger for `cleanInbox`.
  ```js
  function cleanInbox() {
    // Read mail older than 30 days goes to the trash (Gmail empties the trash after 30 more days).
    GmailApp.search('in:inbox is:read older_than:30d', 0, 100).forEach(t => t.moveToTrash());
  }
  ```
  - 🧙 Wizard: offer this as an optional step.

## 6. Settings inside the app (🧙 all wizard candidates)

Settings → General:
- Calendar name: shown in the header and the companion app.
- Time zone (blank = the device's), time format (12/24h), theme.
- Weather: on/off, city, units.
- Countdown cycling; the time the "today is the day" pop-up starts.
- Completed tasks behavior; "Up for grabs" and "Honey do" list names.
- Reward emails: who is emailed when a reward is redeemed (comma-separated, blank = nobody), with a "Send a test email" button. Needs the `SMTP_*` settings in `.env` (section 1); without them the setting says so. A failed reward email shows in the notification center.

Settings → Profiles: the people in the household (name, color, icon), which calendars are theirs, and family/multi-person profiles.

Settings → Calendars: connect accounts (existing wizard), pick calendars, pull-only or two-way sync, auto-sync on/off.

## 7. Phone (companion app)

- Open the app's address on the phone (the Pi, e.g. `http://highlight:5000` or `http://192.168.1.144:5000`). Phone-sized screens open the companion app automatically.
- ❓ Later: "Add to Home Screen" (a web app manifest and icon) so it opens like an app.

---

## First-run wizard: ideas

**What it can and can't do.** The wizard runs inside the app, so everything in sections 1–3 has to be done before it can appear. It can cover section 6, connect calendars, and test the optional AI connection.

**How to tell it's the first run.** Store a `setup_complete` setting in `app_settings`, set when the wizard finishes or is skipped. Don't guess from "no profiles yet", because someone could delete them all.

**A possible order:**
1. Welcome, and name your calendar.
2. Time zone (suggest the device's), time format, theme.
3. Add the people (profiles).
4. Connect calendars: reuse `connect-calendar-wizard`, or skip.
5. Assign calendars to people.
6. Weather: city and units, or skip.
7. Optional AI: Ollama address with a "Test connection" button, or skip.
8. Done: show the phone address and a QR code for the companion app.

**Build notes**
- The `Wizard` / `WizardStep` components in `complex/wizards/` already exist.
- Every step needs Skip, and the wizard needs to be re-runnable from Settings.
- On the Pi it runs on the wall display (touch, no keyboard?). ❓ Check text entry on the Pi screen; it may be easier to do setup from a phone.

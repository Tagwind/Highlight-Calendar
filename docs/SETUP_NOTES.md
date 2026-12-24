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
| Hermes Agent (AI assistant) | Same PC, in Docker | Optional, for email-to-event and for sending reward emails |
| Photo share | A NAS or PC sharing a folder of photos | Optional, for the Sleep slideshow |
| Phone | Any phone on the home network | Optional, opens the companion app |

---

## Quick start: a Raspberry Pi as the wall display

Needs a Raspberry Pi with **Raspberry Pi OS with desktop** (Bookworm or newer, 64-bit), its screen attached, and the home network. The same Pi runs the app and shows it.

1. On the Pi, in a terminal:
   ```
   git clone <this repository> ~/highlight-calendar
   cd ~/highlight-calendar
   ./install.sh
   ```
   Run it as your normal user, not with `sudo`: it asks for the password itself when it needs it. It installs the Python packages (a few minutes the first time), makes `.env` with new keys, and asks two questions (Enter means yes):
   - **Start the calendar by itself whenever this computer starts?** Adds the `highlight` systemd service (`/etc/systemd/system/highlight.service`), runs it, and restarts it if it stops.
   - **Show the calendar full-screen on this computer's screen when it starts?** Adds `kiosk.sh` to the desktop's autostart (labwc on current Raspberry Pi OS; Wayfire and X11 also work), turns screen blanking off, and turns on the on-screen keyboard for a touchscreen. Installs Chromium if it's missing, and the emoji font (`fonts-noto-color-emoji`: Raspberry Pi OS trixie has none, so emoji icons show as boxes). An update can't install the font when `sudo` asks for a password; it says so in update.log, and `sudo apt install fonts-noto-color-emoji` then a restart does it.
   - **Not asked:** with the service, it adds a polkit rule (`/etc/polkit-1/rules.d/50-highlight-calendar.rules`) that lets your user restart the Pi without a password, so the app's updater can when an update needs it (section 12). It uses the same `sudo` as the service, so no extra password prompt. `--no-auto-restart` leaves it out. Few updates need it: a new `kiosk.sh` is started without restarting.
   - **Not asked either:** it keeps the system log on the SD card (`/etc/systemd/journald.conf.d/60-highlight-calendar.conf`: `Storage=persistent`, at most 200 MB). Raspberry Pi OS keeps it in memory only, so after a freeze and a power reset nothing said what the Pi was doing; now `journalctl -b -1` shows the boot before. It needs `sudo`, so an in-app update can't add it: run `./install.sh` in a terminal once on a Pi installed before this. `--no-keep-logs` leaves it out.
2. The installer then shows the calendar on the screen itself (`system_setup.finish_on_screen`). When something applies only from the next boot (on a new Pi, always the touchscreen setting), it counts down 15 seconds and restarts the Pi (`systemctl reboot`, allowed by the polkit rule; Ctrl+C stops it, then `sudo reboot` later). Otherwise it starts the kiosk straight away. Updates from the app don't do this: they restart things themselves (section 12).
3. A new calendar opens on a **welcome screen with a QR code**. Scan it with a phone on the same Wi-Fi: the setup wizard opens on the phone, where typing is easier. When it's finished there, the wall display moves on to Home by itself. "Set up on this screen" runs the wizard on the Pi instead (with the on-screen keyboard), and "Skip setup" starts with an empty calendar.
4. Copy `~/highlight-calendar/VanillaJs/.env` somewhere safe (section 1).

**Updating:** from the app. It checks GitHub twice a day and offers the update in its notifications and Settings → System → Updates (section 12). By hand: `cd ~/highlight-calendar && git pull && ./install.sh`. It installs new packages and restarts the service, asking nothing it has asked before.

**Getting to the desktop** (the kiosk reopens Chromium if it closes): from another computer, `ssh` in and run `pkill -f kiosk.sh; pkill chromium`. It comes back at the next restart. To turn it off for good: `./install.sh --remove-kiosk`.

**Touch scrolling:** dragging scrolls lists and Settings. Raspberry Pi OS's screen settings can tell labwc to hand a touchscreen to apps as a mouse (`mouseEmulation="yes"` on the `<touch>` line in `~/.config/labwc/rc.xml`); a drag then selects text instead of scrolling. `install.py` (and so every update) sets it to `"no"` when the kiosk is set up, keeping a copy as `rc.xml.bak`; it applies from the next restart. `kiosk.sh` also runs Chromium on Wayland itself (`--ozone-platform=wayland`) with touch events on. If changing the display settings turns it back on, the next update turns it off again, or run `python3 install.py`.

**On-screen keyboard:** tapping a text box opens squeekboard (Raspberry Pi OS's on-screen keyboard), and the page shrinks to fit above it. labwc draws a full-screen window over the keyboard, so on labwc `kiosk.sh` doesn't use Chromium's `--kiosk`. It opens the calendar as an app window (`--app`), and a window rule that `install.py` puts in `~/.config/labwc/rc.xml` (between `Highlight Calendar kiosk` comments) makes that window fill the screen with no title bar. The rule matches only the calendar's window (`chrome-localhost_*`). `kiosk.sh` also closes the taskbar, which would otherwise show over the calendar; it's back at the next restart without the kiosk. `--remove-kiosk` takes the rule out. If no keyboard opens: `pgrep squeekboard` should show it running (it starts only when a touchscreen is plugged in at login), and `sudo raspi-config nonint do_squeekboard S2` turns it on.

**Screen size:** a small screen at the same resolution as a big one (a 15.6" 1080p screen and a 24" one both show 1920×1080) shows everything smaller. **Settings → General → Wall screen size** makes it bigger: each time `kiosk.sh` opens Chromium it asks the app for the size (`GET /api/settings/display`) and starts it at that scale, as a computer's display scaling does. Changing it closes Chromium, which `kiosk.sh` opens again a few seconds later. Phones and other computers aren't affected. If the app doesn't answer, Chromium opens at normal size.

**Updates and power cuts:** after an update the app saves the new files to the SD card at once (`os.sync`). Before 2026-12-21 a power cut within a minute or so of an update could leave updated files empty (0 bytes); an empty `kiosk.sh` means the calendar doesn't open at boot. To check: `git status` in the app folder lists them as changed; `git checkout -- <file>` brings them back.

**Options:** `./install.sh --service --kiosk` answers yes without asking, `--no-service` / `--no-kiosk` no. `--no-auto-restart` leaves out the restart permission. `--no-keep-logs` leaves out keeping the system log. Without a terminal (as `deploy.sh` runs it) nothing new is set up, but an existing service is restarted so an update runs.

**Already have a calendar on this Pi?** The service runs the app from the folder `install.sh` is in, with its own `.env` and `calendar.db`. To keep the old data, stop the old app and copy its `calendar.db` and `.env` into `VanillaJs/` before the first `./install.sh` (it then keeps the keys and doesn't show the setup wizard). A hand-made `highlight.service` is replaced only after asking.

---

## 1. Backend (Flask)

Python app in `VanillaJs/`. Needs Python 3.10 or newer.

1. **Run `python install.py`** in `VanillaJs/` (on the Pi `./install.sh` in the top folder runs it; see the quick start). It makes the virtual environment (`venv/`) and installs `requirements.txt`, then makes `.env` with a new `FLASK_SECRET_KEY` and `TOKEN_ENCRYPTION_KEY`, with the optional settings listed and commented out. On Linux it then offers the service and the kiosk (`system_setup.py`). Run it again after every update: it installs new packages, restarts the service, and never changes a key that's already set. `deploy.sh` runs it on the Pi by itself.
   - It refuses to make a new `TOKEN_ENCRYPTION_KEY` when the database already holds sign-ins encrypted with the old one: restore `.env` from the backup instead.
   - On Debian or Ubuntu without `python3-venv` it offers to install it. Raspberry Pi OS already has it.
   - Without it, the app stops at startup with a message saying what's missing (`startup_check.py`), not a traceback.
2. `VanillaJs/.env` (never commit it; **back it up**). Settings it reads:

| Setting | Required | What it is |
|---|---|---|
| `FLASK_SECRET_KEY` | Yes | Any long random string. Signs the session cookie used during Google sign-in. |
| `TOKEN_ENCRYPTION_KEY` | Yes | Encrypts Google tokens in the database. Generate once: `python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"`. **Back it up**: losing it means reconnecting every calendar account. |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | For Google sync | From the Google Cloud OAuth client (section 3). |
| `OAUTH_REDIRECT_BASE` | For Google sync | The address the app is opened at, for Google's redirect. Default `http://localhost:5000` (follows `PORT`). |
| `ALLOWED_ORIGINS` | Sometimes | Extra origins allowed to send changes, comma-separated, e.g. `http://localhost:4200` for the Angular dev server. |
| `CALENDAR_DB_PATH` | No | Where the database lives. Default: `calendar.db` next to `app.py`. |
| `PORT` | No | The port Flask listens on. Default `5000`. `80` drops the `:5000` from the address but needs extra setup (see "Opening the app by name"). |
| `MDNS_NAME` | No | The name the app announces on the home network: `highlight-calendar` (the default) makes it `http://highlight-calendar.local:5000`. Empty turns announcing off. See "Opening the app by name" below. |
| `FLASK_DEBUG` | No | `1` turns on the debugger. **Development only, never on the Pi**: it runs any code it's sent. |
| `RECIPE_FETCH_ALLOW_PRIVATE` | No | `1` lets "Recipe from link" read pages on the home network too (e.g. a recipe server of your own). Off by default: only public web pages are fetched. |
| `OLLAMA_URL`, `OLLAMA_VISION_MODEL`, `HERMES_WEBHOOK_URL`, `HERMES_WEBHOOK_SECRET`, `HERMES_MEAL_PLAN_URL`, `HERMES_MEAL_PLAN_SECRET` | No | The old way to set where Ollama and Hermes are. **Use Settings → AI & email instead** (sections 4 and 5): it can test the connection and needs no restart. These are still read for anything Settings leaves empty, so an older `.env` keeps working. |

The database itself is backed up every night (section 11). `.env` isn't: copy it somewhere safe once, after `install.py` makes it. Without its `TOKEN_ENCRYPTION_KEY`, a restored database can't use its calendar sign-ins or the Hermes secrets.

3. Run it:
   - Development: `python app.py` (port 5000, or `PORT`).
   - Pi: `gunicorn -c gunicorn.conf.py app:app`, as the `highlight` systemd service that `install.py` adds, so it starts on boot. One worker on purpose (see `gunicorn.conf.py`). Its log: `journalctl -u highlight -f`.

**Opening the app by name**

The app announces itself on the home network (mDNS, `mdns.py`), so people open **`http://highlight-calendar.local:5000`** instead of an IP address. The process that runs the background jobs does the announcing, and the log says `mDNS: the app is at ...` when it's up.

- **Windows PC:** Windows may ask to let Python use the network the first time: allow it on **Private** networks, or other devices won't hear the name (mDNS uses UDP 5353).
- **Optional, dropping the `:5000`:** set `PORT=80` for `http://highlight-calendar.local`. It costs a few one-time changes, which is why it isn't the default:
  - Pi: Linux keeps ports below 1024 for root. Add `AmbientCapabilities=CAP_NET_BIND_SERVICE` under `[Service]` in `highlight.service`, then `sudo systemctl daemon-reload && sudo systemctl restart highlight`.
  - Windows: allow it through the firewall (admin PowerShell): `New-NetFirewallRule -DisplayName "Highlight Calendar" -Direction Inbound -Protocol TCP -LocalPort 80 -Action Allow`. It fails if IIS or another web server already uses 80.
  - Google sign-in: add `http://localhost/auth/google/callback` to the OAuth client's redirect URIs (section 3).
  - Hermes: drop `:5000` from `HIGHLIGHT_URL` (`integrations/hermes-mcp/README.md`).
  - `ng serve`: change the port in `proxy.conf.json`.
- **Give the machine a fixed IP** (a DHCP reservation in the router). The announced address is read at startup, so if it changes the name points at the old one until the app restarts.
- **Which devices understand `.local`:** iPhone, iPad, Mac, Windows 10/11 and most newer Android phones. Some older Android phones don't; use the IP address on those (it's in the `mDNS:` log line). For a name that works on every device, add a local DNS entry in the router or Pi-hole instead.
- Two installs on one network need different names: set `MDNS_NAME` on one of them.
- 🧙 A wizard step could show the address to open (and a QR code of it) for phones.

**Live updates**

A change made on one screen shows on the others within a second: a task ticked off on a phone, a recipe saved, events from the Google sync, Hermes' meal suggestions. Each open screen keeps one connection to `/api/changes/stream` (Server-Sent Events, `changes.py`), and the server announces every change made through the API, named after the part of the app that made it (`tasks`, `events`, ...). The screen reloads what depends on it (`services/live-updates.service.ts`). Screens still reload by themselves every 5 minutes, for anything a dropped connection missed, and reload everything once they reconnect.
- Nothing to set up. Each open screen holds one of gunicorn's 32 threads, and at most 24 screens are connected at once (the rest fall back to the 5-minute reload), which is far more than a household has.
- A reverse proxy in front of Flask (nginx, for https) must not buffer `/api/changes/stream`. The app sends `X-Accel-Buffering: no`, which nginx obeys.

**Gotchas**
- The app has no sign-in. Anyone on the home network can use it, so it must never be exposed to the internet.

**Deploying to the Pi: `./deploy.sh`** (from Git Bash in `VanillaJs/`; `--dry-run` lists what would go)
- Sends every file in `VanillaJs/` that git knows about, committed or not, plus new files that aren't ignored, over SSH as one archive. `.env`, the database, `venv/` and backups are never sent: the Pi keeps its own `.env`, since its addresses differ from the PC's (`OAUTH_REDIRECT_BASE`, and the PC's address for Ollama and Hermes).
- On the Pi: replaces `frontend/` whole, so old bundles don't pile up; runs `python3 install.py`, which restarts the `highlight` service (`sudo -n`, so it says so instead of hanging if sudo wants a password).
- A **first deploy to a new Pi** works the same way: `install.py` makes `venv/` and a `.env` with new keys there. Run `python3 install.py` once on the Pi in a terminal afterwards to add the service and the kiosk (deploy.sh's run can't ask). Cloning the repository on the Pi (the quick start) is the simpler way for a new Pi; `deploy.sh` is for sending changes from the PC that aren't committed yet.
- Where it goes: `DEPLOY_HOST` (default `highlight`), `DEPLOY_USER` (`pi`), `DEPLOY_PATH` (`/home/pi/highlight`), set in `VanillaJs/deploy.conf` (not in git) or the environment. For a Pi set up from a clone, `DEPLOY_PATH` is its `VanillaJs/` folder, e.g. `/home/pi/highlight-calendar/VanillaJs`.
- It warns when the Angular code changed after the last build. Build first with `npm run deploy` (section 2).
- It replaces the old `build.sh`, which wasn't in git, copied the PC's `.env` over the Pi's, and didn't send `frontend/`.

## 2. Frontend (Angular)

App in `Angular/highlight-calendar/`.

- Development: `npx ng serve` (port 4200). It forwards `/api` and `/auth` to Flask on 5000 (`proxy.conf.json`; change it there if you set `PORT`).
- To test on a phone: `npx ng serve --host 0.0.0.0`, then open `http://<PC's IP>:4200`. Windows Firewall may ask to allow it.
- Production: `npm run deploy` builds the app and copies `dist/highlight-calendar/browser` into `VanillaJs/frontend/` (clearing the old files first), which Flask serves. `VanillaJs/deploy.sh` then takes it to the Pi (section 1). The built app is committed to git, so the Pi never needs Node.

## 3. Google Calendar (optional)

**From the app (the way to do it):** Settings → Calendars → **Set up Google Calendar** (also on the setup wizard's Calendars step). Google requires every app to have its own OAuth client made in Google Cloud, and offers no way for an app to make one for someone, so the wizard (`complex/wizards/google-setup-wizard`) walks through it screen by screen, opening each Google Cloud page in a new tab:
1. Make a project (`console.cloud.google.com/projectcreate`).
2. Turn on the **Google Calendar API**.
3. Set up the sign-in screen (Google Auth Platform → Get started: app name, support email, Audience **External**, contact email). Then **Branding**: Application home page `https://github.com/Tagwind/Highlight-Calendar`, privacy policy `https://github.com/Tagwind/Highlight-Calendar/blob/main/PRIVACY.md`, authorized domain `github.com`; no logo (a logo makes Google want to review it). Since late 2026 Google keeps **Publish app** greyed out ("complete your configuration on the Branding page") until those are filled in. Then **Publish app** under Audience so it says **In production**.
4. Make the OAuth client: **Web application**, with the two redirect URIs the wizard shows (with Copy buttons): this calendar's own, e.g. `http://localhost:5000/auth/google/callback`, and the forwarding page, `https://tagwind.github.io/Highlight-Calendar/connect/`, for connecting from phones and computers (below). Download its JSON file: Google shows the secret only then.
5. Give the file to the wizard, or type in the client ID and secret.

The server checks the client with Google before saving it (`blueprints/google_setup.py`): it sends a made-up sign-in code, and Google answers `invalid_client` for a wrong ID or secret but `invalid_grant` for a right one. That answer doesn't look at the redirect URI, so whether the client lists one is asked of Google's sign-in page instead (`redirect_registered` in `calendar_providers/google_calendar.py`, with only the client ID): it sends a listed address on to signing in, and any other to `/signin/oauth/error`. A file whose redirect URIs don't include this calendar's, or a Desktop-type client, is explained instead of saved. It's saved in `app_settings` (`google_client_id`, and `google_client_secret` encrypted with `TOKEN_ENCRYPTION_KEY`) and works at once: no `.env` edit, no restart. The secret never goes back to the browser. "Set it up again" in Settings → Calendars replaces it. The Google Cloud part is easiest on a computer, at `http://highlight-calendar.local:5000`, and the wizard says so on the wall display. Accounts can then be connected from any device (below).

**By hand instead:** `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env`, then a restart. They're used only when nothing is saved in Settings. The port is part of the redirect URI: changing `PORT` means registering the new one too.

**Gotchas**
- **Connecting from another device.** Google allows plain `http` only for `localhost`, and a phone's `localhost` isn't the Pi. On the wall display itself nothing changes: the same tab goes to Google and back to `localhost`, whether the browser is at `http://localhost:5000` or `http://highlight-calendar.local:5000` (the sign-in's details travel in Google's signed `state`, not a cookie). From a phone or a computer (`blueprints/calendar_accounts.py`, "Signing in from another device"), Google's sign-in opens in a **new tab** and the wizard waits in its own (`POST /api/calendar-accounts/oauth/start`, then `GET /api/calendar-accounts/oauth/<sign_in>` every 2 seconds). It comes back one of two ways:
  - **Forwarding page** (`connect_via: forward`), when the client lists `https://tagwind.github.io/Highlight-Calendar/connect/`: Google returns there (https, so Google accepts it). That page (`docs/connect/index.html`, a static page on GitHub Pages, nothing stored) reads the calendar's own address from the start of `state` (base64, before a `~`; the rest is the signed state), checks it's on a home network (a `.local` or single-word name, or a private IP address), and sends the browser on to `/auth/google/callback` there. The callback finishes the sign-in, says "Connected" in that tab, and the waiting wizard moves on to picking calendars. The device has to reach the calendar at the address it opened it at, which is why Android phones (no `.local` names) should open it by IP address.
  - **Pasting** (`connect_via: paste`), when the client doesn't list the forwarding page (made before it existed): Google returns to `localhost`, which doesn't load on that device. The wizard says so, and the person copies that page's address into it (`POST /api/calendar-accounts/oauth/finish`). The forwarding page offers the same copy-and-paste when the calendar can't be reached from it.

  Each sign-in works once and for 15 minutes, whichever way it comes back. Whether the client lists the forwarding page is asked of Google (as above), remembered for an hour, or a minute when it doesn't yet. `OAUTH_FORWARD_URI` in `.env` changes the forwarding page (a fork's own GitHub Pages). **Maintainers:** the page is served by GitHub Pages from `docs/` on `main` (repository Settings → Pages → Deploy from a branch → `main`, `/docs`); `docs/.nojekyll` serves it as it is.
- **Publish the OAuth consent screen ("In production")** once it works. While it's in "Testing", Google expires the sign-in after 7 days and the account shows "needs reconnect" every week. An unverified app is fine for a household: Google shows a warning screen to click through when signing in.
- Scopes asked for: read calendars, plus read and write events (for two-way sync).
- 🧙 Connecting accounts already has a wizard: `complex/wizards/connect-calendar-wizard` (Settings → Calendars).

## 4. AI: Ollama for "Scan event" (optional)

> **Setting it up?** Settings → AI & email → **Set up the AI** (a wizard), which has the setup script do the work on the AI computer. [LOCAL_AI.md](LOCAL_AI.md) is the same by hand. Sections 4 and 5 here are the reference behind both.

Lets the companion app read a photo of a flyer or calendar and suggest events.

**Needs:** a computer at home that is on whenever the AI is used, with Docker. Two kinds work:
- **A PC with an NVIDIA GPU** (8GB works), Docker Desktop with WSL2 GPU support: `qwen3.5:9b`, a photo in seconds.
- **A computer with no graphics card** (a second Raspberry Pi 5 with 8GB+, a NAS, a mini PC), Linux with Docker: `qwen3.5:4b` (3.4GB; vision and tools like the 9B) on the CPU. A photo takes minutes; ❓ not measured on a Pi yet. Not the calendar's own Pi, which runs the screen. Both images (`ollama/ollama`, `nousresearch/hermes-agent`) have arm64 builds (checked 2026-12-22).

**The setup script** (`integrations/hermes-setup/setup_hermes.py`, served by the calendar as `GET /api/settings/ai/setup-script` so the AI computer needs no clone; the wizard shows `curl -o setup_ai.py <that URL>` and `python3 setup_ai.py --calendar http://<calendar IP>:5000`):
- Finds an NVIDIA card with `nvidia-smi -L`, and picks the model from it. No card: it says it will be slow and asks first.
- Makes whichever of the `ollama` and `hermes` containers isn't there, from its own compose file in `~/highlight-ai/` (Hermes' data in `hermes/`, the calendar's tools in `calendar-tools/`, fetched from `GET /api/settings/ai/calendar-tools` on every run, so they match the calendar's version). Containers it didn't make (an existing compose file, like the one below) are used as they are. An Ollama running outside Docker (its own app) is used too.
- Hermes reaches Ollama at `host.docker.internal:11434` (`extra_hosts: host-gateway`, so that works on Linux too). On Linux, Hermes' container gets `HERMES_UID`/`HERMES_GID` of the person running the script, so both can write its data folder.
- Downloads the model through Ollama's `/api/pull`, with progress. Sets Hermes' tool timeout to 720s (`mcp_servers.highlight-calendar.timeout`; its default is 300s) for slow computers.
- Sends `ai_speed` (`fast` or `slow`) with the addresses: with `slow`, the calendar waits 10 minutes for a photo instead of 100s, and Plan with AI 60 minutes instead of 15 (`ai_services.py`). gunicorn's threads have no time limit (the gthread worker keeps telling the arbiter it's alive during a long request), so the longer wait works. Settings → AI & email → **No graphics card** is the same setting.
- The firewall: Docker Desktop's own Windows Firewall rule (`com.docker.backend.exe`, made when Windows asks the first time) usually lets the Pi in, even on a network Windows calls Public. Only when the calendar can't connect does the script offer a rule for ports 11434 and 8644, limited to the home network (`-RemoteAddress LocalSubnet`), and check again. Linux: it prints the `ufw` command when ufw is on.
- Run it again after either computer gets a new address, or after a calendar update (new tools). It keeps what's there.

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
4. **Tell the app:** Settings → AI & email → Ollama address, e.g. `http://192.168.1.20:11434` (the PC's address; `http://localhost:11434` is the default, for Flask on the same PC), then **Test Ollama**. It says whether Ollama answers and has the model. Allow port 11434 through the PC's firewall. **Never forward 11434 on the router**: Ollama has no password.

What was measured on an RTX 3070 Ti (8GB) with `qwen3.5:9b`:

| Context | Where it runs | Speed |
|---|---|---|
| 8192 | 100% GPU | ~2s per photo once loaded, ~30s for the first photo after 5 idle minutes |
| 16384 | 85% GPU | slower |
| 65536 | 72% GPU | ~9 tokens/s (Hermes was slow because of this) |

The app asks for 8192 on each request and turns reasoning off, so the large default for Hermes doesn't slow photos down. Switching between Hermes and the app reloads the model, which takes a few seconds.

**Gotchas**
- HEIC photos: an iPhone converts them to JPEG when uploading through the app. An HEIC file picked on Android may fail to open ("couldn't be opened as a picture"); ❓ untested. A script reading files straight from disk needs JPG or PNG.
- **Wizard (built 2026-12-22):** Settings → AI & email → Set up the AI (`complex/wizards/ai-setup-wizard`, also in the first-run setup's AI step). Pick the computer, install Docker, make Hermes' Gmail account, run the script; it notices the settings arriving and checks them. Not checked yet: whether the model is on the GPU (`ollama ps`).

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
- **Questions by email (built 2026-12-21):** the same address answers questions from the allowed senders, using read-only tools: `calendar_events`, `planned_meals`, `find_recipe`, `get_list`, `chores`, `weather_forecast`. "Send me the grocery list" is a question too: Hermes' reply email is the list. Nothing is changed by a question. When the calendar's empty Settings > Time zone means "each screen's own", the tools use the weather location's zone.
  - After a calendar update that changes the tools, `docker restart hermes`: Hermes keeps its copy of the tools server running, so new tools aren't seen until then. (`hermes tools` can't be run through `docker exec` without a terminal; `docker exec hermes hermes chat -Q -t highlight-calendar -q "send me the grocery list"` is a quick check.)
- **Profiles from the subject:** "Emma, Jack" as the subject puts the events under those profiles (names are matched to profiles; unknown names are reported back in the reply). See the MCP README.
- **Inbox cleanup:** Hermes only marks mail as read and never deletes it. Optional tidy-up in the Hermes Gmail account: script.google.com → new project, paste the code below, then Triggers → add a daily time-driven trigger for `cleanInbox`.
  ```js
  function cleanInbox() {
    // Read mail older than 30 days goes to the trash (Gmail empties the trash after 30 more days).
    GmailApp.search('in:inbox is:read older_than:30d', 0, 100).forEach(t => t.moveToTrash());
  }
  ```
  - 🧙 Wizard: offer this as an optional step.

### Sending email through Hermes (reward emails)

Working since 2026-12-17. The app never holds an email password: it hands each message to Hermes, and Hermes sends it from its own Gmail account (the same one it reads flyers from).

**How it works**

```
Reward redeemed in the app
  → Flask (blueprints/rewards.py) writes the message, then mailer.py sends it in the background:
      POST http://<PC>:8644/webhooks/highlight-email   {"to": "<address>", "message": "<text>"}
      signed: X-Webhook-Timestamp + X-Webhook-Signature-V2 = hex HMAC-SHA256(secret, "<timestamp>.<body>")
      one request per address in Settings → Reward emails
  → Hermes' webhook listener checks the signature, fills the route's template ({to}, {message})
  → --deliver-only: no model runs; the message goes straight to Hermes' email platform
  → Hermes logs in to smtp.gmail.com and sends it
```

- **Why it is instant:** the route is `deliver_only`, so Hermes never starts the model (no Ollama, no GPU, no cold load). It is a signature check and one SMTP send, about a second. It works even when the model is unloaded or busy.
- **What stays local:** everything up to the send. Flask and Hermes talk over the home network (or `localhost` on the same PC), and no AI service, local or cloud, sees the message. The email itself has to leave the house: Hermes hands it to Gmail's servers, which deliver it to the recipient, like any email you send. Google sees the message, as it sees all mail from that account.
- **Who it goes to:** whatever is saved in Settings → Tasks & rewards → Reward emails (`app_settings.reward_email`). The route's `{to}` comes from the request, so changing the addresses needs no change in Hermes.
- **What triggers it:** redeeming a reward (`POST /api/rewards/<id>/redeem`), and the Settings test button (`POST /api/settings/rewards/test-email`, which sends right away and shows the error). Any future feature that needs to email can call `mailer.send_email` / `mailer.send_in_background` the same way.
- **When it fails:** redeeming still works (the stars are spent, the celebration shows) and a "Reward email not sent" notification appears in the notification center with the reason. Nothing retries.

**Setup**

These happen outside the app, so they need instructions (or a setup script), not the wizard:

1. **Turn on Hermes' webhook listener.** In `C:\Users\<you>\.hermes\.env` add `WEBHOOK_ENABLED=true` and `WEBHOOK_PORT=8644`, and in `config.yaml` add `platforms: {webhook: {enabled: true, extra: {port: 8644}}}`. The gateway reads either, but `hermes webhook subscribe` only reads `config.yaml` and otherwise refuses with "Webhook platform is not enabled".
2. **Publish the port** in `hermes-stack/docker-compose.yml`, under the `hermes` service: `ports: ["8644:8644"]`. Then `docker compose up -d hermes`. Check: `curl -X POST http://localhost:8644/webhooks/x` answers 404 (the listener is up).
3. **Make the route** (pick a long random secret, e.g. `python -c "import secrets; print(secrets.token_hex(32))"`):
   ```
   docker exec hermes hermes webhook subscribe highlight-email --deliver email --deliver-chat-id "{to}" --deliver-only --prompt "{message}" --secret <SECRET> --description "Highlight Calendar: emails the app sends"
   ```
   It is saved in `.hermes/webhook_subscriptions.json` and the running gateway picks it up within a few seconds, no restart. It should say "Mode: direct delivery (no agent, zero LLM cost)".
4. **Tell the app:** Settings → AI & email → Hermes address, e.g. `http://192.168.1.20:8644` (the PC's address; `http://localhost:8644` when Flask runs on the same PC), then **Test Hermes**. Paste `<SECRET>` into **Email secret** and **Save secret**. No restart. The app adds `/webhooks/highlight-email` itself, so the route must have exactly that name.

These happen in the app (🧙 wizard candidates):

5. **Who gets emails:** Settings → Tasks & rewards → Reward emails. Until step 4 is done, the setting says email isn't set up, with a link to AI & email (`GET /api/settings/rewards` → `email_ready: false`).
6. **Test:** "Send a test email" under the same setting. It should arrive within seconds.

The setup script does steps 1 to 4 (section 4), and the AI wizard's last step sends the test email.

**Troubleshooting**

| What you see | Why |
|---|---|
| Settings says email isn't set up | Hermes' address or the email secret is missing from Settings → AI & email (and from `.env`). |
| "Test Hermes" can't reach it | The Hermes container is down, its port 8644 isn't published, or the PC's firewall blocks it. |
| "Couldn't reach Hermes" | The Hermes container is down, the port isn't published, or the PC is off / at another address. |
| "Hermes refused the request" | Wrong URL or secret. Hermes answers a bad signature with 404, the same as a missing route, so the two look alike. Its log says `Invalid signature for route highlight-email` for a bad secret. |
| "Hermes couldn't send the email" | Gmail refused it (bad address, or Hermes' app password changed). The reason is in `docker logs hermes` (`[Email] Send failed`). |
| Nothing in `docker logs hermes` after a send | Normal: Hermes only logs warnings and errors, so a successful send leaves no line. |

**Gotchas**
- Hermes chooses the subject: "Re: Hermes Agent", or the subject of the last email that address sent Hermes (it lands in that thread). It sends plain text only. The app's message starts with a line saying what it is.
- Anyone with the secret can make Hermes email any address, so keep it only in `VanillaJs/.env` and Hermes' `webhook_subscriptions.json`, and never expose port 8644 to the internet.
- The PC (and Hermes) must be on for emails to go out. Once Flask moves to the Pi, the Pi has to reach the PC on port 8644.
- To change the secret: `hermes webhook rm highlight-email`, make it again (step 3), update `VanillaJs/.env`, and restart Flask.

### Plan with AI (meal suggestions from Hermes)

Added 2026-12-19. The meals screen's + button has "Plan with AI": choose the days, the meals (breakfast, lunch, dinner, snack), recipe box only or new ideas too, whether to avoid repeats, and any notes. Hermes fills the **empty** meals asked for; its picks show on the grid dashed with a ✨ until kept (tap one → Keep, or "Keep all" above the grid) or removed ("Clear").

**How it works**

```
Send to Hermes (meals screen)
  → Flask (blueprints/meal_plans.py) saves the request (meal_plan_requests), then:
      POST http://<PC>:8644/webhooks/highlight-meal-plan   {"plan_id": N}   (signed like the email route)
  → Hermes runs the model with the route's own prompt (not --deliver-only)
  → the model calls the MCP server: get_meal_plan_request(N) → empty meals, rules, recipe box, recent meals
                                     suggest_meals(N, picks)  → POST /api/meal-plans/N/suggestions
                                     (or report_meal_plan_problem(N, why))
  → the meals screen polls GET /api/meal-plans/latest every 5 s and shows the suggestions when it's done
```

- **The prompt lives in the Hermes route**, not in the request: the app only sends a number, so whoever has this route's secret can start a meal plan but can't make Hermes do anything else.
- **Rules are checked by Flask**, not trusted to the model: only empty cells asked for, a real recipe id, only recipe-box recipes when that was chosen, no repeats when that was chosen. Picks that break them are skipped and the reasons go back to the model.
- **Waiting:** a request not answered in 15 minutes counts as failed ("Hermes didn't answer in time"). Sending a new one replaces one still waiting.

**Setup** (needs the webhook listener from "Sending email through Hermes", steps 1–2)

1. **Make the route** (its own secret):
   ```
   docker exec hermes hermes webhook subscribe highlight-meal-plan --deliver log --secret <SECRET> --description "Highlight Calendar: Plan with AI" --prompt "The Highlight calendar app asks you to plan meals: request {plan_id}. Call get_meal_plan_request with plan_id {plan_id}, then call suggest_meals once with plan_id {plan_id} and a pick for every empty meal it lists, following its rules. If none can be planned, call report_meal_plan_problem instead. Nobody reads your reply: keep it to one line."
   ```
   It should *not* say "direct delivery": this route runs the model. `--deliver log` puts the model's reply in Hermes' log only.
2. **Let webhook runs use the calendar tools.** Email is limited with `platform_toolsets: email: [highlight-calendar]` in `config.yaml`; add `webhook: [highlight-calendar]` next to it, so a webhook run has the calendar's tools and nothing else.
3. **Load the new MCP tools:** `docker compose restart hermes` (the MCP server is started by Hermes and only re-read on restart).
4. **Tell the app:** Settings → AI & email → paste `<SECRET>` into **Plan with AI secret** and **Save secret** (Hermes' address is shared with email). The app uses `/webhooks/highlight-meal-plan`, so the route must have exactly that name.
5. **Test:** Meals → + → Plan with AI → Send to Hermes. "Hermes is planning…" shows above the grid; a cold model can take a minute or two.

**Troubleshooting**

| What you see | Why |
|---|---|
| "Plan with AI isn't set up" | Hermes' address or the Plan with AI secret is missing from Settings → AI & email (and from `.env`). |
| "Couldn't reach Hermes" / "Hermes refused the request" | As for email: container down, port not published, or wrong URL/secret (`Invalid signature for route highlight-meal-plan` in its log). |
| "Hermes didn't answer in time" | The model never called `suggest_meals`: see `docker logs hermes` for the run. Often the tools aren't available to webhook runs (step 2) or the MCP server wasn't restarted (step 3). |
| Fewer suggestions than empty meals | Picks that broke a rule were skipped (e.g. not enough recipes to avoid repeats). Flask logs nothing for this; the model is told why. |

## 6. Photos for the Sleep slideshow (optional)

The Sleep button in the sidebar shows a full-screen slideshow (with the time) of every photo in one folder **and all the folders inside it**. The backend reads the photos, not the browser, so the folder has to be one **the machine running Flask** can open.

**A photo share on a NAS or another computer (the usual way):** Settings → Sleep screen → **Connect a photo share** opens a wizard:
1. What you need, and where to find the share's address on a Synology, Windows or a Mac.
2. The share's address (`\\192.168.1.5\photos`, a folder inside it may follow), a username and a password. The calendar signs in right away and says plainly what's wrong (wrong password, no such share, the NAS can't be reached, the account can't open the folder).
3. A folder picker: open the folder with the photos (Up goes back).
4. How many photos it found.

The server reads the share itself over SMB (the `smbprotocol` package, `VanillaJs/photo_share.py`), so there's nothing to mount, no `sudo` and nothing to set up on the Pi, and it works the same on Windows. The setting holds `smb://host/share/folder`; the login is kept in the settings database, the password encrypted with `TOKEN_ENCRYPTION_KEY` (`photo_share_host`, `photo_share_user`, `photo_share_password`). Settings then shows the share with **Change** (the wizard again) and **Disconnect** (forgets the login too). API: `GET/PUT/DELETE /api/slideshow/share`, `POST /api/slideshow/share/check`, `GET /api/slideshow/share/folders`. Best: an account on the NAS that can only read that folder. SMB 2 or newer is needed (any NAS or Windows from the last ten years; SMB 1 is off on those anyway).

**A folder the server can open:** type it in the box under the button instead (e.g. `/home/pi/Pictures`). Settings shows how many photos it found, or why it couldn't open the folder. A share mounted by hand works this way too, if you'd rather (on the Pi: `cifs-utils` and an `/etc/fstab` line with `x-systemd.automount`, then give the mount point). On a Windows PC running Flask, a mapped drive (`Z:\Photos`) works when Flask runs as the user who mapped it; a network path (`\\nas\photos`) works too.

**What it shows**
- Images browsers can display: jpg, png, gif, webp, bmp, avif. Not HEIC (iPhone's default; set the iPhone to "Most Compatible" or export as JPEG) and not videos.
- Thumbnail, hidden and recycle-bin folders are skipped (`@eaDir` on Synology, `#recycle`, `$RECYCLE.BIN`, folders starting with `.`).
- Photos are shuffled. With "No repeats" on (the default), every photo is shown once before any comes around again; new photos join the ones still to come. Where it is in the round is kept in memory, so restarting the server starts a new round. Speed is set in Settings ("Time per photo").
- The server remembers what it found for 15 minutes, because walking a big share is slow. "Look for new photos" in Settings looks again right away.
- If the share goes away, the screen says so and tries again every minute.

**Gotchas**
- Photos are sent at full size. Big camera files over Wi-Fi can take a moment each, but the next photo is loaded before it's shown, so the screen never goes blank.
- Anyone on the home network can view the photos in that folder through the app (it has no sign-in, section 1).

## 7. Settings inside the app (🧙 all wizard candidates)

Settings → General:
- Calendar name: shown in the header and the companion app.
- Time zone (blank = the device's), time format (12/24h), theme.
- Wall screen size (100%, 110%, 125% or 150%): makes everything bigger on the wall display only, for a smaller screen. Shown only on a calendar with the kiosk. Kept as `display_scale`; changing it closes Chromium, and `kiosk.sh` opens it again with `--force-device-scale-factor` (section 1).
- Weather: on/off, city, units.

Settings → Tasks & rewards:
- Completed tasks behavior; "Up for grabs" and "Honey do" list names.
- Reward emails: who is emailed when a reward is redeemed (comma-separated, blank = nobody), with a "Send a test email" button. Sent through Hermes (section 5, "Sending email through Hermes"); until that is set up the setting says so. A failed reward email shows in the notification center.

Settings → Meals:
- Recipes: **Keep recipe pictures** (on by default). A recipe's picture is downloaded in the background after it is saved, shrunk to 800 pixels (about 100 KB) and kept in the database, and a recipe read from a photo keeps that photo. Kept pictures are in the backups and stay when a site removes its picture. Switching it on also fetches the pictures of recipes already in the box; the app also catches up 2 minutes after starting and then daily, for pictures that couldn't be fetched before. Switching it off keeps no new ones but deletes none (`recipe_pictures.py`). A photo added in the recipe form is kept whatever this says.

Settings → Sleep screen:
- The photo share or folder (section 6, with a wizard), the time per photo, and Auto sleep (Never, or after 5 minutes up to 4 hours untouched the calendar goes to the sleep screen by itself). Tapping the sleep screen wakes it back to the page it was on. Phones never auto-sleep.

Settings → Major events (beside the list of big days):
- Countdown cycling; the time the "today is the day" pop-up starts.
- Holiday overlays: decorations over Home and the calendar on the wall display around eight holidays, each with its own switch and a Preview (it stops when Settings is left). All on to start with; the main switch turns them all off. They never show on a screen set to reduce motion (`utils/holiday-overlays.ts` for the dates, `/api/settings/overlays`).

Settings → System:
- Updates: the version, what's new, Install update, and whether the Pi restarts by itself after an update that needs it (section 12).
- Backups: the backup folder or network folder, when the last one was made, and "Back up now" (section 11).
- Setup: "Run setup again" opens the first-run setup wizard.

Settings → Profiles: the people in the household (name, color, icon), which calendars are theirs, and family/multi-person profiles.

Settings → Calendars: connect accounts (existing wizard), pick calendars, pull-only or two-way sync, auto-sync on/off.

Settings → Daily Word: the word game, off on a new install (section 9).

Settings → AI & email: **Set up the AI** (the wizard), where Ollama and Hermes are, **No graphics card** (`ai_speed`), Hermes' two route secrets, and a test button for each (sections 4 and 5). An empty box uses `.env` (or the default) and says so. The secrets are stored encrypted with `TOKEN_ENCRYPTION_KEY` and never shown again; **Remove** clears one saved here.

## 8. Phone (companion app)

- Open the app's address on the phone (`http://highlight-calendar.local:5000`, or the Pi's IP, e.g. `http://192.168.1.144:5000`, on phones that don't understand `.local` names). Phone-sized screens open the companion app automatically.
- Recipes: **Scan recipe** reads a photo with Ollama (section 4).
- **Recipe from link** tries these in order:
  1. The recipe data most recipe sites include in the page. This needs no AI.
  2. `recipe-scrapers`, for sites it knows and for older-style recipe data.
  3. Ollama, given the page's main text.
- If a site refuses the app (bot protection) or no recipe is found, the dialog offers **Paste the recipe's text** (copied from the page in the phone's browser, then read by Ollama) or **Scan a screenshot**.
- A recipe read from a link, text or photo goes into **To review** as soon as it's read, then opens in the form. Save adds it to the recipe box; Discard deletes it; closing the form keeps it waiting (with any changes), to finish later on either screen: on the kiosk under Meals → Recipes → To review (a notification says recipes are waiting), and on the phone under the **To review** tile, which lists waiting recipes below waiting events. The lists stay in step: a recipe saved or discarded on one screen leaves the other's list and the notification within a second (live updates, below), and the phone loads its list again whenever the app is reopened. Opening one (from the notification or either list) asks the server first, so one already checked elsewhere says "Already checked on another screen" instead of opening; and if it's checked elsewhere while its form is open, Save or closing the form says the same and closes, adding nothing. The form warns when it may be a recipe you already have (same web page, same or similar name, or same ingredients).
- **Add a photo** in the recipe form (Change photo / Remove photo once it has one) takes a picture or picks one, for a recipe typed in or pasted, or to replace a website's picture. A copied picture can be pasted too: Ctrl+V anywhere in the form, on any address (a picture is only taken from a paste into a box when no text was copied with it), and a **Paste photo** button on https and localhost, where browsers let a button read the clipboard. Phones on the plain http address can't paste a picture: save it to the phone first, then Add a photo. It's on phones and computers, but not on the wall display, which has no camera: the server tells them apart (`wall_display` in `/api/settings/setup`: the browser is on the server's own machine, and the server runs as the installed service, so a PC running the backend for development still gets the button).
- The Paste buttons only appear on https or localhost, because browsers keep the clipboard from plain-http pages. Long-press → Paste in the box works everywhere.
- **Share to the app** (Android, Chrome or Edge): install the app with the browser menu → **Add to Home screen / Install app**. **Highlight Calendar** then appears in the browser's Share menu, and sharing a recipe page opens it in "Recipe from link". Shared text without a link opens in "Paste the recipe".
  - This needs the app opened over **https**. On plain `http://highlight-calendar.local:5000`, Add to Home screen only makes a shortcut, and the app isn't added to the Share menu.
  - iPhones don't support sharing into web apps. Copy the link instead.

## 9. Daily Word (optional)

A word-guessing game: guess the day's word in 6 tries. After each guess the letters are colored: blue = right letter in the right spot, amber = in the word but in another spot, gray = not in the word. It needs nothing outside the app, and works on the wall display and the phone.

**Turning it on** (🧙 wizard candidate). Everything is **off on a new install**, so turn on each part in Settings → Daily Word:
1. **Daily Word** switch: puts "Daily Word" in the side menu. Off removes it from the menu and nobody can play.
2. **Who plays**: turn on **Plays** for each person who should be on the "Who's playing?" screen. Everyone starts off.
3. **Difficulty**, per person:

| Difficulty | Words | Answers to pick from |
|---|---|---|
| Easy | 3 letters (cat, sun, zoo) | 181 |
| Medium | 4 letters (frog, kite, moon) | 370 |
| Hard (default) | 5 letters | 615 |

   A new difficulty starts with that person's next day's word; a game already started keeps its own.
4. **Stars**: for solving it in 3 tries or fewer (default 3), and for solving it in 4–6 tries (default 1). Each can be None to 20. Not solving it earns nothing. A win gets the amounts set at that moment.

**How a day works**
- The game opens on **"Who's playing?"**. The player taps their avatar and plays.
- **Each person gets their own word**, so nobody can give anyone else the answer. Two people never have the same word on the same day, and a person doesn't see a word again until they've had every word on their list (well over a year on Hard).
- **One game per person per day.** A game can be left and picked up again, on any screen (the wall display or a phone), until it is won or lost. After that the person is locked out until tomorrow. Tapping their avatar again shows their stats: the word, pass/fail, tries, stars earned and current streak.
- **Streak**: days won in a row. A loss resets it to 0. A day not played yet doesn't break it; a day skipped does.
- A new day starts at midnight in the calendar's time zone (Settings → General → Time zone).
- A game left alone for 2 minutes goes back to "Who's playing?", so the next person doesn't see it.
- Stars land on the person's reward board like any other stars, and can be spent on rewards.
- Guesses must be real words (from the dictionary). A guess that isn't one, or is too short, shakes and doesn't use up a try.

**Where things live**
- The server runs the game (`VanillaJs/blueprints/word_game.py`): it picks each word, checks every guess and keeps each day's games in the `word_games` table. The word never reaches the screen until the game is over, so it can't be found in the page.
- The word lists are in `VanillaJs/word_lists/`. Its README explains how words are picked and what to check after editing a list (run `tests/test_word_game.py`).
- Settings are saved in the database: the game's switch and the star amounts in `app_settings`, and each person's Plays and Difficulty in `profile_settings`.

**Gotchas**
- Editing a word list changes everyone's words for the days still to come (games already started keep theirs).
- Nothing stops one person from playing as another by tapping their avatar. The game trusts the household, like the rest of the app (no sign-in, section 1).

---

## 10. Smart Home: Home Assistant (optional)

**What it is.** A Smart Home screen for controlling Home Assistant devices (a map of the house is planned). Off until turned on in **Settings › Smart Home**. While it's off, it's hidden from the side menu and `/smarthome` goes to Home.

**Install.** The backend talks to HA's websocket through `websocket-client`, and reads the vacuum's map picture with `pillow`. Both are in `requirements.txt`, so `install.py` installs them.

**Connecting: "Sign in with Home Assistant"**
1. In **Settings › Smart Home**, turn it on, check the address (it suggests `http://homeassistant.local:8123`), and click **Sign in with Home Assistant**.
2. Sign in on HA's own page. It sends you back to Settings showing "Connected to <home name>".
3. Nothing needs setting up in HA first: no app registration, no `cors_allowed_origins`, and no token to copy.

**How it works** (details in `VanillaJs/home_assistant.py`)
- The app's own address is its `client_id`, and the callback (`/auth/home-assistant/callback`) is on the same host, so HA accepts it as is.
- The code from the sign-in is traded for a 30-minute login. The backend uses that to create a long-lived token named **Highlight Calendar** (10 years), then revokes the short login.
- The token is stored encrypted in `app_settings` (`smart_home_token`, through `token_crypto`) and never goes to the browser.
- **Disconnect** deletes the token in HA as well. If HA can't be reached, the app says so and the token is left for deleting by hand under Profile › Security.
- Signing in again replaces the token and deletes the old one in HA.

**Gotchas**
- HA's address must work from **both** the browser you sign in on **and** the backend, because the browser visits HA's sign-in page and the backend makes the calls. A fixed IP (a DHCP reservation in the router) is the safest choice. `.local` names don't resolve everywhere.
- The `client_id` is the address the app was opened at (`http://localhost:4200/` with `ng serve`, `http://highlight-calendar.local:5000/` on the Pi). HA shows it on its sign-in page, and that's expected.
- The token is a full login to your HA user. To give the calendar less reach, sign in as a separate non-admin HA user.

---

## 11. Backups

Every night at 3:00 (the server's time) the app copies its database (everything it keeps, recipe pictures included, section 7) into the backup folder as `calendar-YYYYMMDD-HHMMSS.db` and keeps the newest 14 (`blueprints/backups.py`). The copy is made with SQLite's backup API while the app runs, checked (`PRAGMA quick_check`), and only then given its name, so a half-written copy never looks like a backup. If the Pi was off at 3:00, it backs up 10 minutes after starting once the last backup is more than a day old.

**Where:** Settings → System → Backups. Empty means `backups/` next to the database, on the same SD card. That protects against mistakes, not a dead card, so the setting warns until a folder on another device is chosen.

**A NAS or a shared folder on a computer (the usual way):** Settings → System → Backups → **Connect a network folder** (also in the setup wizard's Backups step). Give the share (`\\192.168.1.5\backups`; a folder inside it can follow), a username and a password on the NAS. The app writes the backups there itself over SMB (`smb_share.py`, the `smbprotocol` package): nothing is mounted, no `sudo`, nothing to set up on the Pi, and it works the same on Windows. Connecting:
1. signs in and writes and deletes a test file, so a wrong login, a wrong share or folder name, an unreachable NAS or an account that may only read is reported right away, and nothing is kept,
2. keeps the login in the settings database (`backup_share_host`, `backup_share_user`, and `backup_share_password` encrypted with `TOKEN_ENCRYPTION_KEY`; it's never sent back to a browser),
3. sets the backup folder to `smb://host/share/folder`, and makes a backup.

Each backup is made beside the database first, sent as `calendar-….db.partial`, and renamed once it's all there; then the oldest beyond 14 are deleted on the share (only the app's own `calendar-*.db` files). When the NAS is off, the backup fails with a notification and Settings says it can't reach it. Best: an account on the NAS just for the calendar that may write only in that folder. **Disconnect** forgets the login, and the backups go back to the default folder; the ones on the NAS stay. The photo share (section 6) has its own login, so a read-only account can be used there.

**A folder the server can open:** type its full path instead (e.g. a USB drive's `/media/pi/USB/backups`). The app never creates a chosen folder: when a drive or a mounted share isn't there, the backup fails instead of filling the SD card. On a Windows PC running Flask a network path (`\\nas\backups`) works too.

Before version 1.0.7, "Connect a network folder" mounted the share through `sudo -n` at `/mnt/highlight-backups`, with a line in `/etc/fstab`. A Pi set up that way keeps backing up there. To move to the new way, connect the network folder again in Settings; the old line can then be taken out of `/etc/fstab` (it's marked with a "Highlight Calendar" comment) and `/etc/highlight-calendar/backup-share.credentials` deleted.

**When it fails:** a "Backup failed" notification stays in the notification center until a backup works, and Settings shows why.

**Restore (in the app):** Settings → System → Backups → **Restore a backup** (also in the setup wizard's Backups step, for a new calendar: connect the network folder with the backups, then pick one). The newest 5 backups are listed (**Show all** for the rest), each with **Restore**; on a phone or computer, **Restore from a file…** takes a backup file copied there (e.g. off the NAS). It asks first, then:
- checks the file: a calendar database, not damaged, and not from a newer version of the app (update first);
- keeps a copy of the calendar as it is now beside it (`calendar.db.before-restore-<time>.bak`, the newest 3);
- copies the backup into the live database (SQLite's backup API, nothing stopped), keeping this machine's backup folder and its login rather than the backup's;
- brings an older backup up to date (the migrations), and restarts the app on the Pi. Every screen reloads.

If the calendar sign-ins in it were made with another `TOKEN_ENCRYPTION_KEY` (a new Pi with a new `.env`), it says so: connect those accounts again in Settings → Calendars. To restore the sign-ins too, put the old `.env`'s key on the new Pi first.

**Restore by hand** (when the app won't start):
1. Stop the app: `sudo systemctl stop highlight`.
2. Keep the current one aside: `mv calendar.db calendar.db.broken`, and delete `calendar.db-wal` and `calendar.db-shm` if they're there.
3. Copy a backup in as `calendar.db`. From a NAS, the easiest way is from a computer: copy the file out of `\\nas\backups`, then `scp calendar-20261220-030000.db pi@highlight-calendar.local:~/highlight-calendar/VanillaJs/calendar.db`. From a local folder: `cp /media/pi/USB/backups/calendar-20261220-030000.db calendar.db`.
4. Start it: `sudo systemctl start highlight`. An older backup is brought up to date by the migrations on start.

It needs the same `.env` (its `TOKEN_ENCRYPTION_KEY`) as when the backup was made; see section 1.

Migrations also copy the database before they change it (`calendar.db.v<N>-<time>.bak` next to it, the newest 5 kept).

---

## 12. Updates and versions

**The version** is `VanillaJs/VERSION` (e.g. `1.0.0`), plus the git commit when the copy was installed with `git clone`. Settings → System → Updates shows both (`GET /api/system/version`).

**Checking** (`blueprints/updates.py`): a clone runs `git fetch` 3 minutes after starting and then every 12 hours, and compares its branch with GitHub's (`HEAD..@{u}`). When GitHub is ahead, an "Update available" notification appears, once per new commit: dismissing it keeps it away until there's a newer one. Settings shows the new version and the newest 15 commit messages. **Check for updates** checks now. A check that can't reach GitHub says so in Settings. A private repository can't be checked without a login, so the repository needs to be public, or the Pi needs its own read access.

**Installing** (the notification, or **Install update**), in the background:
1. `git pull --ff-only`. The built app comes with it, because `VanillaJs/frontend/` is in git.
2. `install.py --no-restart`: new packages, new `.env` keys, the service unit brought up to date. If it fails, the pull is undone (`git reset --keep`), so the version that worked is still the one that runs. A notification says what happened. The full output is in `VanillaJs/update.log`.
3. The server stops itself and systemd starts the new version. The unit has `Restart=always` for this; an older unit (`Restart=on-failure`) is restarted with `sudo -n systemctl restart highlight` instead.
   **The kiosk starts again** when the update brought a new `kiosk.sh` (the desktop runs it once, at login): `install.py` sees a running `kiosk.sh` older than the file, stops it and Chromium, and starts it again in the desktop's session with `systemd-run --user` (the app is the same user, so no root; started from the service, it would stop with the service). A newly installed font closes Chromium, which the kiosk opens again.
   **Or the whole Pi restarts**, when part of the update still applies only from the next boot: labwc's touch setting, or a kiosk that couldn't be started again (no desktop session). `install.py` notes those in `VanillaJs/.restart-needed` with the boot's id (`/proc/sys/kernel/random/boot_id`), so a note from an earlier boot counts as done. The updater runs `systemctl reboot`, which the polkit rule from `install.py` allows (`busctl call org.freedesktop.login1 /org/freedesktop/login1 org.freedesktop.login1.Manager CanReboot` says `"yes"`). Without the rule, it's `"challenge"`: the service restarts as usual, and a "Restart the Pi to finish the update" notification stays until the Pi has restarted. Settings → System → Updates shows which (`auto_restart` in `GET /api/system/update`), and when it's missing shows the command to add it (`./install.sh` in the app's folder, in a terminal, with the `ssh` login to reach the Pi). The rule can't be added from the app: it needs the Pi's password, and the app never asks for or stores it, because the app has no sign-in and that password would make anyone on the Wi-Fi root. To take it away: `sudo rm /etc/polkit-1/rules.d/50-highlight-calendar.rules`. **To keep the Pi from restarting by itself** without taking the rule away, switch off "Restarting after an update" in Settings → System → Updates (`PUT /api/system/update/auto-restart` with `{"on": false}`, the `update_auto_restart` setting): the update then leaves the "Restart the Pi to finish the update" notification instead.
4. Every open screen notices the new build when it reconnects (`build` in `/api/system/version`, a hash of `frontend/index.html`) and reloads itself (`services/update.service.ts`). This also happens after a `deploy.sh` or a manual update.

**When it can't install from the app** (Settings says why and shows the commands to run by hand):
- The copy wasn't made with `git clone`. Copies sent by `deploy.sh` aren't git checkouts, so they don't check at all; `deploy.sh` updates them.
- The app isn't running as the `highlight` service, so nothing would start it again. This includes `gunicorn` or `python app.py` started by hand.
- A tracked file was changed on the Pi. New untracked files don't matter.
- The Pi's copy has commits of its own.

**Making a release** (on the PC):
1. Raise `VanillaJs/VERSION`.
2. `npm run deploy` in `Angular/highlight-calendar`, so `VanillaJs/frontend/` has the new build. The Pi doesn't build the app: what's committed there is what it runs.
3. Commit and push to `main`.

The Pis see it at their next check, or straight away with **Check for updates**. Commits pushed without a new `VERSION` are still offered, as "An update is available".

---

## First-run setup wizard

**How it appears.** Until setup is finished or skipped, the app's start page is the wizard instead of Home (`SetupService`, `app.routes.ts`):
- On the wall display (a browser on the calendar's own machine, `on_server`): the welcome screen (`/welcome`) with a QR code of `http://<IP>:5000/setup`. The IP, not the `.local` name, because some phones don't understand `.local`. It waits, and goes to Home when setup is finished on the phone (live updates announce the `settings` change). "Set up on this screen" opens the wizard there.
- Anywhere else (a phone, a laptop): the wizard (`/setup`).
- Settings → System → Setup → "Run setup again" opens it any time.

**The steps** (`views/setup/`), each one a Settings panel, so a change is saved at once and Next doubles as Skip: the calendar's name, theme, time zone and time format → people (profiles) → connect calendars → weather → AI and email → backups → done (a QR code of the `.local` address for the phones' companion app, and what else is in Settings). "Skip setup" (after asking) and the last step both save `setup_complete`.

**Google from a phone.** Google only allows signing in through `http://localhost` (section 3), so Google is connected on the wall display. On a phone the Calendars panel (in the wizard and in Settings) says so instead of offering a Connect button, from `connects_here` in `GET /api/calendar-accounts/providers`. Before Google has its key, the panel offers **Set up Google Calendar** instead (section 3), which works from a phone or computer too. On the wall display it works inside the wizard: the sign-in comes back to `/#connect-wizard=...`, and while the wizard is open (`hl-setup-open` in sessionStorage) that leads back to its Calendars step instead of Settings.

**Not in the wizard:** everything before the app runs (sections 1–2, the quick start). The Google Cloud client is set up from the Calendars step (section 3). Reward emails, the Daily Word, Smart Home and the slideshow folder are left to Settings; the last step lists them.

**How to tell it's the first run.** The `setup_complete` setting: `GET /api/settings/setup` → `{"complete": false}` on a new install; the wizard sends `PUT /api/settings/setup` with `{"complete": true}` when it finishes or is skipped. Migration v22 set it for calendars that were already in use (any profiles, events, accounts, tasks or list items), so they don't get the wizard. Don't guess from "no profiles yet", because someone could delete them all.

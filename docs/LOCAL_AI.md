# Local AI for Highlight Calendar

This guide sets up the calendar's optional AI features on a computer in your home. Nothing goes to a cloud AI service. It takes about an hour, most of it waiting for downloads.

> **The easy way: the wizard.** In the calendar, open **Settings → AI & email → Set up the AI**. It asks which computer will run the AI, says how to install Docker on it and make Hermes' Gmail account, and gives you one command to paste on that computer. That command downloads a setup script from the calendar, which does everything below by itself: it makes Ollama and Hermes, downloads the model, sets up Hermes, and fills in the calendar's settings. The wizard then checks it all works. The rest of this guide is the same, by hand.

## What you get

| Feature | What it does | Needs |
|---|---|---|
| **Scan event** | On a phone, take a photo of a flyer or school calendar. The events in it go on the **To review** list. | Ollama |
| **Email a flyer** | Email a photo, or a line like "dinner at Joe's Friday at 7", to the calendar's own email address. The events go on **To review**. | Ollama, Hermes, a Gmail account |
| **Ask by email** | Email a question to the same address: "what's on Saturday?", "what's for dinner?", "send me the grocery list". Hermes answers by email from the calendar, meals, recipes, lists, chores and weather. | Ollama, Hermes, a Gmail account |
| **Reward emails** | When a kid redeems a reward, the grown-ups get an email. | Hermes, a Gmail account |
| **Plan with AI** | On the Meals screen, the AI fills empty meals from your recipe box or new ideas. | Ollama, Hermes |

Nothing the AI finds goes on the calendar until someone taps to add it.

Start with Part 1: Scan event works on its own. Do Part 2 only if you want the email and meal features.

## How the pieces fit

```
  Raspberry Pi (the calendar)                  Your PC (the AI)
  ───────────────────────────                  ─────────────────────────────────────
  Highlight Calendar  ── photos to read ─────▶  Ollama      port 11434   (the AI model)
                      ── emails, meal plans ─▶  Hermes      port 8644    (an AI agent)
                      ◀── events it found ────  Hermes' calendar tools
                                                Hermes  ◀──▶  Gmail (its own account)
```

- The **Pi** is busy running the screen, so the AI runs on another computer, and the two talk over your home network.
- **Ollama** runs the AI model, `qwen3.5:9b` (or `qwen3.5:4b` on a computer with no graphics card). It reads photos and writes text.
- **Hermes** is an AI agent. It checks its own Gmail inbox, sends email, and plans meals. It uses Ollama's model, and adds events through the calendar's own tools.
- The PC has to be **on** for these features. Everything else in the calendar works without it.

## What you need

- A computer that stays on, one of:
  - **A Windows PC with an NVIDIA graphics card with 8 GB or more** (an RTX 3060 or 3070, for example). Fast: a photo takes seconds. This guide is written for it.
  - **A computer with no graphics card**: a second Raspberry Pi 5 with 8 GB or more, a NAS that runs Docker, or a mini PC. It uses little power and is always on, but it's slow: it runs the smaller `qwen3.5:4b`, a photo takes a few minutes, and an emailed question or a meal plan can take 10 minutes or more. Use the wizard for this one: the script sets it up, and tells the calendar to wait longer (Settings → AI & email → **No graphics card**). Not the calendar's own Pi.
- **Docker**. On Windows, **Docker Desktop** ([docker.com](https://www.docker.com/products/docker-desktop/)), with the WSL 2 option, which is the default. On a Pi: `curl -fsSL https://get.docker.com | sh`.
- About **10 GB** of free disk space.
- For Part 2: **a new Gmail account just for the calendar**, not your own. Hermes reads its whole inbox.

---

## Part 1: Ollama (Scan event)

### 1. Start Ollama

Make a folder, for example `C:\Users\<you>\ai-stack`. Put a file called `docker-compose.yml` in it with:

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
      - OLLAMA_CONTEXT_LENGTH=65536   # room for Hermes (Part 2); the calendar asks for less per photo
      - OLLAMA_FLASH_ATTENTION=1
      - OLLAMA_KV_CACHE_TYPE=q8_0
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: all
              capabilities: [gpu]

volumes:
  ollama:
```

Open PowerShell in that folder and run:

```
docker compose up -d
docker exec ollama ollama pull qwen3.5:9b
```

The second command downloads the model, about 6.6 GB.

### 2. Let the Pi reach it

**Find the PC's address.** In PowerShell, run `ipconfig` and look for **IPv4 Address** under your network adapter, for example `192.168.1.50`. Then give the PC a fixed address in your router; routers call this a "DHCP reservation". Otherwise the address can change, and the calendar loses the AI.

**Open the firewall** for your home network only. In PowerShell, run as administrator:

```
New-NetFirewallRule -DisplayName "Highlight Calendar AI" -Direction Inbound -Protocol TCP -LocalPort 11434,8644 -Action Allow -Profile Private
```

(8644 is for Hermes, in Part 2.) Your home network must be set to **Private** in Windows: Settings → Network & internet → your connection → Private network.

**Never forward these ports on your router.** Ollama and Hermes have no passwords, so they must not be reachable from the internet.

### 3. Tell the calendar

In the calendar, open **Settings → AI & email**. It's also a step in the setup wizard.

| Box | What to put | Example |
|---|---|---|
| **Ollama address** | `http://`, then the PC's address from step 2, then `:11434` | `http://192.168.1.50:11434` |
| **Model** | Leave it empty for the default, or type the model you pulled | `qwen3.5:9b` |

Press **Test Ollama**. It should say Ollama answers and has the model.

**Try it:** on a phone, open the calendar's phone app, choose **Scan event**, and take a photo of a flyer. The first photo takes about 30 seconds while the model loads; after that, a few seconds each.

---

## Part 2: Hermes (email a flyer, ask by email, reward emails, Plan with AI)

> **The quick way.** Do step 4 (Hermes' Gmail account and app password). Then run the setup script on the PC, as **Settings → AI & email → Set up the AI** shows (or, from a copy of the calendar's repository: `python integrations/hermes-setup/setup_hermes.py`).
>
> It does steps 5 to 9 for you, asking for the Gmail address, the app password and who may email flyers:
> - It finds the calendar on the network, makes Hermes if it isn't there (with the calendar's tools, taken from the calendar), and sets up Hermes' email, config and both connections with their secrets.
> - It fills in **Settings → AI & email** on the calendar (Ollama's and Hermes' addresses, and both secrets), so there's nothing to copy.
> - It checks from the calendar that both can be reached, offers a firewall rule if not, and sends a test email.
>
> It keeps anything already set up, copies each file before changing it, and can be run again any time, for example after the Pi or the PC gets a new address, or after a calendar update. The steps below are what it does, for doing it by hand.

### 4. Make Hermes its Gmail account

1. Create a new Gmail account, for example `ourfamily.calendar@gmail.com`.
2. Turn on **2-Step Verification**: Google Account → Security.
3. Make an **app password**: Google Account → Security → App passwords. Copy the 16 letters, which go to Hermes in step 6. It's not your normal password, and it only works for email.

### 5. Add Hermes next to Ollama

The calendar's tools for Hermes come with the calendar. Clone it on the PC too, for example to `C:\Users\<you>\Highlight-Calendar`:

```
git clone https://github.com/Tagwind/Highlight-Calendar.git C:\Users\<you>\Highlight-Calendar
```

Add this to `docker-compose.yml`, under `services:` next to `ollama:`:

```yaml
  hermes:
    image: nousresearch/hermes-agent:latest
    container_name: hermes
    restart: unless-stopped
    command: gateway run
    ports:
      - "8644:8644"
    volumes:
      - C:/Users/<you>/.hermes:/opt/data
      - C:/Users/<you>/Highlight-Calendar/integrations/hermes-mcp:/opt/highlight-mcp:ro
```

Then run `docker compose up -d` again.

### 6. Connect Hermes to its Gmail

```
docker exec -it hermes hermes gateway setup
```

Choose **Email**, then enter:
- the Gmail address
- the app password
- `smtp.gmail.com` as the mail server

Then open `C:\Users\<you>\.hermes\.env` and add these lines:

```
EMAIL_ALLOWED_USERS=you@example.com,partner@example.com
EMAIL_AUTHSERV_ID=mx.google.com
WEBHOOK_ENABLED=true
WEBHOOK_PORT=8644
```

- `EMAIL_ALLOWED_USERS`: the people allowed to email flyers. Hermes ignores everyone else.
- `EMAIL_AUTHSERV_ID`: makes Hermes check with Gmail that the sender is genuine, so a faked sender doesn't get through.
- The webhook lines let the calendar talk to Hermes.

### 7. Point Hermes at the model and the calendar

Open `C:\Users\<you>\.hermes\config.yaml`. Set its model to Ollama's, `qwen3.5:9b` at `http://ollama:11434/v1`. Then add these sections. If a section's name is already in the file, add the lines under it instead:

```yaml
mcp_servers:
  highlight-calendar:
    command: /opt/hermes/.venv/bin/python
    args: ["/opt/highlight-mcp/highlight_calendar_mcp.py"]
    env:
      HIGHLIGHT_URL: "http://192.168.1.50:5000"   # the Pi's address (see below)

platform_toolsets:
  email: [highlight-calendar]     # email gets the calendar's tools and nothing else
  webhook: [highlight-calendar]   # so does Plan with AI

agent:
  disabled_toolsets: [mobile_device]

platforms:
  webhook:
    enabled: true
    extra:
      port: 8644
```

- **`HIGHLIGHT_URL`** is how Hermes reaches the calendar. Use the Pi's IP address, which the setup wizard shows under its QR code, with `:5000`. Don't use `highlight-calendar.local`: Docker can't look up `.local` names. Give the Pi a fixed address in the router too.
- The two `platform_toolsets` lines matter for safety. Someone could send a tricky email, and with these lines all Hermes can do is put things on the review list.

Then restart Hermes: `docker restart hermes`.

### 8. Make the two connections the calendar uses

Each connection has its own secret, like a password the calendar and Hermes share. Make two:

```
python -c "import secrets; print(secrets.token_hex(32))"
python -c "import secrets; print(secrets.token_hex(32))"
```

Keep them in a note for a minute: the first is the **email secret**, the second the **Plan with AI secret**.

The email connection: replace `EMAIL-SECRET` with the first one.

```
docker exec hermes hermes webhook subscribe highlight-email --deliver email --deliver-chat-id "{to}" --deliver-only --prompt "{message}" --secret EMAIL-SECRET --description "Highlight Calendar: emails the app sends"
```

The meal-plan connection: replace `PLAN-SECRET` with the second one. It's one long line.

```
docker exec hermes hermes webhook subscribe highlight-meal-plan --deliver log --secret PLAN-SECRET --description "Highlight Calendar: Plan with AI" --prompt "The Highlight calendar app asks you to plan meals: request {plan_id}. Call get_meal_plan_request with plan_id {plan_id}, then call suggest_meals once with plan_id {plan_id} and a pick for every empty meal it lists, following its rules. If none can be planned, call report_meal_plan_problem instead. Nobody reads your reply: keep it to one line."
```

The names `highlight-email` and `highlight-meal-plan` must be exactly these, because the calendar looks for them. Then run `docker restart hermes` again.

### 9. Tell the calendar

Back in **Settings → AI & email**:

| Box | What to put | Example |
|---|---|---|
| **Hermes address** | `http://`, then the PC's address, then `:8644` | `http://192.168.1.50:8644` |
| **Email secret** | The first secret from step 8; press **Save secret** | `3f9c…` (64 letters and numbers) |
| **Plan with AI secret** | The second secret from step 8; press **Save secret** | `a71e…` |

Press **Test Hermes**: it checks the calendar can reach Hermes. Then check the email secret with **Settings → Tasks & rewards → Reward emails → Send a test email**. Sending something is the only check of the email secret, because Hermes doesn't say whether a secret is right otherwise. The email should arrive within a minute.

Then:
- **Settings → Tasks & rewards → Reward emails:** enter who should get reward emails.
- **Email a flyer:** from an allowed address, email a flyer photo to Hermes' Gmail. Within a minute Hermes replies with what it found, and **To review** on the phone counts it. Put names in the subject, like `Emma, Jack`, to say who the events are for.
- **Plan with AI:** Meals → **+** → Plan with AI → Send to Hermes. The first plan can take a minute or two.

---

## When something doesn't work

| What you see | What to check |
|---|---|
| **Test Ollama** can't reach it | Is the PC on, and Docker running (`docker ps` lists `ollama`)? Is the address the PC's current one (`ipconfig`)? Firewall rule from step 2, and Windows set to a **Private** network? |
| Ollama answers but the model is missing | `docker exec ollama ollama pull qwen3.5:9b`, and the same name in **Model**. |
| Photos take minutes every time | The model isn't on the graphics card: run `docker exec ollama ollama ps` right after a photo; it should say `100% GPU`. Update the NVIDIA driver and Docker Desktop. |
| **Test Hermes** can't reach it | `docker ps` lists `hermes`? Port `8644:8644` in the compose file, the webhook lines in step 6 and 7, the firewall rule. |
| "Hermes refused the request" | The secret in Settings doesn't match the one in step 8, or the connection's name isn't exactly `highlight-email` / `highlight-meal-plan`. `docker logs hermes` says `Invalid signature` for a wrong secret. |
| An emailed flyer gets no answer | The sender must be in `EMAIL_ALLOWED_USERS`. `docker logs hermes` shows `AUTHENTICATIONFAILED` when the app password is wrong; fix it in `.hermes/.env`, then `docker restart hermes`. |
| Hermes answers, but "can't reach the Highlight calendar" | `HIGHLIGHT_URL` in step 7 must be the Pi's IP address with `:5000`, and the Pi must be on. |
| Hermes says it can't look something up that the calendar has (the grocery list, the weather) | Hermes still has the old calendar tools: after the calendar is updated, `docker restart hermes` on the PC. |
| Plan with AI says "Hermes didn't answer in time" | The `webhook: [highlight-calendar]` line in step 7 is missing, or Hermes wasn't restarted after adding it. |

More detail, including how each piece works and measured speeds, is in [SETUP_NOTES.md](SETUP_NOTES.md), sections 4 and 5, and in [integrations/hermes-mcp/README.md](../integrations/hermes-mcp/README.md).

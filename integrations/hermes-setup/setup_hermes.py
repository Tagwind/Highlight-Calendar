"""Sets up Hermes (and checks Ollama) on this PC for Highlight Calendar, and fills in the calendar's AI settings.

Run it on the PC that runs Ollama and Hermes in Docker, from the calendar's repository:

    python integrations/hermes-setup/setup_hermes.py

It is safe to run again: what's already set up is kept (an existing Gmail login, webhook route or secret is reused).
What it does, asking first where it matters (docs/LOCAL_AI.md, Part 2, is the same by hand):
  1. checks Docker, the hermes and ollama containers, the ports and the calendar-tools folder they need,
  2. finds the calendar on the network (highlight-calendar.local),
  3. gives Hermes its Gmail login and the senders it accepts (.hermes/.env), and turns its webhooks on,
  4. points Hermes at the calendar's tools (config.yaml, through `hermes config set`, which keeps its comments),
  5. makes the two webhook routes the calendar uses, each with its own secret,
  6. restarts Hermes, and sends Hermes' and Ollama's addresses and both secrets to the calendar's Settings,
  7. checks from the calendar that it reaches both, and sends a test email.

What it can't do: make the Gmail account and its app password (Google wants a person for that), or install Docker.
Every file it changes is copied first, next to it, as <name>.bak-<time>. Standard library only.
"""
import getpass
import json
import os
import re
import secrets
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
MCP_FOLDER = os.path.join(REPO, "integrations", "hermes-mcp")
HERMES, OLLAMA = "hermes", "ollama"
WEBHOOK_PORT, OLLAMA_PORT = 8644, 11434
MODEL = "qwen3.5:9b"
CALENDAR_NAME = "highlight-calendar.local"
CALENDAR_PORT = 5000
TOOLS = "highlight-calendar"
EMAIL_ROUTE, PLAN_ROUTE = "highlight-email", "highlight-meal-plan"
PLAN_PROMPT = (
    "The Highlight calendar app asks you to plan meals: request {plan_id}. Call get_meal_plan_request with plan_id "
    "{plan_id}, then call suggest_meals once with plan_id {plan_id} and a pick for every empty meal it lists, "
    "following its rules. If none can be planned, call report_meal_plan_problem instead. Nobody reads your reply: "
    "keep it to one line."
)
EMAIL = re.compile(r"^[^@\s,;<>\"]+@[^@\s,;<>\"]+\.[^@\s,;<>\"]+$")
STAMP = datetime.now().strftime("%Y%m%d-%H%M%S")


def say(text=""):
    print(text, flush=True)


def fail(text):
    say(f"\n  [!!] {text}\n")
    raise SystemExit(1)


def ask(question, default=True):
    hint = "[Y/n]" if default else "[y/N]"
    try:
        answer = input(f"  [??] {question} {hint} ").strip().lower()
    except EOFError:
        return default
    return default if not answer else answer.startswith("y")


def ask_text(question, default="", check=None):
    while True:
        shown = f" [{default}]" if default else ""
        try:
            answer = input(f"  [??] {question}{shown}: ").strip() or default
        except EOFError:
            answer = default
        problem = check(answer) if check else None
        if not problem:
            return answer
        say(f"       {problem}")


def run(*args, timeout=120, text_in=None):
    """A command's result, never raising: (returncode, output)."""
    try:
        result = subprocess.run(list(args), input=text_in, capture_output=True, text=True, encoding="utf-8",
                                errors="replace", timeout=timeout)
        return result.returncode, (result.stdout + result.stderr).strip()
    except (OSError, subprocess.TimeoutExpired) as exc:
        return 127, str(exc)


def hermes_cli(*args, timeout=120):
    """`hermes ...` inside the running container. Its warnings about the install are left out of the output."""
    code, out = run("docker", "exec", HERMES, "hermes", *args, timeout=timeout)
    lines = [line for line in out.splitlines() if not line.startswith("\u26a0") and "PID 1" not in line]
    return code, "\n".join(lines).strip()


# --- Small pieces, tested in VanillaJs/tests/test_hermes_setup.py ----------------------------------------------------

def host_path(source):
    """A Docker Desktop mount source as a path on this PC: /run/desktop/mnt/host/c/Users/x -> C:/Users/x."""
    match = re.match(r"^/run/desktop/mnt/host/([a-z])(/.*)?$", source)
    if match:
        return f"{match[1].upper()}:{match[2] or '/'}"
    return source


def key_of(line):
    stripped = line.strip()
    if not stripped or stripped.startswith("#") or "=" not in stripped:
        return None
    return stripped.removeprefix("export ").split("=", 1)[0].strip()


def env_value(lines, key):
    for line in reversed(lines):
        if key_of(line) == key:
            return line.split("=", 1)[1].strip().strip("'\"")
    return ""


def set_env(lines, values):
    """The .env lines with these keys set: the last line for a key is replaced, a missing key is added at the end."""
    lines = list(lines)
    for key, value in values.items():
        found = [i for i, line in enumerate(lines) if key_of(line) == key]
        if found:
            lines[found[-1]] = f"{key}={value}"
        else:
            lines.append(f"{key}={value}")
    return lines


def yaml_list(output):
    """`hermes config get` of a list ('  - a\\n  - b', or '[a, b]') as a Python list; [] when it isn't set."""
    text = output.strip()
    if not text or text.lower().startswith("config key not set"):
        return []
    if text.startswith("[") and text.endswith("]"):
        return [item.strip().strip("'\"") for item in text[1:-1].split(",") if item.strip()]
    return [line.strip()[2:].strip().strip("'\"") for line in text.splitlines() if line.strip().startswith("- ")]


def with_item(items, item):
    return items if item in items else [*items, item]


def as_yaml_list(items):
    return "[" + ", ".join(items) + "]"


def local_ip_towards(ip):
    """This PC's address on the network the calendar is on (no packet is sent)."""
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        probe.connect((ip, 9))
        return probe.getsockname()[0]
    finally:
        probe.close()


# --- Talking to the calendar ----------------------------------------------------------------------------------------

def calendar_call(base, method, path, body=None, timeout=20):
    """(status, JSON answer) from the calendar's API; status 0 when it can't be reached."""
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(base + path, data=data, method=method,
                                     headers={"Content-Type": "application/json"} if data else {})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as answer:
            return answer.status, json.loads(answer.read() or b"null")
    except urllib.error.HTTPError as exc:
        try:
            return exc.code, json.loads(exc.read() or b"null")
        except ValueError:
            return exc.code, None
    except (urllib.error.URLError, OSError, ValueError):
        return 0, None


def find_calendar():
    """The calendar's address, by IP: Hermes runs in Docker, which can't look up .local names."""
    guess = ""
    try:
        guess = socket.gethostbyname(CALENDAR_NAME)
    except OSError:
        pass
    while True:
        answer = ask_text("The calendar's address (the Pi's IP; the setup wizard shows it under its QR code)",
                          guess)
        answer = re.sub(r"^https?://", "", answer).rstrip("/")
        host, _, port = answer.partition(":")
        try:
            ip = socket.gethostbyname(host)
        except OSError:
            say(f"       Couldn't find {host} on the network.")
            continue
        base = f"http://{ip}:{port or CALENDAR_PORT}"
        status, info = calendar_call(base, "GET", "/api/system/version", timeout=8)
        if status == 200 and isinstance(info, dict):
            say(f"  [ok] Found the calendar at {base} (version {info.get('version')})")
            return ip, base
        say(f"       Nothing answered at {base}. Is the calendar running there?")


# --- The steps ----------------------------------------------------------------------------------------------------

def inspect(name):
    code, out = run("docker", "inspect", name)
    if code != 0:
        return None
    try:
        return json.loads(out)[0]
    except (ValueError, IndexError):
        return None


def check_docker():
    code, out = run("docker", "version", "--format", "{{.Server.Version}}", timeout=30)
    if code != 0:
        fail("Docker isn't running (or isn't installed). Start Docker Desktop, then run this again.")
    say(f"  [ok] Docker {out.splitlines()[-1] if out else ''}")


def compose_hint(container):
    labels = (container or {}).get("Config", {}).get("Labels") or {}
    return labels.get("com.docker.compose.project.config_files", "your docker-compose.yml")


def check_hermes():
    """Hermes' data folder on this PC. Stops with what to add to the compose file when something is missing."""
    hermes = inspect(HERMES)
    mcp = MCP_FOLDER.replace("\\", "/")
    if not hermes:
        fail("There's no 'hermes' container. Add Hermes to your docker-compose.yml as in docs/LOCAL_AI.md, step 5, "
             f"with this folder for the calendar's tools:\n         - {mcp}:/opt/highlight-mcp:ro\n"
             "       then `docker compose up -d`, and run this again.")
    if not hermes.get("State", {}).get("Running"):
        say("  [..] starting the hermes container")
        run("docker", "start", HERMES)
    mounts = {m.get("Destination"): host_path(m.get("Source", "")) for m in hermes.get("Mounts", [])}
    missing = []
    if "/opt/data" not in mounts:
        missing.append("    volumes:  - C:/Users/<you>/.hermes:/opt/data")
    if "/opt/highlight-mcp" not in mounts:
        missing.append(f"    volumes:  - {mcp}:/opt/highlight-mcp:ro")
    ports = hermes.get("NetworkSettings", {}).get("Ports") or {}
    if not ports.get(f"{WEBHOOK_PORT}/tcp"):
        missing.append(f'    ports:    - "{WEBHOOK_PORT}:{WEBHOOK_PORT}"')
    if missing:
        fail(f"The hermes service in {compose_hint(hermes)} needs:\n" + "\n".join(missing) +
             "\n       Add them, run `docker compose up -d` in that folder, then run this again.")
    say(f"  [ok] Hermes, with its data in {mounts['/opt/data']} and the calendar's tools mounted")
    return mounts["/opt/data"]


def check_ollama():
    """True when Ollama runs with its port published and has the model."""
    ollama = inspect(OLLAMA)
    if not ollama:
        say("  [--] No 'ollama' container: Scan event and Hermes need one (docs/LOCAL_AI.md, Part 1)")
        return False
    ports = ollama.get("NetworkSettings", {}).get("Ports") or {}
    if not ports.get(f"{OLLAMA_PORT}/tcp"):
        say(f'  [!!] Ollama\'s port isn\'t published: add  ports: ["{OLLAMA_PORT}:{OLLAMA_PORT}"]  to its service in '
            f"{compose_hint(ollama)}, then `docker compose up -d`")
        return False
    code, out = run("docker", "exec", OLLAMA, "ollama", "list", timeout=60)
    if MODEL not in out:
        if ask(f"Ollama doesn't have {MODEL} (about 6.6 GB). Download it now?"):
            say("  [..] downloading (a few minutes)")
            code, out = run("docker", "exec", OLLAMA, "ollama", "pull", MODEL, timeout=3600)
            if code != 0:
                say(f"  [!!] The download failed: {out.splitlines()[-1] if out else ''}")
                return False
        else:
            return False
    say(f"  [ok] Ollama, with {MODEL}")
    return True


def backup(path):
    if os.path.isfile(path):
        with open(path, "rb") as src, open(f"{path}.bak-{STAMP}", "wb") as dst:
            dst.write(src.read())


def setup_email(data_dir):
    """Hermes' Gmail login and allowed senders in .hermes/.env, and its webhooks on. Returns the allowed senders."""
    env_path = os.path.join(data_dir, ".env")
    lines = []
    if os.path.isfile(env_path):
        with open(env_path, encoding="utf-8-sig") as f:
            lines = f.read().splitlines()
    values = {"WEBHOOK_ENABLED": "true", "WEBHOOK_PORT": str(WEBHOOK_PORT)}

    address, password = env_value(lines, "EMAIL_ADDRESS"), env_value(lines, "EMAIL_PASSWORD")
    allowed = env_value(lines, "EMAIL_ALLOWED_USERS")
    if address and password and ask(f"Hermes already signs in to Gmail as {address}. Keep that?"):
        say(f"  [ok] Keeping {address}")
    else:
        say("""
       Hermes needs a Gmail account of its own (not yours: it reads the whole inbox).
         1. Make one at accounts.google.com, e.g. ourfamily.calendar@gmail.com.
         2. In that account: Security > 2-Step Verification: turn it on.
         3. Security > App passwords: make one, and copy the 16 letters.
""")
        address = ask_text("Hermes' Gmail address", address,
                           lambda a: None if EMAIL.match(a) else "That isn't an email address.")
        while True:
            password = getpass.getpass("  [??] Its app password (16 letters; not shown as you type): ")
            password = password.replace(" ", "").strip()
            if re.fullmatch(r"[A-Za-z]{16}", password):
                break
            say("       An app password is 16 letters (spaces are fine). Make one under Security > App passwords.")
        values.update({"EMAIL_ADDRESS": address, "EMAIL_PASSWORD": password, "EMAIL_SMTP_HOST": "smtp.gmail.com",
                       "EMAIL_SMTP_PORT": "587", "EMAIL_IMAP_HOST": "imap.gmail.com", "EMAIL_IMAP_PORT": "993",
                       "EMAIL_AUTHSERV_ID": "mx.google.com"})

    def senders_ok(text):
        found = [s.strip() for s in text.split(",") if s.strip()]
        if not found:
            return "Give at least one address: Hermes ignores email from anyone else."
        bad = [s for s in found if not EMAIL.match(s)]
        return f"Not an email address: {', '.join(bad)}" if bad else None

    say("       Who may email Hermes flyers? Mail from anyone else is ignored.")
    allowed = ask_text("Their addresses, separated by commas", allowed, senders_ok)
    values["EMAIL_ALLOWED_USERS"] = ",".join(s.strip() for s in allowed.split(",") if s.strip())
    values.setdefault("EMAIL_AUTHSERV_ID", env_value(lines, "EMAIL_AUTHSERV_ID") or "mx.google.com")

    backup(env_path)
    with open(env_path, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(set_env(lines, values)).rstrip("\n") + "\n")
    say(f"  [ok] Hermes' email and webhook settings are in {env_path}")
    return values["EMAIL_ALLOWED_USERS"].split(",")


def tools_url(calendar_ip, pc_ip):
    """How Hermes, inside Docker, reaches the calendar: by its IP, or host.docker.internal when it runs on this PC."""
    on_this_pc = calendar_ip == pc_ip or calendar_ip.startswith("127.")
    return f"http://{'host.docker.internal' if on_this_pc else calendar_ip}:{CALENDAR_PORT}"


def setup_config(data_dir, calendar_ip, pc_ip):
    """config.yaml: the calendar's tools, email and webhooks limited to them, the webhook listener on."""
    backup(os.path.join(data_dir, "config.yaml"))
    url = tools_url(calendar_ip, pc_ip)
    sets = [
        (f"mcp_servers.{TOOLS}.command", "/opt/hermes/.venv/bin/python"),
        (f"mcp_servers.{TOOLS}.args", '["/opt/highlight-mcp/highlight_calendar_mcp.py"]'),
        (f"mcp_servers.{TOOLS}.env.HIGHLIGHT_URL", url),
        ("platforms.webhook.enabled", "true"),
        ("platforms.webhook.extra.port", str(WEBHOOK_PORT)),
    ]
    for key, item in (("platform_toolsets.email", TOOLS), ("platform_toolsets.webhook", TOOLS),
                      ("agent.disabled_toolsets", "mobile_device")):
        _, current = hermes_cli("config", "get", key)
        sets.append((key, as_yaml_list(with_item(yaml_list(current), item))))
    for key, value in sets:
        code, out = hermes_cli("config", "set", key, value)
        if code != 0:
            fail(f"Couldn't set {key} in Hermes' config.yaml: {out.splitlines()[-1] if out else ''}")
    say(f"  [ok] Hermes' config.yaml: the calendar's tools (at {url}), and email and "
        "webhooks limited to them")
    _, base_url = hermes_cli("config", "get", "model.base_url")
    if "11434" not in base_url:
        say("  [!!] Hermes' model doesn't look like Ollama's. Set it with  docker exec -it hermes hermes model  "
            f"(provider: custom, base URL http://host.docker.internal:{OLLAMA_PORT}/v1, model {MODEL})")


def setup_routes(data_dir):
    """The two webhook routes, with their secrets: (email secret, plan secret). Existing ones are kept."""
    path = os.path.join(data_dir, "webhook_subscriptions.json")
    try:
        with open(path, encoding="utf-8") as f:
            routes = json.load(f)
    except (OSError, ValueError):
        routes = {}
    found = {}
    for name, args in (
        (EMAIL_ROUTE, ["--deliver", "email", "--deliver-chat-id", "{to}", "--deliver-only", "--prompt", "{message}",
                       "--description", "Highlight Calendar: emails the app sends"]),
        (PLAN_ROUTE, ["--deliver", "log", "--description", "Highlight Calendar: Plan with AI",
                      "--prompt", PLAN_PROMPT]),
    ):
        secret = (routes.get(name) or {}).get("secret") if isinstance(routes, dict) else None
        if secret:
            say(f"  [ok] The {name} route is there; its secret is kept")
        else:
            secret = secrets.token_hex(32)
            code, out = hermes_cli("webhook", "subscribe", name, *args, "--secret", secret)
            if code != 0:
                fail(f"Couldn't make the {name} route: {out.splitlines()[-1] if out else ''}")
            say(f"  [ok] Made the {name} route")
        found[name] = secret
    return found[EMAIL_ROUTE], found[PLAN_ROUTE]


def restart_hermes():
    say("  [..] restarting Hermes")
    run("docker", "restart", HERMES, timeout=180)
    for _ in range(60):
        try:
            urllib.request.urlopen(urllib.request.Request(
                f"http://localhost:{WEBHOOK_PORT}/webhooks/highlight-connection-check", data=b"{}", method="POST"),
                timeout=3)
        except urllib.error.HTTPError:
            say("  [ok] Hermes is back, with its webhooks on")  # 404 for an unknown route: the listener is up
            return
        except (urllib.error.URLError, OSError):
            time.sleep(2)
            continue
        return
    say(f"  [!!] Hermes' webhooks didn't come up. See  docker logs {HERMES}")


def firewall_help():
    if os.name != "nt":
        return say(f"       Let the calendar reach this computer on ports {OLLAMA_PORT} and {WEBHOOK_PORT}.")
    rule = (f"New-NetFirewallRule -DisplayName 'Highlight Calendar AI' -Direction Inbound -Protocol TCP "
            f"-LocalPort {OLLAMA_PORT},{WEBHOOK_PORT} -Action Allow -Profile Private")
    if ask("The calendar can't reach this PC: probably Windows Firewall. Add a rule for your home network "
           "(Windows asks to allow it)?"):
        run("powershell", "-NoProfile", "-Command",
            f"Start-Process powershell -Verb RunAs -Wait -ArgumentList '-NoProfile','-Command',\"{rule}\"",
            timeout=300)
        return True
    say(f"       In PowerShell as administrator:  {rule}")
    say("       Your home network must also be set to Private (Settings > Network & internet).")
    return False


def tell_calendar(base, pc_ip, has_ollama, email_secret, plan_secret, allowed):
    changes = {"hermes_url": f"http://{pc_ip}:{WEBHOOK_PORT}", "hermes_email_secret": email_secret,
               "hermes_meal_plan_secret": plan_secret}
    if has_ollama:
        changes.update(ollama_url=f"http://{pc_ip}:{OLLAMA_PORT}", ollama_model=MODEL)
    status, answer = calendar_call(base, "PATCH", "/api/settings/ai", changes)
    if status != 200:
        fail(f"The calendar didn't take the settings: {(answer or {}).get('error', status)}")
    say(f"  [ok] The calendar's Settings > AI & email now point at this PC ({pc_ip})")

    for attempt in range(2):
        checks = [("Hermes", "test-hermes")] + ([("Ollama", "test-ollama")] if has_ollama else [])
        failed = False
        for label, path in checks:
            _, result = calendar_call(base, "POST", f"/api/settings/ai/{path}", {}, timeout=30)
            ok = bool(result and result.get("ok"))
            failed = failed or not ok
            say(f"  [{'ok' if ok else '!!'}] From the calendar: {(result or {}).get('message', label + ' check failed')}")
        if not failed or attempt or not firewall_help():
            break

    to = ask_text("Send a test email to", allowed[0] if allowed else "",
                  lambda a: None if EMAIL.match(a) else "That isn't an email address.")
    _, result = calendar_call(base, "POST", "/api/settings/ai/test-email", {"to": to}, timeout=60)
    say(f"  [{'ok' if result and result.get('ok') else '!!'}] {(result or {}).get('message', 'No answer')}")


def main():
    say("\nHighlight Calendar: set up Hermes and Ollama on this PC\n")
    check_docker()
    data_dir = check_hermes()
    has_ollama = check_ollama()
    calendar_ip, base = find_calendar()
    pc_ip = local_ip_towards(calendar_ip)
    allowed = setup_email(data_dir)
    setup_config(data_dir, calendar_ip, pc_ip)
    email_secret, plan_secret = setup_routes(data_dir)
    restart_hermes()
    tell_calendar(base, pc_ip, has_ollama, email_secret, plan_secret, allowed)
    say(f"""
Done. Next:
  - Email a flyer photo to Hermes from {allowed[0] if allowed else 'an allowed address'}: the events show up under
    To review in the calendar's phone app. Put names in the subject (Emma, Jack) to say who they're for.
  - Email Hermes a question: "what's on Saturday?", "send me the grocery list".
  - Try Meals > + > Plan with AI.
  - Give this PC ({pc_ip}) and the Pi ({calendar_ip}) fixed addresses in your router (a "DHCP reservation"): if
    either changes, run this again.
""")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        say("\n  Stopped. Run it again any time: what's done is kept.")

"""Sets up the calendar's AI on this computer: Ollama (reads photos) and, if wanted, Hermes (email, Plan with AI), both
in Docker, and fills in the calendar's Settings > AI & email.

The calendar's Settings > AI & email > "Set up the AI" wizard shows the commands, with the calendar's address:

    curl -o setup_ai.py http://<calendar>:5000/api/settings/ai/setup-script
    python3 setup_ai.py --calendar http://<calendar>:5000          (Windows: py setup_ai.py ...)

It also runs from the calendar's repository: python integrations/hermes-setup/setup_hermes.py

It works on a PC with an NVIDIA graphics card (fast) and on a computer without one: a second Raspberry Pi, a NAS or a
mini PC (slow: a smaller model, and the calendar is told to wait longer). It is safe to run again: what's already set
up is kept (containers, a Gmail login, webhook routes and their secrets), so run it again after the calendar or this
computer gets a new address, or after a calendar update.

What it does, asking first where it matters (docs/LOCAL_AI.md is the same by hand):
  1. checks Docker and finds the calendar,
  2. makes Ollama's and Hermes' containers if they aren't there (in ~/highlight-ai), and gets the model,
  3. gives Hermes its Gmail login and the senders it accepts (.env in its data folder), and turns its webhooks on,
  4. points Hermes at the model and the calendar's tools (config.yaml, through `hermes config set`),
  5. makes the two webhook routes the calendar uses, each with its own secret, and restarts Hermes,
  6. opens the firewall for the calendar, and sends the addresses and secrets to the calendar's Settings,
  7. checks from the calendar that it reaches both, and sends a test email.

What it can't do: install Docker, or make Hermes' Gmail account and its app password (Google wants a person for that).
Every file it changes is copied first, next to it, as <name>.bak-<time>. Standard library only.
"""
import argparse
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

HERE = os.path.dirname(os.path.abspath(__file__))
REPO_TOOLS = os.path.join(os.path.dirname(HERE), "hermes-mcp")  # when run from the repository
HERMES, OLLAMA = "hermes", "ollama"
# The ports on this computer (inside the containers they are always 8644 and 11434)
WEBHOOK_PORT, OLLAMA_PORT = 8644, 11434
OLLAMA_VOLUME = "ollama"
FAST_MODEL, SLOW_MODEL = "qwen3.5:9b", "qwen3.5:4b"
MODEL_SIZES = {FAST_MODEL: "6.6 GB", SLOW_MODEL: "3.4 GB"}
CALENDAR_NAME = "highlight-calendar.local"
CALENDAR_PORT = 5000
TOOLS = "highlight-calendar"
# Hermes waits this long for one of the calendar's tools: reading a photo on a computer without a graphics card takes
# minutes (the calendar gives up after 10)
TOOL_TIMEOUT = 720
EMAIL_ROUTE, PLAN_ROUTE = "highlight-email", "highlight-meal-plan"
PLAN_PROMPT = (
    "The Highlight calendar app asks you to plan meals: request {plan_id}. Call get_meal_plan_request with plan_id "
    "{plan_id}, then call suggest_meals once with plan_id {plan_id} and a pick for every empty meal it lists, "
    "following its rules. If none can be planned, call report_meal_plan_problem instead. Nobody reads your reply: "
    "keep it to one line."
)
EMAIL = re.compile(r"^[^@\s,;<>\"]+@[^@\s,;<>\"]+\.[^@\s,;<>\"]+$")
STAMP = datetime.now().strftime("%Y%m%d-%H%M%S")
WINDOWS = os.name == "nt"


def home():
    """The home folder of whoever ran this, also under sudo (a NAS needs sudo for Docker)."""
    user = os.environ.get("SUDO_USER")
    if user and not WINDOWS:
        import pwd
        try:
            return pwd.getpwnam(user).pw_dir
        except KeyError:
            pass
    return os.path.expanduser("~")


STACK_DIR = os.path.join(home(), "highlight-ai")


def say(text=""):
    print(text, flush=True)


def heading(text):
    say(f"\n-- {text} " + "-" * max(0, 70 - len(text)))


def fail(text):
    say(f"\n  [!!] {text}\n")
    raise SystemExit(1)


def ask(question, default=True):
    hint = "(y or n; Enter for yes)" if default else "(y or n; Enter for no)"
    try:
        answer = input(f"  [??] {question} {hint} ").strip().lower()
    except EOFError:
        return default
    return default if not answer else answer.startswith("y")


def ask_text(question, default="", check=None):
    while True:
        shown = f" (press Enter for {default}, or type another)" if default else ""
        try:
            answer = input(f"  [??] {question}{shown}: ").strip() or default
        except EOFError:
            answer = default
        problem = check(answer) if check else None
        if not problem:
            return answer
        say(f"       {problem}")


def run(*args, timeout=120, text_in=None, cwd=None):
    """A command's result, never raising: (returncode, output)."""
    try:
        result = subprocess.run(list(args), input=text_in, capture_output=True, text=True, encoding="utf-8",
                                errors="replace", timeout=timeout, cwd=cwd)
        return result.returncode, (result.stdout + result.stderr).strip()
    except (OSError, subprocess.TimeoutExpired) as exc:
        return 127, str(exc)


def last_line(text):
    lines = [line for line in (text or "").splitlines() if line.strip()]
    return lines[-1] if lines else ""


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
    """This computer's address on the network the calendar is on (no packet is sent)."""
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        probe.connect((ip, 9))
        return probe.getsockname()[0]
    finally:
        probe.close()


def tools_url(calendar_ip, pc_ip, port=CALENDAR_PORT):
    """How Hermes, inside Docker, reaches the calendar: by its IP, or host.docker.internal when it runs here."""
    on_this_pc = calendar_ip == pc_ip or calendar_ip.startswith("127.")
    return f"http://{'host.docker.internal' if on_this_pc else calendar_ip}:{port}"


def model_for(gpu):
    """The model to use: the 9B one on a graphics card, the 4B one on a CPU (a 9B one would take many minutes a
    photo there)."""
    return FAST_MODEL if gpu else SLOW_MODEL


def owner_ids():
    """(uid, gid) of whoever ran this, also under sudo, on Linux; None on Windows. Hermes' container takes them as
    its own user's, so its data folder stays readable and writable for both."""
    if WINDOWS:
        return None
    uid = os.environ.get("SUDO_UID") or str(os.getuid())
    gid = os.environ.get("SUDO_GID") or str(os.getgid())
    return uid, gid


def compose_text(services, gpu, data_dir="", tools_dir="", ids=None, old_volume=False):
    """The docker-compose.yml for the containers this script runs: `services` is a set of 'ollama' and 'hermes'.
    Hermes reaches Ollama through this computer's published port (host.docker.internal), so either can be in another
    compose file. `ids`: (uid, gid) for Hermes' user, on Linux. `old_volume`: the models' volume is there already,
    from an Ollama set up before, so its models are used (marked external, which Docker otherwise warns about)."""
    q = json.dumps  # a JSON string is a YAML string, and copes with spaces in paths
    lines = ["# Made by Highlight Calendar's AI setup (setup_ai.py). Run that again rather than changing this file.",
             "services:"]
    if "ollama" in services:
        lines += [
            f"  {OLLAMA}:",
            "    image: ollama/ollama",
            f"    container_name: {OLLAMA}",
            "    restart: unless-stopped",
            "    ports:",
            f"      - {q(f'{OLLAMA_PORT}:11434')}",
            "    volumes:",
            f"      - {q(f'{OLLAMA_VOLUME}:/root/.ollama')}",
            "    environment:",
            "      - OLLAMA_CONTEXT_LENGTH=65536   # room for Hermes; the calendar asks for less per photo",
            "      - OLLAMA_FLASH_ATTENTION=1",
            "      - OLLAMA_KV_CACHE_TYPE=q8_0",
        ]
        if gpu:
            lines += [
                "    deploy:",
                "      resources:",
                "        reservations:",
                "          devices:",
                "            - driver: nvidia",
                "              count: all",
                "              capabilities: [gpu]",
            ]
    if "hermes" in services:
        lines += [
            f"  {HERMES}:",
            "    image: nousresearch/hermes-agent:latest",
            f"    container_name: {HERMES}",
            "    restart: unless-stopped",
            "    command: gateway run",
            "    ports:",
            f"      - {q(f'{WEBHOOK_PORT}:8644')}",
            "    volumes:",
            f"      - {q(data_dir.replace(chr(92), '/') + ':/opt/data')}",
            f"      - {q(tools_dir.replace(chr(92), '/') + ':/opt/highlight-mcp:ro')}",
            "    extra_hosts:",
            '      - "host.docker.internal:host-gateway"   # this computer, also on Linux',
        ]
        if ids:
            lines += ["    environment:", f"      - HERMES_UID={ids[0]}", f"      - HERMES_GID={ids[1]}"]
    if "ollama" in services:
        lines += ["", "volumes:", f"  {OLLAMA_VOLUME}:", f"    name: {OLLAMA_VOLUME}"]
        if old_volume:
            lines.append("    external: true   # made before this file: the models already downloaded")
    return "\n".join(lines) + "\n"


def first_config(model):
    """Hermes' config.yaml for a new data folder: its model is Ollama's, on this computer."""
    return ("model:\n"
            "  provider: custom\n"
            f"  base_url: http://host.docker.internal:{OLLAMA_PORT}/v1\n"
            f"  default: {model}\n"
            "  api_mode: chat_completions\n")


# --- Talking to the calendar and to Ollama -----------------------------------------------------------------------

def http(base, method, path, body=None, timeout=20):
    """(status, JSON answer); status 0 when nothing answers."""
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


def download(url, path):
    """Saves url to path. False when it can't."""
    try:
        with urllib.request.urlopen(url, timeout=30) as answer:
            data = answer.read()
    except (urllib.error.URLError, OSError):
        return False
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(data)
    return True


def find_calendar(given=""):
    """(the calendar's IP, its base URL). By IP: Hermes runs in Docker, which can't look up .local names."""
    answer = given
    while True:
        if not answer:
            guess = ""
            try:
                guess = socket.gethostbyname(CALENDAR_NAME)
            except OSError:
                pass
            answer = ask_text("The calendar's address (Settings > AI & email shows it in the setup wizard)", guess)
        answer = re.sub(r"^https?://", "", answer.strip()).split("/")[0]
        host, _, port = answer.partition(":")
        try:
            ip = socket.gethostbyname(host)
        except OSError:
            say(f"       Couldn't find {host} on the network.")
            answer = ""
            continue
        base = f"http://{ip}:{port or CALENDAR_PORT}"
        status, info = http(base, "GET", "/api/system/version", timeout=8)
        if status == 200 and isinstance(info, dict):
            say(f"  [ok] Found the calendar at {base} (version {info.get('version')})")
            return ip, base
        say(f"       Nothing answered at {base}. Is the calendar on, and is this computer on the same network?")
        answer = ""


def ollama_models():
    """The models the Ollama on this computer has, or None when it doesn't answer."""
    status, answer = http(f"http://localhost:{OLLAMA_PORT}", "GET", "/api/tags", timeout=5)
    if status != 200 or not isinstance(answer, dict):
        return None
    return [m.get("name", "") for m in answer.get("models", [])]


def wait_for_ollama(seconds=90):
    deadline = time.monotonic() + seconds
    while True:
        if ollama_models() is not None:
            return True
        if time.monotonic() > deadline:
            return False
        time.sleep(3)


def pull_model(model):
    """Downloads the model through Ollama's API, showing how far it is. True when it's there."""
    request = urllib.request.Request(f"http://localhost:{OLLAMA_PORT}/api/pull", method="POST",
                                     data=json.dumps({"model": model}).encode(),
                                     headers={"Content-Type": "application/json"})
    shown = ""
    try:
        with urllib.request.urlopen(request, timeout=3600) as answer:
            for raw in answer:
                try:
                    step = json.loads(raw)
                except ValueError:
                    continue
                if step.get("error"):
                    say(f"\n  [!!] The download failed: {step['error']}")
                    return False
                total, done = step.get("total"), step.get("completed")
                text = (f"{step.get('status', '')} {done * 100 // total}%" if total and done
                        else step.get("status", ""))
                if text != shown:
                    sys.stdout.write(f"\r       {text[:70]:<70}")
                    sys.stdout.flush()
                    shown = text
    except (urllib.error.URLError, OSError) as exc:
        say(f"\n  [!!] The download stopped: {exc}. Run this again to carry on where it stopped.")
        return False
    say("")
    return model in (ollama_models() or [])


# --- The steps ----------------------------------------------------------------------------------------------------

def inspect(name):
    """The container of that name, or None. Only containers: plain `docker inspect ollama` also finds the volume
    called ollama (where the models are), which would pass for an Ollama that isn't there."""
    code, out = run("docker", "container", "inspect", name)
    if code != 0:
        return None
    try:
        return json.loads(out)[0]
    except (ValueError, IndexError):
        return None


def check_docker():
    """The compose command: ['docker', 'compose'] or ['docker-compose']."""
    code, out = run("docker", "version", "--format", "{{.Server.Version}}", timeout=30)
    if code != 0:
        if "permission denied" in out.lower():
            fail("Docker needs more rights here. Run  sudo usermod -aG docker $USER , log out and back in, and run "
                 "this again (or run this with sudo).")
        if WINDOWS:
            fail("Docker isn't running (or isn't installed). Start Docker Desktop, wait until it says it's running, "
                 "then run this again.")
        fail("Docker isn't running (or isn't installed). Install it with  curl -fsSL https://get.docker.com | sh  "
             "then  sudo usermod -aG docker $USER , log out and back in, and run this again.")
    say(f"  [ok] Docker {last_line(out)}")
    for compose in (["docker", "compose"], ["docker-compose"]):
        if run(*compose, "version", timeout=30)[0] == 0:
            return compose
    fail("Docker Compose is missing. On Linux:  sudo apt install docker-compose-plugin")


def has_nvidia():
    code, out = run("nvidia-smi", "-L", timeout=20)
    return code == 0 and "GPU" in out


def memory_gb():
    """This computer's memory in GB, on Linux (None elsewhere: PCs and Macs have enough)."""
    try:
        with open("/proc/meminfo") as f:
            for line in f:
                if line.startswith("MemTotal:"):
                    return int(line.split()[1]) / 1024 / 1024
    except (OSError, ValueError):
        pass
    return None


def choose_speed():
    """True for a graphics card (fast), False without one (slow)."""
    if has_nvidia():
        say("  [ok] An NVIDIA graphics card: the AI runs on it (fast)")
        return True
    say(f"""  [--] No NVIDIA graphics card here, so the AI runs on the processor. That works, but slowly:
         - it uses the smaller model, {SLOW_MODEL}
         - reading a photo takes a few minutes instead of seconds, and an emailed question or a meal plan longer
         - the calendar is told, so it waits longer and doesn't give up""")
    memory = memory_gb()
    if memory is not None and memory < 7:
        say(f"  [!!] This computer has {memory:.0f} GB of memory. The model needs about 6 GB free: 8 GB or more is "
            "best (a Raspberry Pi 5 with 8 or 16 GB, for example).")
    if not ask("Set it up this way?"):
        fail("Stopped. On a computer with an NVIDIA graphics card, run this there instead.")
    return False


def old_models_volume():
    """True when Ollama's volume is there and wasn't made by this script's compose file (an Ollama set up before):
    it is then used as it is, models and all."""
    code, out = run("docker", "volume", "inspect", OLLAMA_VOLUME)
    if code != 0:
        return False
    try:
        labels = json.loads(out)[0].get("Labels") or {}
    except (ValueError, IndexError, AttributeError):
        return False
    return labels.get("com.docker.compose.project") != os.path.basename(STACK_DIR).lower()


def our_compose():
    return os.path.join(STACK_DIR, "docker-compose.yml")


def made_by_us(container):
    labels = (container or {}).get("Config", {}).get("Labels") or {}
    files = labels.get("com.docker.compose.project.config_files", "")
    return os.path.normcase(os.path.abspath(our_compose())) in [os.path.normcase(f) for f in files.split(",") if f]


def compose_hint(container):
    labels = (container or {}).get("Config", {}).get("Labels") or {}
    return labels.get("com.docker.compose.project.config_files", "your docker-compose.yml")


def backup(path):
    if os.path.isfile(path):
        with open(path, "rb") as src, open(f"{path}.bak-{STAMP}", "wb") as dst:
            dst.write(src.read())


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    backup(path)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def fetch_tools(base, tools_dir):
    """Hermes' tools for the calendar, from the calendar itself, so they match its version."""
    path = os.path.join(tools_dir, "highlight_calendar_mcp.py")
    if download(f"{base}/api/settings/ai/calendar-tools", path):
        say(f"  [ok] The calendar's tools for Hermes are in {tools_dir}")
        return True
    if os.path.isfile(path):
        say("  [!!] Couldn't get the calendar's tools from the calendar: keeping the copy already here")
        return True
    fail("Couldn't get the calendar's tools from the calendar. Update the calendar (Settings > System), then run "
         "this again.")


def make_stack(compose, want_hermes, gpu, model, base):
    """Makes the containers that aren't there, in STACK_DIR. Returns (gpu, Hermes' data folder or None): gpu turns
    False when Docker can't use the graphics card."""
    ollama, hermes = inspect(OLLAMA), inspect(HERMES)
    native_ollama = not ollama and ollama_models() is not None
    if native_ollama:
        say("  [ok] Ollama already runs on this computer, outside Docker: using it")
    services = {name for name, box in (("ollama", ollama), ("hermes", hermes))
                if (not box and not (name == "ollama" and native_ollama)) or made_by_us(box)}
    if not want_hermes:
        services.discard("hermes")
    data_dir = os.path.join(STACK_DIR, "hermes")
    tools_dir = os.path.join(STACK_DIR, "calendar-tools")
    if not services:
        return gpu, None
    missing = sorted(name for name in services if not inspect(name))
    old_volume = "ollama" in services and old_models_volume()
    if old_volume and "ollama" in missing:
        say(f"  [ok] Models downloaded before are in the '{OLLAMA_VOLUME}' volume: the new Ollama uses them")
    if missing and not ask(f"Make {' and '.join(missing)} in Docker, in {STACK_DIR}?"):
        fail("Stopped. Or set them up by hand: docs/LOCAL_AI.md")
    if "hermes" in services:
        fetch_tools(base, tools_dir)
        if not os.path.isfile(os.path.join(data_dir, "config.yaml")):
            write(os.path.join(data_dir, "config.yaml"), first_config(model))
    while True:
        write(our_compose(), compose_text(services, gpu and "ollama" in services, data_dir, tools_dir, owner_ids(),
                                          old_volume))
        say("  [..] starting the containers (the first time downloads them: a few minutes)")
        code, out = run(*compose, "-f", our_compose(), "up", "-d", timeout=1800, cwd=STACK_DIR)
        if code == 0:
            break
        if gpu and "nvidia" in out.lower():
            say("  [!!] Docker can't use the graphics card. On Linux that needs the NVIDIA Container Toolkit "
                "(docs.nvidia.com/datacenter/cloud-native/container-toolkit). On Windows, update the NVIDIA driver "
                "and Docker Desktop.")
            if ask("Set it up without the graphics card for now (slow)? Run this again once it's fixed."):
                gpu = False
                continue
        fail(f"Docker couldn't start them: {last_line(out)}")
    say(f"  [ok] {' and '.join(sorted(services))} running, from {our_compose()}")
    return gpu, (data_dir if "hermes" in services else None)


def check_ollama(model):
    """True when Ollama answers here and has the model (downloaded if it hasn't)."""
    container = inspect(OLLAMA)
    if ollama_models() is None:
        if not container:
            say(f"  [!!] There's no Ollama here: no '{OLLAMA}' container, and nothing answers on port {OLLAMA_PORT}. "
                "Run this again and let it make one.")
            return False
        if not container.get("State", {}).get("Running"):
            say(f"  [..] starting the {OLLAMA} container")
            run("docker", "start", OLLAMA, timeout=120)
        say("  [..] waiting for Ollama to answer (up to a minute and a half)")
    if not wait_for_ollama():
        if container and not (container.get("NetworkSettings", {}).get("Ports") or {}).get("11434/tcp"):
            say(f'  [!!] Ollama\'s port isn\'t published: add  ports: ["{OLLAMA_PORT}:11434"]  to its service in '
                f"{compose_hint(container)}, then `docker compose up -d`")
        else:
            say(f"  [!!] Ollama doesn't answer on port {OLLAMA_PORT}. See  docker logs {OLLAMA}")
        return False
    if model not in (ollama_models() or []):
        if not ask(f"Ollama doesn't have {model} yet ({MODEL_SIZES.get(model, 'a few GB')}). Download it now?"):
            return False
        say("  [..] downloading the model (several minutes; Ctrl+C stops it, and running this again carries on)")
        if not pull_model(model):
            return False
    say(f"  [ok] Ollama, with {model}")
    return True


def check_hermes(data_dir):
    """Hermes' data folder on this computer. Stops with what to add to the compose file when something is missing."""
    hermes = inspect(HERMES)
    if not hermes:
        fail("There's no 'hermes' container. Run this again and let it make one.")
    if not hermes.get("State", {}).get("Running"):
        say("  [..] starting the hermes container")
        run("docker", "start", HERMES)
    mounts = {m.get("Destination"): host_path(m.get("Source", "")) for m in hermes.get("Mounts", [])}
    missing = []
    if "/opt/data" not in mounts:
        missing.append("    volumes:  - <a folder on this computer>:/opt/data")
    if "/opt/highlight-mcp" not in mounts:
        missing.append(f"    volumes:  - {REPO_TOOLS.replace(chr(92), '/')}:/opt/highlight-mcp:ro")
    ports = hermes.get("NetworkSettings", {}).get("Ports") or {}
    if not ports.get("8644/tcp"):
        missing.append(f'    ports:    - "{WEBHOOK_PORT}:8644"')
    if missing:
        fail(f"The hermes service in {compose_hint(hermes)} needs:\n" + "\n".join(missing) +
             "\n       Add them, run `docker compose up -d` in that folder, then run this again.")
    say(f"  [ok] Hermes, with its data in {mounts['/opt/data']} and the calendar's tools mounted")
    return data_dir or mounts["/opt/data"]


def refresh_tools(base):
    """Hermes' tools folder, when it's one this script fills, gets the calendar's current tools."""
    hermes = inspect(HERMES) or {}
    for mount in hermes.get("Mounts", []):
        if mount.get("Destination") == "/opt/highlight-mcp":
            source = host_path(mount.get("Source", ""))
            if os.path.normcase(os.path.abspath(source)) == os.path.normcase(os.path.join(STACK_DIR, "calendar-tools")):
                fetch_tools(base, source)


def setup_email(data_dir):
    """Hermes' Gmail login and allowed senders in its .env, and its webhooks on. Returns the allowed senders."""
    env_path = os.path.join(data_dir, ".env")
    lines = []
    if os.path.isfile(env_path):
        with open(env_path, encoding="utf-8-sig") as f:
            lines = f.read().splitlines()
    values = {"WEBHOOK_ENABLED": "true", "WEBHOOK_PORT": "8644"}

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

    say("       Who may email Hermes flyers and questions? Mail from anyone else is ignored.")
    allowed = ask_text("Their addresses, separated by commas", allowed, senders_ok)
    values["EMAIL_ALLOWED_USERS"] = ",".join(s.strip() for s in allowed.split(",") if s.strip())
    values.setdefault("EMAIL_AUTHSERV_ID", env_value(lines, "EMAIL_AUTHSERV_ID") or "mx.google.com")

    write(env_path, "\n".join(set_env(lines, values)).rstrip("\n") + "\n")
    say(f"  [ok] Hermes' email and webhook settings are in {env_path}")
    return values["EMAIL_ALLOWED_USERS"].split(",")


def setup_config(data_dir, calendar_ip, pc_ip, calendar_port, model):
    """config.yaml: the model, the calendar's tools, email and webhooks limited to them, the webhook listener on."""
    backup(os.path.join(data_dir, "config.yaml"))
    url = tools_url(calendar_ip, pc_ip, calendar_port)
    sets = [
        (f"mcp_servers.{TOOLS}.command", "/opt/hermes/.venv/bin/python"),
        (f"mcp_servers.{TOOLS}.args", '["/opt/highlight-mcp/highlight_calendar_mcp.py"]'),
        (f"mcp_servers.{TOOLS}.env.HIGHLIGHT_URL", url),
        (f"mcp_servers.{TOOLS}.timeout", str(TOOL_TIMEOUT)),
        ("platforms.webhook.enabled", "true"),
        ("platforms.webhook.extra.port", "8644"),
    ]
    _, base_url = hermes_cli("config", "get", "model.base_url")
    if "11434" not in base_url:  # not Ollama yet: a new Hermes, or one set up for something else
        sets += [("model.provider", "custom"), ("model.base_url", f"http://host.docker.internal:{OLLAMA_PORT}/v1"),
                 ("model.api_mode", "chat_completions")]
    sets.append(("model.default", model))
    for key, item in (("platform_toolsets.email", TOOLS), ("platform_toolsets.webhook", TOOLS),
                      ("agent.disabled_toolsets", "mobile_device")):
        _, current = hermes_cli("config", "get", key)
        sets.append((key, as_yaml_list(with_item(yaml_list(current), item))))
    for key, value in sets:
        code, out = hermes_cli("config", "set", key, value)
        if code != 0:
            fail(f"Couldn't set {key} in Hermes' config.yaml: {last_line(out)}")
    say(f"  [ok] Hermes' config.yaml: the model {model}, the calendar's tools (at {url}), and email and "
        "webhooks limited to them")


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
                fail(f"Couldn't make the {name} route: {last_line(out)}")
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


FIREWALL_RULE = "Highlight Calendar AI"


def open_firewall(ports, calendar_ip):
    """Lets the calendar in on these ports, after it couldn't reach them. Windows: a rule for devices on the home
    network only (LocalSubnet), whatever Windows calls the network, made as administrator (Windows asks). Docker
    Desktop usually has a rule of its own, so this is only needed when it hasn't. Linux: ufw, when it's on.
    True when something was changed, so it's worth checking again."""
    port_list = ",".join(str(p) for p in ports)
    if WINDOWS:
        rule = (f"Remove-NetFirewallRule -DisplayName '{FIREWALL_RULE}' -ErrorAction SilentlyContinue; "
                f"New-NetFirewallRule -DisplayName '{FIREWALL_RULE}' -Direction Inbound -Protocol TCP "
                f"-LocalPort {port_list} -RemoteAddress LocalSubnet -Action Allow")
        if ask(f"Probably Windows Firewall. Let devices on your home network in on ports {port_list}? Windows asks "
               "to allow it."):
            run("powershell", "-NoProfile", "-Command",
                f"Start-Process powershell -Verb RunAs -Wait -ArgumentList '-NoProfile','-Command',\"{rule}\"",
                timeout=300)
            return True
        say(f"       In PowerShell as administrator:  {rule}")
        return False
    code, out = run("ufw", "status", timeout=20)
    if code == 0 and out and "inactive" not in out.lower():
        say(f"       The firewall (ufw) is on. Let the calendar in with:\n"
            f"         sudo ufw allow from {calendar_ip} proto tcp to any port {port_list}")
    return False


def tell_calendar(base, pc_ip, has_ollama, model, gpu, hermes_secrets):
    """Saves the addresses (and secrets) in the calendar's Settings. False when there was nothing to tell it."""
    changes = {}
    if has_ollama:
        changes.update(ollama_url=f"http://{pc_ip}:{OLLAMA_PORT}", ollama_model=model,
                       ai_speed="fast" if gpu else "slow")
    if hermes_secrets:
        changes.update(hermes_url=f"http://{pc_ip}:{WEBHOOK_PORT}", hermes_email_secret=hermes_secrets[0],
                       hermes_meal_plan_secret=hermes_secrets[1])
    if not changes:
        return False
    status, answer = http(base, "PATCH", "/api/settings/ai", changes)
    if status != 200:
        fail(f"The calendar didn't take the settings: {(answer or {}).get('error', status)}")
    say(f"  [ok] The calendar's Settings > AI & email now point at this computer ({pc_ip})")
    return True


def calendar_reaches(base, has_ollama, has_hermes, tries=1):
    """Whether the calendar reaches Ollama and Hermes here, from the calendar's own checks, said as it goes."""
    checks = ([("Ollama", "test-ollama")] if has_ollama else []) + ([("Hermes", "test-hermes")] if has_hermes else [])
    for attempt in range(tries):  # a firewall rule just made can take a moment
        results = []
        for label, path in checks:
            _, result = http(base, "POST", f"/api/settings/ai/{path}", {}, timeout=30)
            results.append((bool(result and result.get("ok")), (result or {}).get("message", f"{label} check failed")))
        if all(ok for ok, _ in results) or attempt == tries - 1:
            break
        time.sleep(5)
    for ok, message in results:
        say(f"  [{'ok' if ok else '!!'}] From the calendar: {message}")
    return all(ok for ok, _ in results)


def test_email(base, allowed):
    to = ask_text("Send a test email to", allowed[0] if allowed else "",
                  lambda a: None if EMAIL.match(a) else "That isn't an email address.")
    _, result = http(base, "POST", "/api/settings/ai/test-email", {"to": to}, timeout=60)
    say(f"  [{'ok' if result and result.get('ok') else '!!'}] {(result or {}).get('message', 'No answer')}")


def main(argv=None):
    options = argparse.ArgumentParser(description="Set up Highlight Calendar's AI on this computer.")
    options.add_argument("--calendar", default="", help="the calendar's address, e.g. http://192.168.1.50:5000")
    args = options.parse_args(argv)

    say("\nHighlight Calendar: set up the AI on this computer")
    heading("Docker and the calendar")
    compose = check_docker()
    calendar_ip, base = find_calendar(args.calendar)
    calendar_port = int(base.rsplit(":", 1)[1])
    pc_ip = local_ip_towards(calendar_ip)
    say(f"  [ok] This computer is {pc_ip} on that network")

    heading("Ollama, the AI model")
    gpu = choose_speed()
    hermes = inspect(HERMES)
    want_hermes = bool(hermes) or ask(
        "Also set up Hermes, for emailing flyers and questions, reward emails and Plan with AI? It needs a Gmail "
        "account of its own, made by you (the next part says how).")
    gpu, new_data_dir = make_stack(compose, want_hermes, gpu, model_for(gpu), base)
    model = model_for(gpu)
    has_ollama = check_ollama(model)

    hermes_secrets, allowed = None, []
    if want_hermes:
        heading("Hermes, the AI assistant")
        data_dir = check_hermes(new_data_dir)
        if not new_data_dir:
            refresh_tools(base)  # one made just now has them already
        allowed = setup_email(data_dir)
        setup_config(data_dir, calendar_ip, pc_ip, calendar_port, model)
        hermes_secrets = setup_routes(data_dir)
        restart_hermes()

    heading("Telling the calendar")
    reached = False
    if tell_calendar(base, pc_ip, has_ollama, model, gpu, hermes_secrets):
        reached = calendar_reaches(base, has_ollama, bool(hermes_secrets))
        if not reached:
            say("       The calendar can't reach this computer.")
            ports = ([OLLAMA_PORT] if has_ollama else []) + ([WEBHOOK_PORT] if hermes_secrets else [])
            if open_firewall(ports, calendar_ip):
                reached = calendar_reaches(base, has_ollama, bool(hermes_secrets), tries=4)
        if not reached:
            say("       Once the calendar can reach this computer, run this again: what's set up is kept.")
    if hermes_secrets and reached:
        test_email(base, allowed)

    starts = ("Docker Desktop starts when you sign in to Windows (its Settings > General): keep this PC on and "
              "signed in" if WINDOWS else "Docker starts by itself when this computer starts: keep it on")
    say(f"""
Done. Next:
  - Try Scan event in the calendar's phone app.{' The first photo takes a few minutes here.' if not gpu else ''}""")
    if want_hermes:
        say(f"""  - Email a flyer photo to Hermes from {allowed[0] if allowed else 'an allowed address'}: the events show up under
    To review. Put names in the subject (Emma, Jack) to say who they're for.
  - Email Hermes a question: "what's on Saturday?", "send me the grocery list".
  - Try Meals > + > Plan with AI.""")
    say(f"""  - {starts}.
  - Give this computer ({pc_ip}) and the calendar ({calendar_ip}) fixed addresses in your router (a "DHCP
    reservation"). If either changes, or after a calendar update, run this again: what's set up is kept.
""")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        say("\n  Stopped. Run it again any time: what's done is kept.")

"""The parts of install.py that set up the machine itself, on Linux (the Raspberry Pi):

  - the service: a systemd unit (highlight.service) that starts the app when the Pi starts, and restarts it if it
    stops. It runs as the user who ran the install, from this folder.
  - the kiosk: the Pi's desktop opens the calendar full-screen in Chromium when it logs in (kiosk.sh), with screen
    blanking off, the on-screen keyboard on, an emoji font, and (labwc) a touchscreen that scrolls by dragging
    instead of acting as a mouse, and a window rule so the on-screen keyboard shows over the calendar.

Each asks first when install.py is run by a person (in a terminal). Run without one (deploy.sh), nothing new is set
up: a service that is already there is updated and restarted, so the new code runs. Standard library only, like
install.py.
"""
import getpass
import os
import re
import shutil
import subprocess
import time

HERE = os.path.dirname(os.path.abspath(__file__))
SERVICE = "highlight"
UNIT_PATH = f"/etc/systemd/system/{SERVICE}.service"
# In the unit and in the autostart line, so a later install knows they are its own
MARKER = "Highlight Calendar"
KIOSK_SCRIPT = os.path.join(HERE, "kiosk.sh")
HOME = os.path.expanduser("~")


def say(text=""):
    print(text, flush=True)


def ask(question, default=True):
    """Yes or no, from the person running the install. Enter takes the default."""
    hint = "[Y/n]" if default else "[y/N]"
    try:
        answer = input(f"  [??] {question} {hint} ").strip().lower()
    except EOFError:
        return default
    return default if not answer else answer.startswith("y")


def sudo(args, interactive, text=None):
    """Runs a command as root. In a terminal sudo may ask for the password; without one it must not wait for it."""
    command = ["sudo"] + ([] if interactive else ["-n"]) + args
    result = subprocess.run(command, input=text, text=True, stdout=subprocess.DEVNULL if text else None)
    return result.returncode == 0


def has_systemd():
    return os.name != "nt" and shutil.which("systemctl") is not None and os.path.isdir("/run/systemd/system")


# --- The service -------------------------------------------------------------------------------------------------

def unit_text():
    user = getpass.getuser()
    return f"""# {MARKER}: made by install.py in {HERE}. Run install.py again to update it.
[Unit]
Description={MARKER}
After=network-online.target
Wants=network-online.target

[Service]
User={user}
WorkingDirectory={HERE}
ExecStart={HERE}/venv/bin/gunicorn -c gunicorn.conf.py app:app
# always, not on-failure: an update installed from the app (blueprints/updates.py) stops the server to restart it
Restart=always
RestartSec=3
# Ports below 1024 (PORT=80 in .env) are kept for root; this lets the app use one anyway
AmbientCapabilities=CAP_NET_BIND_SERVICE

[Install]
WantedBy=multi-user.target
"""


def setup_service(interactive, wanted=None, restart=True):
    """Installs, updates or restarts the service. wanted: True/False from --service/--no-service, None to ask.
    restart=False (--no-restart) leaves the restart to the caller: the app's own updater, which runs in it."""
    if not has_systemd():
        return
    current = None
    if os.path.isfile(UNIT_PATH):
        with open(UNIT_PATH, encoding="utf-8") as f:
            current = f.read()
    desired = unit_text()

    if wanted is False:
        if current is not None:
            say(f"  [--] The {SERVICE} service is left as it is (--no-service)")
        return
    if current is None:
        if wanted is None and not (interactive and ask("Start the calendar by itself whenever this computer "
                                                       "starts (a system service)?")):
            say(f"  [--] No service. Start it by hand, or run install.py again to add it.")
            return
    elif current != desired:
        ours = MARKER in current.splitlines()[0]
        if not ours and wanted is None:
            if not interactive or not ask(f"There's already a {SERVICE} service, made by hand. Replace it with "
                                          f"this install's (it runs the app from {HERE})?"):
                say(f"  [--] {UNIT_PATH} was made by hand, so it was left as it is (run install.py in a "
                    "terminal to replace it)")
                desired = current  # still restarted below, so the new code runs

    if current != desired:
        if not sudo(["tee", UNIT_PATH], interactive, text=desired):
            say(f"  [!!] Couldn't write {UNIT_PATH} (sudo refused). Run install.py again in a terminal.")
            return
        sudo(["systemctl", "daemon-reload"], interactive)
        sudo(["systemctl", "enable", SERVICE], interactive)
        say(f"  [ok] The {SERVICE} service starts the calendar on boot ({UNIT_PATH})")
    if not restart:
        return
    if sudo(["systemctl", "restart", SERVICE], interactive):
        say(f"  [ok] Restarted the {SERVICE} service, so it runs this version")
    else:
        say(f"  [!!] Couldn't restart the service: run  sudo systemctl restart {SERVICE}")


# --- Restarting the Pi after an update ----------------------------------------------------------------------------
# Some changes apply only from the next boot (kiosk.sh, which the desktop runs at login; labwc's touch setting; a new
# font). install.py notes them in RESTART_FLAG, with the boot they were made in, and the app's updater
# (blueprints/updates.py) restarts the Pi when it finds one. A flag from an earlier boot is already done.
# Restarting needs root, or this polkit rule: install.py adds it when asked in a terminal.

RESTART_FLAG = os.path.join(HERE, ".restart-needed")
POLKIT_RULE = "/etc/polkit-1/rules.d/50-highlight-calendar.rules"


def _boot_id():
    try:
        with open("/proc/sys/kernel/random/boot_id", encoding="utf-8") as f:
            return f.read().strip()
    except OSError:
        return None


def restart_needed(reason):
    """Notes that something applies only once the Pi has restarted (reason: a few words, for update.log)."""
    boot = _boot_id()
    if not boot:
        return
    reasons = pending_restart() or []
    if reason not in reasons:
        reasons.append(reason)
    with open(RESTART_FLAG, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join([boot] + reasons) + "\n")


def pending_restart():
    """What waits for a restart (a list of reasons), or None. A flag from an earlier boot is taken away."""
    lines = _read(RESTART_FLAG)
    if not lines:
        return None
    if lines[0].strip() != _boot_id():
        clear_restart()
        return None
    return [line for line in lines[1:] if line.strip()] or ["a change"]


def clear_restart():
    try:
        os.remove(RESTART_FLAG)
    except OSError:
        pass


def can_reboot():
    """Whether this user may restart the Pi without a password (systemd-logind says "yes", not "challenge")."""
    if not has_systemd() or not shutil.which("busctl"):
        return False
    result = subprocess.run(["busctl", "call", "org.freedesktop.login1", "/org/freedesktop/login1",
                             "org.freedesktop.login1.Manager", "CanReboot"], capture_output=True, text=True)
    return result.returncode == 0 and '"yes"' in result.stdout


RESTART_COUNTDOWN = 15  # seconds the installer waits before restarting the Pi, so Ctrl+C can stop it


def reboot_now():
    """Restarts this computer: through logind (allowed by the polkit rule, or for the user at the desktop), else
    with sudo, which may ask for the password. True when the restart was started."""
    if has_systemd() and subprocess.run(["systemctl", "reboot"], capture_output=True).returncode == 0:
        return True
    return shutil.which("sudo") is not None and subprocess.run(["sudo", "reboot"]).returncode == 0


def finish_on_screen(interactive):
    """The end of an install at the Pi: shows the calendar on the screen now, instead of leaving people at the
    desktop. When something still applies only from the next boot (on a new Pi, the touchscreen setting), it counts
    down and restarts the Pi; Ctrl+C stops it. Otherwise it starts the kiosk straight away, if it isn't running.
    Not for updates (not interactive): blueprints/updates.py does its own restarting."""
    if not interactive or not kiosk_installed():  # no desktop (Windows, Pi OS Lite): no kiosk either
        return
    waiting = pending_restart()
    if not waiting:
        if not _kiosk_pids():
            if restart_kiosk():
                say("  [ok] The calendar is opening full-screen on this computer's screen now")
            else:
                say("  [!!] Restart the Pi to show the calendar on its screen:  sudo reboot")
        return
    say(f"The calendar starts on this screen once the Pi restarts ({', '.join(waiting)} needs it).")
    try:
        for left in range(RESTART_COUNTDOWN, 0, -1):
            print(f"\r  Restarting in {left:2d} seconds. Press Ctrl+C to restart later yourself.", end="", flush=True)
            time.sleep(1)
    except KeyboardInterrupt:
        say("\n  [--] Not restarting now. When you're ready:  sudo reboot\n")
        return
    say("\n  [..] Restarting the Pi now")
    if not reboot_now():
        say("  [!!] Couldn't restart it. Restart it yourself:  sudo reboot\n")


def reboot_rule_text():
    user = getpass.getuser()
    return f"""// {MARKER}: made by install.py in {HERE}. Lets the calendar's service (user {user}) restart this
// computer when an update needs it (blueprints/updates.py). Delete this file to take that away.
polkit.addRule(function (action, subject) {{
    if ((action.id == "org.freedesktop.login1.reboot" ||
         action.id == "org.freedesktop.login1.reboot-multiple-sessions") &&
        subject.user == "{user}") {{
        return polkit.Result.YES;
    }}
}});
"""


def setup_reboot(interactive, wanted=None):
    """Lets the app restart the Pi after an update, without asking: it comes with the service (which installs the
    updates), and its sudo is the same one the service setup just used. wanted=False (--no-auto-restart) leaves it
    out. Without a terminal sudo can't ask for the password, so it says how instead; Settings > System > Updates
    says so too (blueprints/updates.py, auto_restart)."""
    if wanted is False or not has_systemd() or not os.path.isfile(UNIT_PATH):
        return
    if can_reboot():
        say("  [ok] When an update needs it, the calendar restarts this computer by itself")
        return
    if not os.path.isdir(os.path.dirname(os.path.dirname(POLKIT_RULE))):
        return  # no polkit: restart by hand
    if not interactive:
        say("  [--] An update that needs a restart asks for one in the notifications. To let the calendar restart "
            "by itself, run ./install.sh in a terminal")
        return
    if sudo(["tee", POLKIT_RULE], interactive, text=reboot_rule_text()):
        time.sleep(1)  # polkit notices the new rule by itself, in a moment
        say(f"  [ok] When an update needs it, the calendar restarts this computer by itself ({POLKIT_RULE}; "
            "install.py --no-auto-restart leaves it out)")
    else:
        say(f"  [!!] Couldn't write {POLKIT_RULE} (sudo refused). Run ./install.sh again later.")



# Raspberry Pi OS keeps the system log in memory only (40-rpi-volatile-storage.conf: Storage=volatile), so after the
# power is cut, nothing says what the Pi was doing. This drop-in keeps it on the SD card, capped so it can't fill it.
JOURNAL_CONF = "/etc/systemd/journald.conf.d/60-highlight-calendar.conf"


def journal_conf_text():
    return (f"# {MARKER}: made by install.py. Keeps the system log across restarts, so a freeze can be looked into.\n"
            "[Journal]\nStorage=persistent\nSystemMaxUse=200M\n")


def setup_logs(interactive, wanted=None):
    """Keeps the system log on the SD card. Needs sudo, so only an install in a terminal adds it (an update has no
    terminal for the password); wanted=False (--no-keep-logs) leaves it out."""
    if wanted is False or not has_systemd():
        return
    try:
        with open(JOURNAL_CONF, encoding="utf-8") as f:
            if f.read() == journal_conf_text():
                return
    except OSError:
        pass
    if not interactive:
        return  # nothing to say on every update; ./install.sh in a terminal adds it
    if (sudo(["mkdir", "-p", os.path.dirname(JOURNAL_CONF)], interactive)
            and sudo(["tee", JOURNAL_CONF], interactive, text=journal_conf_text())
            and sudo(["systemctl", "restart", "systemd-journald"], interactive)):
        say("  [ok] The system log is kept across restarts (at most 200 MB), so a freeze can be looked into "
            "(install.py --no-keep-logs leaves it out)")
    else:
        say(f"  [!!] Couldn't write {JOURNAL_CONF} (sudo refused). Run ./install.sh again later.")

# --- The kiosk ---------------------------------------------------------------------------------------------------

def desktop():
    """Which desktop the Pi logs in to: 'labwc' (Raspberry Pi OS since late 2024), 'wayfire' (2023-24) or 'x11'
    (older, or chosen in raspi-config); None for no desktop (Raspberry Pi OS Lite)."""
    if os.path.isdir("/etc/xdg/labwc") or shutil.which("labwc"):
        return "labwc"
    if shutil.which("wayfire") and os.path.isfile(os.path.join(HOME, ".config", "wayfire.ini")):
        return "wayfire"
    if os.path.isdir("/etc/xdg/lxsession/LXDE-pi"):
        return "x11"
    return None


def autostart_file(kind):
    return {
        "labwc": os.path.join(HOME, ".config", "labwc", "autostart"),
        "wayfire": os.path.join(HOME, ".config", "wayfire.ini"),
        "x11": os.path.join(HOME, ".config", "lxsession", "LXDE-pi", "autostart"),
    }[kind]


def kiosk_line(kind):
    command = f'bash "{KIOSK_SCRIPT}"'
    if kind == "labwc":
        return f"{command} &  # {MARKER} kiosk"
    if kind == "wayfire":
        return f"highlight_kiosk = {command}"
    # LXDE's autostart has no comments after a command; the variable marks the line as this app's instead
    return f"@env HIGHLIGHT_KIOSK=1 {command}"


def _is_kiosk_line(line):
    """This app's line, wherever the folder is (the path itself may not say 'highlight')."""
    lower = line.lower()
    return "kiosk.sh" in line and ("highlight_kiosk" in lower or f"# {MARKER} kiosk".lower() in lower)


def _read(path):
    if not os.path.isfile(path):
        return None
    with open(path, encoding="utf-8") as f:
        return f.read().splitlines()


def _write(path, lines):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(lines) + "\n")


def kiosk_installed():
    kind = desktop()
    lines = _read(autostart_file(kind)) if kind else None
    return bool(lines and any(_is_kiosk_line(line) for line in lines))


# --- Restarting the kiosk, so an update doesn't need the Pi restarted ---------------------------------------------
# The desktop runs kiosk.sh once, at login, so a new kiosk.sh would wait for a restart. The app runs as the same user
# as the desktop, so it can start kiosk.sh again itself, in the desktop's session, without root. It goes through the
# user's systemd (systemd-run --user): started from the service, it would be stopped with the service's restart.

# bash running kiosk.sh, as the autostart line and restart_kiosk start it; not some other command that names it
_KIOSK_PROCESS = r"^(\S*/)?bash .*kiosk\.sh$"


def _kiosk_pids():
    if os.name == "nt" or not shutil.which("pgrep"):
        return []
    result = subprocess.run(["pgrep", "-f", _KIOSK_PROCESS], capture_output=True, text=True)
    return [int(pid) for pid in result.stdout.split()]


def _started(pid):
    """When a process started (seconds since 1970), from /proc: the boot time plus its start in clock ticks."""
    try:
        with open("/proc/stat", encoding="utf-8") as f:
            boot = next(int(line.split()[1]) for line in f if line.startswith("btime "))
        with open(f"/proc/{pid}/stat", encoding="utf-8") as f:
            ticks = int(f.read().rsplit(")", 1)[1].split()[19])  # field 22; the name before ")" may hold spaces
        return boot + ticks / os.sysconf("SC_CLK_TCK")
    except (OSError, ValueError, IndexError, StopIteration):
        return None


def kiosk_outdated():
    """A kiosk.sh is running that started before kiosk.sh last changed (an update brought a new one)."""
    try:
        changed = os.path.getmtime(KIOSK_SCRIPT)
    except OSError:
        return False
    return any((_started(pid) or changed) < changed for pid in _kiosk_pids())


def _session_env():
    """What a program needs to show on the desktop this user is logged in to, or None when there's none."""
    runtime = f"/run/user/{os.getuid()}"
    env = {**os.environ, "XDG_RUNTIME_DIR": runtime, "DBUS_SESSION_BUS_ADDRESS": f"unix:path={runtime}/bus"}
    waylands = sorted(name for name in (os.listdir(runtime) if os.path.isdir(runtime) else [])
                      if re.fullmatch(r"wayland-\d+", name))
    if waylands:
        return {**env, "WAYLAND_DISPLAY": waylands[0]}
    if os.path.exists("/tmp/.X11-unix/X0"):
        return {**env, "DISPLAY": ":0"}
    return None


def restart_kiosk():
    """Starts kiosk.sh again in the desktop's session. True when it did."""
    env = _session_env()
    if env is None or not shutil.which("systemd-run"):
        return False
    subprocess.run(["pkill", "-f", _KIOSK_PROCESS], capture_output=True)
    subprocess.run(["pkill", "-x", "chromium"], capture_output=True)
    subprocess.run(["pkill", "-x", "chromium-browse"], capture_output=True)  # chromium-browser, cut to 15 letters
    time.sleep(2)
    keep = [f"--setenv={key}={env[key]}" for key in ("WAYLAND_DISPLAY", "DISPLAY", "XDG_RUNTIME_DIR",
                                                      "DBUS_SESSION_BUS_ADDRESS") if key in env]
    result = subprocess.run(["systemd-run", "--user", "--collect", "--quiet", *keep, "bash", KIOSK_SCRIPT],
                            env=env, capture_output=True, text=True)
    return result.returncode == 0


def restart_browser():
    """Closes Chromium; a running kiosk.sh opens it again (it then sees a new font). True when there was a kiosk."""
    if not _kiosk_pids():
        return False
    subprocess.run(["pkill", "-x", "chromium"], capture_output=True)
    subprocess.run(["pkill", "-x", "chromium-browse"], capture_output=True)
    return True


def add_kiosk(kind):
    path = autostart_file(kind)
    lines = _read(path)
    if lines is None:
        # A user's LXDE autostart replaces the system one, so it starts as a copy (the panel, the desktop).
        # labwc on Raspberry Pi OS runs the user's file as well as the system one, so it can start empty
        lines = (_read("/etc/xdg/lxsession/LXDE-pi/autostart") or []) if kind == "x11" else []
    lines = [line for line in lines if not _is_kiosk_line(line)]
    if kind == "wayfire":
        if "[autostart]" not in [line.strip() for line in lines]:
            lines += ["", "[autostart]"]
        at = [line.strip() for line in lines].index("[autostart]")
        lines.insert(at + 1, kiosk_line(kind))
    else:
        lines.append(kiosk_line(kind))
    _write(path, lines)
    return path


def remove_kiosk():
    kind = desktop()
    if not kind:
        return False
    path = autostart_file(kind)
    lines = _read(path)
    if kind == "labwc" and remove_kiosk_window():
        reload_labwc()
    if not lines or not any(_is_kiosk_line(line) for line in lines):
        return False
    _write(path, [line for line in lines if not _is_kiosk_line(line)])
    return True


_MOUSE_EMULATION = re.compile(r'(mouseEmulation\s*=\s*["\'])yes(["\'])', re.IGNORECASE)


def touch_scrolls(path=None):
    """labwc can hand a touchscreen to apps as a mouse (mouseEmulation="yes" on its <touch> line, which Raspberry Pi
    OS's screen settings write). In the calendar a drag then selects text instead of scrolling. Turns that off in the
    user's rc.xml (a copy is kept as rc.xml.bak). True when something changed: it applies from the next login."""
    path = path or os.path.join(HOME, ".config", "labwc", "rc.xml")
    lines = _read(path)
    if not lines:
        return False
    fixed = [_MOUSE_EMULATION.sub(r"\1no\2", line) if "<touch" in line else line for line in lines]
    if fixed == lines:
        return False
    shutil.copyfile(path, path + ".bak")
    _write(path, fixed)
    return True


# labwc draws a full-screen window over its "top" layer, which is where the on-screen keyboard (squeekboard) goes:
# with Chromium's --kiosk the keyboard opens behind the calendar. So on labwc kiosk.sh opens the calendar as an app
# window (--app) instead, and this rule makes that window fill the screen with no title bar. Chromium names an --app
# window after its address (chrome-localhost__-Default), so other Chromium windows keep theirs.
_RULE_START = f"<!-- {MARKER} kiosk: the calendar's window fills the screen, under the on-screen keyboard -->"
_RULE_END = f"<!-- end of {MARKER} kiosk -->"
_RULE = [
    '\t\t<windowRule identifier="chrome-localhost_*">',
    '\t\t\t<action name="SetDecorations" decorations="none" forceSSD="yes"/>',
    '\t\t\t<action name="Maximize"/>',
    '\t\t</windowRule>',
]


def _labwc_rc():
    return os.path.join(HOME, ".config", "labwc", "rc.xml")


def _without_rule(lines):
    out, inside = [], False
    for line in lines:
        if _RULE_START in line:
            inside = True
        elif inside and _RULE_END in line:
            inside = False
        elif not inside:
            out.append(line)
    return out


def kiosk_window(path=None):
    """Puts the kiosk's window rule in labwc's rc.xml (Raspberry Pi OS starts labwc with -m, so a user rc.xml adds to
    the system one). True when something changed."""
    path = path or _labwc_rc()
    lines = _read(path)
    if lines is None:
        lines = ['<?xml version="1.0"?>', '<openbox_config xmlns="http://openbox.org/3.4/rc">', "</openbox_config>"]
    base = _without_rule(lines)
    stripped = [line.strip() for line in base]
    if "<windowRules>" in stripped:
        at = stripped.index("<windowRules>") + 1
        block = ["\t\t" + _RULE_START] + _RULE + ["\t\t" + _RULE_END]
    elif "</openbox_config>" in stripped:
        at = len(stripped) - 1 - stripped[::-1].index("</openbox_config>")
        block = ["\t" + _RULE_START, "\t<windowRules>"] + _RULE + ["\t</windowRules>", "\t" + _RULE_END]
    else:
        return False  # not a file this can safely change
    fixed = base[:at] + block + base[at:]
    if fixed == lines:
        return False
    if os.path.isfile(path) and not os.path.exists(path + ".bak"):
        shutil.copyfile(path, path + ".bak")
    _write(path, fixed)
    return True


def remove_kiosk_window(path=None):
    path = path or _labwc_rc()
    lines = _read(path)
    if not lines or not any(_RULE_START in line for line in lines):
        return False
    _write(path, _without_rule(lines))
    return True


def reload_labwc():
    """labwc reads rc.xml again on SIGHUP, so the rule applies without logging out."""
    if shutil.which("pkill"):
        subprocess.run(["pkill", "-HUP", "-x", "labwc"], capture_output=True)


EMOJI_FONT = "fonts-noto-color-emoji"


def has_emoji_font():
    """Whether a font with color emoji is installed. Debian 13 (Raspberry Pi OS trixie) has none by default, and the
    calendar's icons (chore, list and reward emoji) then show as empty boxes. True when it can't be checked."""
    if not shutil.which("fc-list"):
        return True
    # An emoji font says so with the emoji "language" (und-zsye). Asking for a font with 😀 isn't enough: DejaVu Sans
    # has the smileys, in black and white, but not most other emoji
    result = subprocess.run(["fc-list", ":lang=und-zsye", "family"], capture_output=True, text=True)
    if result.returncode != 0 or result.stdout.strip():
        return True
    families = subprocess.run(["fc-list", ":", "family"], capture_output=True, text=True).stdout
    return "emoji" in families.lower()


def emoji_font(interactive):
    if has_emoji_font():
        return
    if sudo(["apt-get", "install", "-y", EMOJI_FONT], interactive):
        if restart_browser():
            say("  [ok] Installed the emoji font, so the calendar's emoji icons show (the kiosk reopened to use it)")
        else:
            say("  [ok] Installed the emoji font, so the calendar's emoji icons show")
    else:
        say(f"  [!!] The calendar's emoji icons need a font: sudo apt install {EMOJI_FONT}, then restart the Pi")


def _touch(kind):
    if kind != "labwc":
        return
    if touch_scrolls():
        restart_needed("the touchscreen setting")
        say("  [ok] The touchscreen scrolls by dragging (it no longer acts as a mouse); restart the Pi to apply")
    if kiosk_window():
        reload_labwc()
        say("  [ok] The on-screen keyboard can show over the calendar (restart the Pi if it doesn't yet)")


def setup_kiosk(interactive, wanted=None):
    """Adds the kiosk to the desktop's autostart. wanted: True/False from --kiosk/--no-kiosk, None to ask."""
    if os.name == "nt" or wanted is False:
        return
    kind = desktop()
    if not kind:
        if wanted:
            say("  [!!] No desktop found (Raspberry Pi OS Lite?), so there's nothing to show the calendar on. "
                "Use Raspberry Pi OS with desktop.")
        return
    already = kiosk_installed()
    if already:
        add_kiosk(kind)  # brings the line up to date, e.g. after the folder moved
        say("  [ok] The kiosk is set up: the calendar opens full-screen when the desktop starts")
        _touch(kind)
        emoji_font(interactive)
        if kiosk_outdated():
            if restart_kiosk():
                say("  [ok] Started the kiosk again, so the screen runs the new kiosk.sh")
            else:
                restart_needed("the kiosk")
                say("  [--] The screen runs the new kiosk.sh from the next restart")
        return
    if wanted is None and not (interactive and ask("Show the calendar full-screen on this computer's screen "
                                                   "when it starts (kiosk)?")):
        if interactive:
            say("  [--] No kiosk. Run install.py --kiosk to add it later.")
        return
    if not (shutil.which("chromium") or shutil.which("chromium-browser")):
        say("  [..] installing Chromium")
        if not (sudo(["apt-get", "install", "-y", "chromium"], interactive)
                or sudo(["apt-get", "install", "-y", "chromium-browser"], interactive)):
            say("  [!!] Couldn't install Chromium: sudo apt install chromium, then run install.py --kiosk")
            return
    path = add_kiosk(kind)
    say(f"  [ok] The calendar opens full-screen when the desktop starts ({path})")
    _touch(kind)
    emoji_font(interactive)
    if shutil.which("raspi-config"):
        # 1 turns blanking off: the wall display stays on (its own Sleep screen dims it instead)
        if sudo(["raspi-config", "nonint", "do_blanking", "1"], interactive):
            say("  [ok] Screen blanking is off")
        if kind == "labwc":
            # S2: the on-screen keyboard shows when a touchscreen is connected (kiosk.sh lets Chromium use it)
            if sudo(["raspi-config", "nonint", "do_squeekboard", "S2"], interactive):
                say("  [ok] The on-screen keyboard shows on a touchscreen")
    say("  [..] Restart the Pi to see it:  sudo reboot")

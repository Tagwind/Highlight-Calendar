"""The Pi's service and kiosk (system_setup.py, run by install.py): the kiosk line goes into the right desktop's
autostart once, keeps what else is there and can be taken out again; the service is written only when it is new or
changed, a hand-made one is left alone unless replacing it is agreed to, and an existing one is always restarted so
an update runs. sudo and the files under /etc are stood in for, so this runs anywhere."""
import os
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # VanillaJs
sys.path.insert(0, ROOT)
import system_setup as ss  # noqa: E402

# --- the kiosk line ----------------------------------------------------------------------------------------------
home = tempfile.mkdtemp()
ss.HOME = home
for kind in ("labwc", "wayfire", "x11"):
    ss.desktop = lambda kind=kind: kind
    path = ss.autostart_file(kind)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    before = {"labwc": ["swayidle -w timeout 600 'wlopm --off \\*' &"],
              "wayfire": ["[core]", "plugins = autostart", "", "[autostart]", "panel = wfrespawn wf-panel-pi"],
              "x11": ["@lxpanel --profile LXDE-pi", "@pcmanfm --desktop --profile LXDE-pi"]}[kind]
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(before) + "\n")
    assert not ss.kiosk_installed()
    ss.add_kiosk(kind)
    ss.add_kiosk(kind)  # a second install doesn't add it twice
    lines = open(path, encoding="utf-8").read().splitlines()
    assert sum("kiosk.sh" in line for line in lines) == 1, (kind, lines)
    assert all(line in lines for line in before), (kind, lines)  # nothing else is lost
    assert ss.kiosk_installed()
    if kind == "wayfire":
        # under [autostart], not after another section
        assert lines.index("[autostart]") < next(i for i, line in enumerate(lines) if "kiosk.sh" in line)
    assert ss.remove_kiosk() and not ss.kiosk_installed()
    assert open(path, encoding="utf-8").read().splitlines() == before
    assert not ss.remove_kiosk()
print("1 ok: the kiosk goes into labwc's, Wayfire's or LXDE's autostart once, and comes out again")

# A new labwc autostart is made when there is none
ss.desktop = lambda: "labwc"
os.remove(ss.autostart_file("labwc"))
ss.add_kiosk("labwc")
assert ss.kiosk_installed()
print("2 ok: an autostart file is made when there isn't one")

# --- the service -------------------------------------------------------------------------------------------------
etc = tempfile.mkdtemp()
ss.UNIT_PATH = os.path.join(etc, "highlight.service")
ss.has_systemd = lambda: True
ss.say = lambda text="": None
calls = []


def fake_sudo(args, interactive, text=None):
    calls.append(args)
    if args[0] == "tee":
        with open(args[1], "w", encoding="utf-8") as f:
            f.write(text)
    return True


ss.sudo = fake_sudo
answers = []
ss.ask = lambda question, default=True: answers.pop(0)

# Run by deploy.sh (no terminal) on a Pi without the service: nothing is set up
ss.setup_service(interactive=False)
assert calls == [] and not os.path.exists(ss.UNIT_PATH)

# In a terminal, saying no: nothing either
answers[:] = [False]
ss.setup_service(interactive=True)
assert calls == [] and not os.path.exists(ss.UNIT_PATH)

# Saying yes: written, enabled and started
answers[:] = [True]
ss.setup_service(interactive=True)
assert [c[:2] for c in calls] == [["tee", ss.UNIT_PATH], ["systemctl", "daemon-reload"],
                                  ["systemctl", "enable"], ["systemctl", "restart"]], calls
unit = open(ss.UNIT_PATH, encoding="utf-8").read()
assert f"WorkingDirectory={ss.HERE}" in unit and "venv/bin/gunicorn -c gunicorn.conf.py app:app" in unit
assert unit.splitlines()[0].startswith(f"# {ss.MARKER}")

# Run again unchanged (an update from deploy.sh): only restarted
calls.clear()
ss.setup_service(interactive=False)
assert calls == [["systemctl", "restart", "highlight"]], calls

# A hand-made service: left alone without a terminal, but still restarted
with open(ss.UNIT_PATH, "w", encoding="utf-8") as f:
    f.write("[Unit]\nDescription=my calendar\n")
calls.clear()
ss.setup_service(interactive=False)
assert calls == [["systemctl", "restart", "highlight"]], calls
assert "my calendar" in open(ss.UNIT_PATH, encoding="utf-8").read()

# ...and replaced in a terminal when agreed to
answers[:] = [True]
calls.clear()
ss.setup_service(interactive=True)
assert calls[0][0] == "tee" and ss.MARKER in open(ss.UNIT_PATH, encoding="utf-8").read()

# --no-service leaves it be, and doesn't restart it
calls.clear()
ss.setup_service(interactive=True, wanted=False)
assert calls == []
print("3 ok: the service is added only when agreed to, a hand-made one is kept unless replaced, and an update restarts it")

# --- labwc: the touchscreen scrolls instead of acting as a mouse -------------------------------------------------
rc = os.path.join(home, ".config", "labwc", "rc.xml")
os.makedirs(os.path.dirname(rc), exist_ok=True)
with open(rc, "w", encoding="utf-8") as f:
    f.write('<?xml version="1.0"?>\n<openbox_config>\n'
            '\t<touch deviceName="wch.cn TouchScreen (USB 1-1.2)" mapToOutput="HDMI-A-2" mouseEmulation="yes"/>\n'
            '\t<mouse><doubleClickTime>400</doubleClickTime></mouse>\n</openbox_config>\n')
assert ss.touch_scrolls() is True
text = open(rc, encoding="utf-8").read()
assert 'mouseEmulation="no"' in text and 'mapToOutput="HDMI-A-2"' in text and "<doubleClickTime>" in text, text
assert 'mouseEmulation="yes"' in open(rc + ".bak", encoding="utf-8").read()
assert ss.touch_scrolls() is False  # already done: nothing to change
os.remove(rc)
assert ss.touch_scrolls() is False  # no rc.xml of the user's: left alone
print("4 ok: labwc's touch-as-mouse is turned off in the user's rc.xml, once")

# --- the emoji font --------------------------------------------------------------------------------------------------
calls = []
ss.sudo = lambda args, interactive, text=None: calls.append(args) or True
ss.has_emoji_font = lambda: True
ss.emoji_font(False)
assert calls == []  # there already: nothing installed
ss.has_emoji_font = lambda: False
ss.emoji_font(False)
assert calls == [["apt-get", "install", "-y", "fonts-noto-color-emoji"]], calls
print("5 ok: the emoji font is installed when there isn't one")

# --- labwc: the kiosk window rule, so the on-screen keyboard shows over the calendar ---------------------------------
for f in (rc, rc + ".bak"):
    if os.path.exists(f):
        os.remove(f)
assert ss.kiosk_window() is True  # no rc.xml yet: one is made, holding just the rule
text = open(rc, encoding="utf-8").read()
assert text.count("<windowRules>") == 1 and 'identifier="chrome-localhost_*"' in text and "</openbox_config>" in text
assert ss.kiosk_window() is False  # already there: nothing to change

with open(rc, "w", encoding="utf-8") as f:  # a file with rules of its own: the rule joins them
    f.write('<?xml version="1.0"?>\n<openbox_config>\n\t<windowRules>\n'
            '\t\t<windowRule identifier="foot" serverDecoration="no"/>\n\t</windowRules>\n</openbox_config>\n')
assert ss.kiosk_window() is True
text = open(rc, encoding="utf-8").read()
assert text.count("<windowRules>") == 1 and 'identifier="foot"' in text and "chrome-localhost_*" in text, text
assert ss.kiosk_window() is False
assert ss.remove_kiosk_window() is True
text = open(rc, encoding="utf-8").read()
assert "chrome-localhost" not in text and ss.MARKER not in text and 'identifier="foot"' in text, text
assert ss.remove_kiosk_window() is False
print("6 ok: the kiosk's labwc window rule is added once, beside the user's own rules, and removed again")

# --- what waits for a restart of the Pi ---------------------------------------------------------------------------
boot = ["boot-1"]
ss._boot_id = lambda: boot[0]
ss.RESTART_FLAG = os.path.join(home, ".restart-needed")
assert ss.pending_restart() is None
ss.restart_needed("the emoji font")
ss.restart_needed("the kiosk")
ss.restart_needed("the kiosk")
assert ss.pending_restart() == ["the emoji font", "the kiosk"], ss.pending_restart()
boot[0] = "boot-2"  # the Pi restarted: done
assert ss.pending_restart() is None and not os.path.exists(ss.RESTART_FLAG)
assert 'subject.user == "' in ss.reboot_rule_text() and "login1.reboot" in ss.reboot_rule_text()
print("7 ok: a restart is noted once per reason, and is done once the Pi has restarted")

# --- the restart permission comes with the service, without a question ------------------------------------------------
ss.POLKIT_RULE = os.path.join(etc, "polkit-1", "rules.d", "50-highlight-calendar.rules")
os.makedirs(os.path.dirname(ss.POLKIT_RULE), exist_ok=True)
with open(ss.UNIT_PATH, "w", encoding="utf-8") as f:
    f.write("# Highlight Calendar" + chr(10))
ss.can_reboot = lambda: False
calls = []
ss.sudo = lambda args, interactive, text=None: calls.append(args) or True
ss.ask = lambda question, default=True: (_ for _ in ()).throw(AssertionError("asked: " + question))
ss.setup_reboot(interactive=True)
assert calls == [["tee", ss.POLKIT_RULE]], calls  # no question
calls.clear()
ss.setup_reboot(interactive=True, wanted=False)  # --no-auto-restart
ss.setup_reboot(interactive=False)  # an update: no terminal for the password, so it only says how
assert calls == [], calls
ss.can_reboot = lambda: True
ss.setup_reboot(interactive=True)  # already allowed
assert calls == [], calls
print("8 ok: the restart permission is added with the service without asking, unless --no-auto-restart")

# --- the system log is kept across restarts: added in a terminal, left alone by updates -----------------------------
ss.JOURNAL_CONF = os.path.join(etc, "systemd", "journald.conf.d", "60-highlight-calendar.conf")
ss.has_systemd = lambda: True
calls.clear()
ss.setup_logs(interactive=False)  # an update: sudo would need the password
ss.setup_logs(interactive=True, wanted=False)  # --no-keep-logs
assert calls == [], calls
ss.setup_logs(interactive=True)
assert [c[0] for c in calls] == ["mkdir", "tee", "systemctl"] and calls[1] == ["tee", ss.JOURNAL_CONF], calls
os.makedirs(os.path.dirname(ss.JOURNAL_CONF), exist_ok=True)
with open(ss.JOURNAL_CONF, "w", encoding="utf-8") as f:
    f.write(ss.journal_conf_text())
calls.clear()
ss.setup_logs(interactive=True)  # already there
assert calls == [], calls
assert "Storage=persistent" in ss.journal_conf_text() and "SystemMaxUse=" in ss.journal_conf_text()
print("8b ok: the system log is kept on the SD card by an install in a terminal, not by updates")

# --- the end of an install shows the calendar: a restart when one is waiting, else the kiosk started now -------------
events = []
ss.kiosk_installed = lambda: True
ss.RESTART_COUNTDOWN = 2
real_sleep = ss.time.sleep
ss.time.sleep = lambda seconds: events.append("tick")
ss.reboot_now = lambda: events.append("reboot") or True
ss.restart_kiosk = lambda: events.append("kiosk") or True
ss._kiosk_pids = lambda: []
boot[0] = "boot-3"
ss.restart_needed("the touchscreen setting")
ss.finish_on_screen(interactive=False)  # an update: the updater restarts things itself
assert events == [], events
ss.finish_on_screen(interactive=True)  # a new Pi: counts down, then restarts
assert events == ["tick", "tick", "reboot"], events

events.clear()


def stopped(seconds):
    raise KeyboardInterrupt


ss.time.sleep = stopped
ss.finish_on_screen(interactive=True)  # Ctrl+C: no restart
assert events == [], events

ss.clear_restart()
ss.finish_on_screen(interactive=True)  # nothing waits for a restart: the calendar starts on screen now
assert events == ["kiosk"], events
events.clear()
ss._kiosk_pids = lambda: [1234]
ss.finish_on_screen(interactive=True)  # already on screen
ss.kiosk_installed = lambda: False
ss._kiosk_pids = lambda: []
ss.finish_on_screen(interactive=True)  # no kiosk wanted
assert events == [], events
ss.time.sleep = real_sleep
print("9 ok: an install at the Pi ends with the calendar on screen: a counted-down restart (Ctrl+C stops it) or the kiosk")

print("ALL PASSED")

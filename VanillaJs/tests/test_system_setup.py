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

print("ALL PASSED")

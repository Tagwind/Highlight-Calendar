"""Updates (blueprints/updates.py), against throwaway git repositories: a bare one stands in for GitHub, a clone of
it for the Pi's copy. Checking finds new commits and their VERSION, notifies once per commit, and takes it back;
installing pulls, runs install.py and restarts, or undoes the pull when install.py fails; and the reasons an update
can't be checked or installed here."""
import os
import subprocess
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # VanillaJs
sys.path.insert(0, ROOT)
tmp = tempfile.mkdtemp()
os.environ["CALENDAR_DB_PATH"] = os.path.join(tmp, "test.db")
os.environ["FLASK_SECRET_KEY"] = "test"
from cryptography.fernet import Fernet  # noqa: E402
os.environ["TOKEN_ENCRYPTION_KEY"] = Fernet.generate_key().decode()
for name, value in (("GIT_AUTHOR_NAME", "Test"), ("GIT_AUTHOR_EMAIL", "test@example.com"),
                    ("GIT_COMMITTER_NAME", "Test"), ("GIT_COMMITTER_EMAIL", "test@example.com")):
    os.environ[name] = value

import app as appmod  # noqa: E402
from blueprints import updates  # noqa: E402
from db import get_db  # noqa: E402

c = appmod.app.test_client()


def git(cwd, *args):
    result = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True)
    assert result.returncode == 0, (args, result.stderr)
    return result.stdout.strip()


def write(folder, name, text):
    with open(os.path.join(folder, name), "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def use_copy(folder):
    """Points the module at this folder, as if the app ran from it."""
    updates.APP_DIR = folder
    updates.VERSION_FILE = os.path.join(folder, "VERSION")
    updates.LOG_FILE = os.path.join(folder, "update.log")
    updates._running.clear()


def notifications():
    db = get_db()
    try:
        return {row["key"]: row["id"] for row in db.execute("SELECT id, key FROM notifications")}
    finally:
        db.close()


def release(version, install_exit=0, message="A change"):
    """Pushes a new commit to 'GitHub' from the developer's clone."""
    write(dev, "VERSION", f"{version}\n")
    write(dev, "install.py", f"import sys\nprint('installing {version}')\nsys.exit({install_exit})\n")
    git(dev, "commit", "-qam", message)
    git(dev, "push", "-q")


# --- a copy that isn't a git checkout (sent by deploy.sh) ---------------------------------------------------------
plain = os.path.join(tmp, "plain")
os.makedirs(plain)
write(plain, "VERSION", "1.0.0\n")
use_copy(plain)
s = c.get("/api/system/update").get_json()
assert s["version"] == "1.0.0" and s["commit"] is None and s["available"] is None, s
assert "git clone" in s["check_problem"] and s["install_problem"] == s["check_problem"], s
r = c.post("/api/system/update/check")
assert r.status_code == 409 and "git clone" in r.get_json()["error"], r.get_json()
assert c.get("/api/system/version").get_json()["version"] == "1.0.0"
print("1 ok: a copied install says why it can't check, and still knows its version")

# --- a clone that is up to date --------------------------------------------------------------------------------
github = os.path.join(tmp, "github.git")
dev = os.path.join(tmp, "dev")
pi = os.path.join(tmp, "pi")
git(tmp, "init", "-q", "--bare", "-b", "main", github)
git(tmp, "clone", "-q", github, dev)
git(dev, "checkout", "-q", "-b", "main")
write(dev, "VERSION", "1.0.0\n")
write(dev, "install.py", "print('installing 1.0.0')\n")
write(dev, ".gitignore", "update.log\n")
git(dev, "add", ".")
git(dev, "commit", "-qm", "First")
git(dev, "push", "-q", "-u", "origin", "main")
git(tmp, "clone", "-q", github, pi)
use_copy(pi)

s = c.get("/api/system/update").get_json()
assert s["check_problem"] is None and s["commit"] == git(pi, "rev-parse", "--short", "HEAD"), s
assert "highlight service" in s["install_problem"], s  # not run by systemd here
r = c.post("/api/system/update/check")
assert r.status_code == 200, r.get_json()
s = r.get_json()
assert s["available"] is None and s["checked_at"] and s["check_error"] is None and s["state"] == "idle", s
assert updates.NOTIFICATION_KEY not in notifications()
print("2 ok: an up-to-date clone checks and finds nothing")

# --- a new release: found once, notified once ----------------------------------------------------------------------
release("1.1.0", message="Add the thing")
assert c.get("/api/system/update").get_json()["available"] is None  # not fetched yet
s = c.post("/api/system/update/check").get_json()
assert s["available"]["version"] == "1.1.0" and s["available"]["count"] == 1, s
assert s["available"]["changes"] == ["Add the thing"], s
first = notifications()[updates.NOTIFICATION_KEY]
db = get_db()
title = db.execute("SELECT title, action_type FROM notifications WHERE id=?", (first,)).fetchone()
db.close()
assert title["title"] == "Version 1.1.0 is available" and title["action_type"] == "open-updates", dict(title)
c.post("/api/system/update/check")
assert notifications()[updates.NOTIFICATION_KEY] == first  # the same commit isn't announced again
c.delete(f"/api/notifications/{first}")
c.post("/api/system/update/check")
assert updates.NOTIFICATION_KEY not in notifications()  # dismissed stays dismissed
print("3 ok: a new release is found with its version and changes, and notified once")

# --- what stops an install ---------------------------------------------------------------------------------------
r = c.post("/api/system/update/install")
assert r.status_code == 409 and "highlight service" in r.get_json()["error"]
updates.under_service = lambda: True
assert updates.install_problem() is None
write(pi, "VERSION", "9.9.9\n")  # changed by hand
assert "changed by hand" in updates.install_problem()
git(pi, "checkout", "-q", "--", "VERSION")
assert updates.install_problem() is None
print("4 ok: an install needs the service and no files changed by hand")

# --- installing: pull, install.py, restart -------------------------------------------------------------------------
restarts = []
updates._restart = lambda: restarts.append(True)


def install_and_wait():
    r = c.post("/api/system/update/install")
    assert r.status_code == 202 and r.get_json()["state"] == "installing", r.get_json()
    for _ in range(200):
        if not updates._busy.locked():
            return
        time.sleep(0.05)
    raise AssertionError("the install didn't finish")


install_and_wait()
assert restarts and updates._state["state"] == "restarting", updates._state
with open(os.path.join(pi, "VERSION")) as f:
    assert f.read().strip() == "1.1.0"
with open(os.path.join(pi, "update.log")) as f:
    assert "installing 1.1.0" in f.read()
assert updates.available() is None and updates.NOTIFICATION_KEY not in notifications()
assert c.get("/api/system/version").get_json()["version"] == "1.0.0"  # the running code: the old, until restarted
print("5 ok: installing pulls, runs install.py and restarts")

# --- an install.py that fails: back to the version that worked ------------------------------------------------------
use_copy(pi)
before = git(pi, "rev-parse", "HEAD")
release("1.2.0", install_exit=1)
c.post("/api/system/update/check")
restarts.clear()
install_and_wait()
assert not restarts and updates._state["state"] == "failed", updates._state
assert "stays on the version" in updates._state["error"]
assert git(pi, "rev-parse", "HEAD") == before
assert updates.FAILED_KEY in notifications()
assert c.get("/api/system/update").get_json()["available"]["version"] == "1.2.0"  # still offered
print("6 ok: a failed install.py undoes the pull and says so")

# --- an update with something that waits for the Pi to restart (install.py noted it) -------------------------------
import system_setup  # noqa: E402

boot = ["boot-1"]
system_setup._boot_id = lambda: boot[0]
system_setup.RESTART_FLAG = os.path.join(tmp, ".restart-needed")
reboots = []
updates._reboot = lambda: reboots.append(True) or True


def release_needing_restart(version):
    release(version)
    c.post("/api/system/update/check")
    system_setup.restart_needed("the touchscreen setting")  # as install.py does, while installing


# allowed to: the Pi is restarted instead of only the service
system_setup.can_reboot = lambda: True
release_needing_restart("1.3.0")
restarts.clear()
install_and_wait()
assert reboots and not restarts and updates._state["state"] == "rebooting", updates._state
with open(os.path.join(pi, "update.log")) as f:
    assert "once the Pi restarts: the touchscreen setting" in f.read()

# not allowed: the service restarts, and the notifications ask for a restart until the Pi has had one
system_setup.clear_restart()
system_setup.can_reboot = lambda: False
release_needing_restart("1.4.0")
reboots.clear()
restarts.clear()
install_and_wait()
assert restarts and not reboots and updates._state["state"] == "restarting", updates._state
assert updates.RESTART_KEY in notifications()
updates.restart_done()
assert updates.RESTART_KEY in notifications()  # same boot: still waiting
boot[0] = "boot-2"
updates.restart_done()
assert updates.RESTART_KEY not in notifications() and system_setup.pending_restart() is None

# nothing waiting: only the service restarts
system_setup.can_reboot = lambda: True
release("1.5.0")
c.post("/api/system/update/check")
reboots.clear()
restarts.clear()
install_and_wait()
assert restarts and not reboots, (restarts, reboots)
print("7 ok: an update that needs a restart restarts the Pi when it may, and asks for one when it may not")

# --- Settings says whether the Pi restarts itself, and how to let it -----------------------------------------------
system_setup.can_reboot = lambda: False
s = c.get("/api/system/update").get_json()
assert s["auto_restart"] is False and s["auto_restart_fix"].endswith("./install.sh"), s
assert "@" in s["ssh_login"] and s["ssh_login"].endswith(".local"), s
system_setup.can_reboot = lambda: True
assert c.get("/api/system/update").get_json()["auto_restart"] is True
updates.under_service = lambda: False
assert c.get("/api/system/update").get_json()["auto_restart"] is None
# The Settings switch: off, an update that needs a restart asks for it instead of restarting the Pi
updates.under_service = lambda: True
assert c.get("/api/system/update").get_json()["auto_restart_on"] is True
assert c.put("/api/system/update/auto-restart", json={"on": "no"}).status_code == 400
assert c.put("/api/system/update/auto-restart", json={"on": False}).get_json()["auto_restart_on"] is False
system_setup.clear_restart()
boot[0] = "boot-3"
release_needing_restart("1.6.0")
reboots.clear()
restarts.clear()
install_and_wait()
assert restarts and not reboots, (restarts, reboots)
assert updates.RESTART_KEY in notifications()
with open(os.path.join(pi, "update.log")) as f:
    assert "switched off in Settings" in f.read()
assert c.put("/api/system/update/auto-restart", json={"on": True}).get_json()["auto_restart_on"] is True
print("8 ok: the status says whether the Pi restarts itself, with the command and ssh login to turn it on")

print("\nALL PASSED")

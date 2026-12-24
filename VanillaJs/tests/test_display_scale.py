"""Wall screen size: 100% to begin with; a new size is saved and closes the wall display's browser (kiosk.sh opens
it again at that size), the same size again doesn't, and a size that isn't offered is refused without changing
anything."""
import os
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # VanillaJs
sys.path.insert(0, ROOT)
tmp = tempfile.mkdtemp()
os.environ["CALENDAR_DB_PATH"] = os.path.join(tmp, "test.db")
os.environ["FLASK_SECRET_KEY"] = "test"
from cryptography.fernet import Fernet  # noqa: E402
os.environ.setdefault("TOKEN_ENCRYPTION_KEY", Fernet.generate_key().decode())

import app as appmod  # noqa: E402
import system_setup  # noqa: E402

restarts = []
system_setup.restart_browser = lambda: restarts.append(1) or True
system_setup.kiosk_installed = lambda: True

c = appmod.app.test_client()
URL = "/api/settings/display"

# 100% to begin with, and the sizes on offer
r = c.get(URL).get_json()
assert r == {"scale": 100, "scales": [100, 110, 125, 150], "wall_screen": True}, r

# A new size is saved and the wall display's browser reopens
r = c.patch(URL, json={"scale": 125})
assert r.status_code == 200, r.get_json()
assert r.get_json()["scale"] == 125 and r.get_json()["restarted"] is True
assert len(restarts) == 1
assert c.get(URL).get_json()["scale"] == 125

# The same size again: nothing to reopen
r = c.patch(URL, json={"scale": 125})
assert r.get_json()["restarted"] is False and len(restarts) == 1

# Sizes that aren't offered, and values that aren't sizes, are refused and change nothing
for bad in (120, 0, "125", True, None, 1.25):
    r = c.patch(URL, json={"scale": bad})
    assert r.status_code == 400, (bad, r.get_json())
r = c.patch(URL, json={})
assert r.status_code == 400
assert c.get(URL).get_json()["scale"] == 125 and len(restarts) == 1

# No wall display (a PC running the calendar): the setting says so
system_setup.kiosk_installed = lambda: False
assert c.get(URL).get_json()["wall_screen"] is False

print("ALL PASSED")

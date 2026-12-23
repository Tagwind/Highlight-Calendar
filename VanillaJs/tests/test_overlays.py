"""Holiday overlay switches: all on to begin with; each one and all of them switch off and on again, only what is
sent changes, and a wrong name or value is refused without changing anything."""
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

c = appmod.app.test_client()
URL = "/api/settings/overlays"
NAMES = ("new_year", "valentines", "st_patricks", "easter", "july_4", "halloween", "thanksgiving", "christmas")


def state(enabled=True, **off):
    """What the server should answer: every overlay on except those given."""
    return {"enabled": enabled, "overlays": {name: off.get(name, True) for name in NAMES}}


# All on to begin with
assert c.get(URL).get_json() == state()

# One switched off; the rest stay as they were
r = c.patch(URL, json={"overlays": {"christmas": False}})
assert r.status_code == 200, r.get_json()
assert r.get_json() == state(christmas=False)

# All of them off, keeping each one's own switch
r = c.patch(URL, json={"enabled": False})
assert r.get_json() == state(False, christmas=False)
assert c.get(URL).get_json() == r.get_json()

# Wrong names and values are refused and change nothing
for body in ({"enabled": "yes"}, {"overlays": {"diwali_typo": True}}, {"overlays": {"new_year": 1}},
             {"overlays": ["christmas"]}, {"enabled": True, "overlays": {"groundhog_day": True}}):
    r = c.patch(URL, json=body)
    assert r.status_code == 400, (body, r.get_json())
assert c.get(URL).get_json() == state(False, christmas=False)

# Each of the holidays has its own switch
r = c.patch(URL, json={"overlays": {"halloween": False, "thanksgiving": False}})
assert r.get_json() == state(False, christmas=False, halloween=False, thanksgiving=False), r.get_json()
c.patch(URL, json={"overlays": {"halloween": True, "thanksgiving": True}})

# Back on
r = c.patch(URL, json={"enabled": True, "overlays": {"christmas": True}})
assert r.get_json() == state()

print("ALL PASSED")

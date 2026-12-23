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

# All on to begin with
assert c.get(URL).get_json() == {"enabled": True, "overlays": {"christmas": True, "new_year": True}}

# One switched off; the rest stay as they were
r = c.patch(URL, json={"overlays": {"christmas": False}})
assert r.status_code == 200, r.get_json()
assert r.get_json() == {"enabled": True, "overlays": {"christmas": False, "new_year": True}}

# All of them off, keeping each one's own switch
r = c.patch(URL, json={"enabled": False})
assert r.get_json() == {"enabled": False, "overlays": {"christmas": False, "new_year": True}}
assert c.get(URL).get_json() == r.get_json()

# Wrong names and values are refused and change nothing
for body in ({"enabled": "yes"}, {"overlays": {"easter": True}}, {"overlays": {"new_year": 1}},
             {"overlays": ["christmas"]}, {"enabled": True, "overlays": {"halloween": True}}):
    r = c.patch(URL, json=body)
    assert r.status_code == 400, (body, r.get_json())
assert c.get(URL).get_json() == {"enabled": False, "overlays": {"christmas": False, "new_year": True}}

# Back on
r = c.patch(URL, json={"enabled": True, "overlays": {"christmas": True}})
assert r.get_json() == {"enabled": True, "overlays": {"christmas": True, "new_year": True}}

print("ALL PASSED")

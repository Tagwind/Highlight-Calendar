"""The slideshow from a photo share read over SMB (photo_share.py, blueprints/slideshow.py), with a fake share standing
in for smbclient: signing in, explaining what went wrong, browsing folders, picking one, the slideshow listing and
serving its photos, only from inside it, and forgetting the login. The password is kept encrypted and never sent
back."""
import json
import os
import sys
import tempfile
import types

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # VanillaJs
sys.path.insert(0, ROOT)
tmp = tempfile.mkdtemp()
os.environ["CALENDAR_DB_PATH"] = os.path.join(tmp, "test.db")
os.environ["FLASK_SECRET_KEY"] = "test"
from cryptography.fernet import Fernet  # noqa: E402
os.environ["TOKEN_ENCRYPTION_KEY"] = Fernet.generate_key().decode()

from smbprotocol import exceptions as smb  # noqa: E402

import app as appmod  # noqa: E402
import photo_share  # noqa: E402
import smb_share  # noqa: E402
from db import get_db  # noqa: E402

c = appmod.app.test_client()

# --- a fake NAS: \\nas\photos, user "frame" / "secret" ---------------------------------------------------------------
FILES = {
    "photos": {
        "Family": {
            "2024": {"beach.jpg": b"jpg-beach", "notes.txt": b"text"},
            "2025": {"snow.png": b"png-snow", "@eaDir": {"thumb.jpg": b"t"}},
            "cat.JPG": b"jpg-cat",
        },
        "Work": {"slide.jpg": b"jpg-slide"},
        ".hidden": {"x.jpg": b"x"},
    }
}
signed_in = {}


def fail(kind):
    """One of smbprotocol's errors, as a server's answer would raise it (without a real answer to read)."""
    error = type(kind.__name__, (kind,), {"__str__": lambda self: kind.__name__})
    return Exception.__new__(error)  # past smbprotocol's own __new__/__init__, which read the server's answer


reachable = {"nas": True}


class Entry:
    def __init__(self, name, node):
        self.name, self._node = name, node

    def is_dir(self):
        return isinstance(self._node, dict)


def _node(path):
    parts = [p for p in path.replace("/", "\\").split("\\") if p]
    host, share, rest = parts[0], parts[1], parts[2:]
    if signed_in.get(host) != ("frame", "secret"):
        raise fail(smb.LogonFailure)
    if share not in FILES:
        raise fail(smb.BadNetworkName)
    node = FILES[share]
    for part in rest:
        if not isinstance(node, dict) or part not in node:
            raise fail(smb.ObjectPathNotFound)
        node = node[part]
    return node


def register_session(host, username=None, password=None, connection_timeout=None):
    if not reachable.get(host):
        raise ValueError(f"Failed to connect to '{host}:445'")
    if (username, password) != ("frame", "secret"):
        raise fail(smb.LogonFailure)
    signed_in[host] = (username, password)


class OpenFile:
    def __init__(self, data):
        self.data = data

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def read(self):
        return self.data


fake = types.SimpleNamespace(
    register_session=register_session,
    reset_connection_cache=lambda: signed_in.clear(),
    listdir=lambda path, **creds: list(_node(path)),
    scandir=lambda path, **creds: [Entry(n, v) for n, v in _node(path).items()],
    open_file=lambda path, mode="rb", **creds: OpenFile(_node(path)),
)
smb_share._smbclient = lambda: fake


def check(share="\\\\nas\\photos", user="frame", password="secret"):
    return c.post("/api/slideshow/share/check", json={"share": share, "user": user, "password": password})


# --- what goes wrong is explained ------------------------------------------------------------------------------------
for kwargs, words in (
    ({"share": "nas"}, "\\\\NAS-ADDRESS\\SHARE"),
    ({"password": "wrong"}, "didn't accept that username and password"),
    ({"share": "\\\\nas\\pictures"}, "no share called pictures"),
    ({"share": "\\\\nas\\photos\\Nope"}, "no such folder"),
    ({"share": "\\\\offline\\photos"}, "Couldn't reach offline"),
    ({"password": ""}, "password"),
):
    r = check(**kwargs)
    assert r.status_code == 400 and words in r.get_json()["error"], (kwargs, r.get_json())
assert c.get("/api/slideshow/share").get_json()["connected"] is False
print("1 ok: a wrong address, login, share or folder, and an unreachable NAS, are each explained")

# --- signing in: the login is kept, encrypted; the folders are listed -------------------------------------------------
r = check()
assert r.status_code == 200, r.get_json()
assert r.get_json() == {"host": "nas", "share": "photos", "folder": "", "folders": ["Family", "Work"]}, r.get_json()
db = get_db()
stored = db.execute("SELECT value FROM app_settings WHERE key='photo_share_password'").fetchone()["value"]
db.close()
assert "secret" not in stored
assert c.get("/api/slideshow/share/folders?share=photos&folder=Family").get_json()["folders"] == ["2024", "2025"]
assert c.get("/api/slideshow/share/folders?share=photos&folder=../x").status_code == 400
print("2 ok: signing in keeps the login with the password encrypted, and lists folders (skipping hidden ones)")

# --- picking a folder: the slideshow uses it, every photo under it, nothing else --------------------------------------
r = c.put("/api/slideshow/share", json={"share": "photos", "folder": "Family"})
s = r.get_json()
assert r.status_code == 200 and s["count"] == 3 and s["connected"] and s["folder"] == "\\\\nas\\photos\\Family", s
assert "secret" not in json.dumps(s) and "secret" not in json.dumps(c.get("/api/slideshow/share").get_json())
assert c.get("/api/settings/slideshow").get_json()["folder"] == "smb://nas/photos/Family"
listed = c.get("/api/slideshow/photos?refresh=1").get_json()
assert sorted(listed["photos"]) == ["2024/beach.jpg", "2025/snow.png", "cat.JPG"], listed
r = c.get("/api/slideshow/photo/2024/beach.jpg")
assert r.status_code == 200 and r.data == b"jpg-beach" and r.mimetype == "image/jpeg"
assert c.get("/api/slideshow/photo/2025/snow.png").mimetype == "image/png"
for bad in ("2024/notes.txt", "../Work/slide.jpg", "2024/../../Work/slide.jpg"):
    assert c.get(f"/api/slideshow/photo/{bad}").status_code == 404, bad
print("3 ok: the chosen folder's photos are listed and served from the share, and nothing outside it")

# --- the NAS goes away: the slideshow says so, without a crash ------------------------------------------------------
signed_in.clear()
photo_share.forget_sessions()
reachable["nas"] = False
r = c.get("/api/slideshow/photos?refresh=1")
assert r.status_code == 404 and "Couldn't reach nas" in r.get_json()["error"], r.get_json()
reachable["nas"] = True
assert c.get("/api/slideshow/photos?refresh=1").get_json()["count"] == 3  # and it comes back by itself
print("4 ok: a NAS that is off is explained, and the slideshow picks up again when it's back")

# --- forgetting it ----------------------------------------------------------------------------------------------------
s = c.delete("/api/slideshow/share").get_json()
assert s["connected"] is False and c.get("/api/settings/slideshow").get_json()["folder"] == ""
assert photo_share.saved_login() is None
print("5 ok: disconnecting forgets the login and stops using the share")

print("\nALL PASSED")

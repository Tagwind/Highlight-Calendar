"""Backups to a network folder written straight over SMB (smb_share.py, blueprints/backups.py), with a fake NAS standing
in for smbclient: what's accepted as a share, username and password; connecting checks the account can write there;
the login is kept with the password encrypted; a backup lands on the share whole (never under its real name while
half-written) and only the newest are kept; a NAS that's off is noticed and notified; disconnecting forgets it."""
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
import smb_share  # noqa: E402
from blueprints import backups  # noqa: E402
from db import get_db  # noqa: E402

c = appmod.app.test_client()


def refused(fn, *args):
    try:
        fn(*args)
    except smb_share.ShareError as exc:
        return str(exc)
    raise AssertionError(f"{fn.__name__}{args} was accepted")


# --- what's accepted --------------------------------------------------------------------------------------------
assert smb_share.parse_share(r"\\192.168.1.5\backups") == ("192.168.1.5", "backups")
assert smb_share.parse_share("//nas.local/backups/calendar/") == ("nas.local", "backups/calendar")
assert smb_share.parse_share("smb://NAS/Family Photos") == ("NAS", "Family Photos")
assert smb_share.parse_share(r'"\\nas\backups"') == ("nas", "backups")  # Windows' "Copy as path"
for bad in ["", "nas", r"\\nas", r"\\nas\a,b", r"\\nas\..\etc", r"\\-x\s", "\\\\nas\\s\nx", r"\\nas\s;rm"]:
    assert "\\\\NAS-ADDRESS\\SHARE" in refused(smb_share.parse_share, bad), bad
assert smb_share.parse_user("pi") == ("pi", None)
assert smb_share.parse_user(r"WORKGROUP\anna") == ("anna", "WORKGROUP")
for bad in ["", "a,b", "a\nb", r"bad domain\x", "x" * 65]:
    refused(smb_share.parse_user, bad)
assert smb_share.check_password("p,a s=s'w\"d") == "p,a s=s'w\"d"
for bad in ["", "a\nb", "x" * 300]:
    refused(smb_share.check_password, bad)
print("1 ok: shares, usernames and passwords are checked before they're used")

# --- a fake NAS: \\nas\backups\calendar; "writer" may write, "reader" may only read ---------------------------------
ACCOUNTS = {"writer": "secret", "reader": "secret"}
FILES = {"backups": {"calendar": {"notes.txt": b"theirs"}}}
reachable = {"nas": True}


def fail(kind):
    """One of smbprotocol's errors, as a server's answer would raise it (without a real answer to read)."""
    error = type(kind.__name__, (kind,), {"__str__": lambda self: kind.__name__})
    return Exception.__new__(error)


def _split(path):
    parts = [p for p in path.replace("/", "\\").split("\\") if p]
    return parts[0], parts[1], parts[2:]


def _signed_in(host, username, password):
    if not reachable.get(host):
        raise ValueError(f"Failed to connect to '{host}:445'")
    if ACCOUNTS.get(username) != password:
        raise fail(smb.LogonFailure)


def _folder(path, creds):
    host, share, rest = _split(path)
    _signed_in(host, creds.get("username"), creds.get("password"))
    if share not in FILES:
        raise fail(smb.BadNetworkName)
    node = FILES[share]
    for part in rest:
        if not isinstance(node.get(part), dict):
            raise fail(smb.ObjectPathNotFound)
        node = node[part]
    return node


def _parent(path, creds, write=False):
    if write and creds.get("username") != "writer":
        raise fail(smb.AccessDenied)
    head, _, name = path.replace("/", "\\").rpartition("\\")
    return _folder(head, creds), name


class Entry:
    def __init__(self, name, node):
        self.name, self._node = name, node

    def is_dir(self):
        return isinstance(self._node, dict)

    def stat(self):
        return types.SimpleNamespace(st_size=len(self._node), st_mtime=1_700_000_000)


class Writer:
    """A file being written: it's only on the share once it's closed."""

    def __init__(self, folder, name):
        self.folder, self.name, self.data = folder, name, b""

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.folder[self.name] = self.data
        return False

    def write(self, data):
        self.data += data
        return len(data)


def open_file(path, mode="rb", **creds):
    folder, name = _parent(path, creds, write="w" in mode)
    if "w" in mode:
        return Writer(folder, name)
    raise AssertionError("backups never read from the share")


def rename(src, dst, **creds):
    folder, name = _parent(src, creds, write=True)
    target, new = _parent(dst, creds, write=True)
    target[new] = folder.pop(name)


def remove(path, **creds):
    folder, name = _parent(path, creds, write=True)
    del folder[name]


smb_share._smbclient = lambda: types.SimpleNamespace(
    register_session=lambda host, username=None, password=None, connection_timeout=None:
        _signed_in(host, username, password),
    reset_connection_cache=lambda: None,
    listdir=lambda path, **creds: list(_folder(path, creds)),
    scandir=lambda path, **creds: [Entry(n, v) for n, v in _folder(path, creds).items()],
    open_file=open_file,
    rename=rename,
    remove=remove,
)


def connect(share="\\\\nas\\backups\\calendar", username="writer", password="secret"):
    return c.post("/api/settings/backup/network", json={"share": share, "username": username, "password": password})


def saved(key):
    db = get_db()
    try:
        row = db.execute("SELECT value FROM app_settings WHERE key=?", (key,)).fetchone()
    finally:
        db.close()
    return row["value"] if row else None


def on_share():
    return sorted(FILES["backups"]["calendar"])


# --- connecting -------------------------------------------------------------------------------------------------
for kwargs, words in (
    ({"share": "nas"}, "\\\\192.168.1.5\\backups"),
    ({"password": "wrong"}, "didn't accept that username and password"),
    ({"share": "\\\\nas\\pictures"}, "no share called pictures"),
    ({"share": "\\\\nas\\backups\\nope"}, "no such folder"),
    ({"share": "\\\\offline\\backups"}, "Couldn't reach offline"),
    ({"username": "reader"}, "isn't allowed to write"),
):
    r = connect(**kwargs)
    assert r.status_code == 400 and words in r.get_json()["error"], (kwargs, r.get_json())
assert saved(backups.FOLDER_KEY) is None and saved("backup_share_password") is None
assert on_share() == ["notes.txt"], on_share()  # the write check leaves nothing behind
print("2 ok: a wrong address or login, an unreachable NAS and a read-only account are each explained, and kept nothing")

r = connect()
assert r.status_code == 200, r.get_json()
status = r.get_json()
assert status["network"] == {"share": "\\\\nas\\backups\\calendar", "error": None}, status["network"]
assert status["folder"] == "smb://nas/backups/calendar" and not status["on_this_machine"]
assert saved("backup_share_user") == "writer" and saved("backup_share_password") not in (None, "secret")
assert "secret" not in r.get_data(as_text=True)
print("3 ok: connecting keeps the login, the password encrypted and never sent back, and uses the share")

# --- backing up -------------------------------------------------------------------------------------------------
r = c.post("/api/settings/backup/run")
assert r.status_code == 200, r.get_json()
names = [n for n in on_share() if n.startswith("calendar-")]
assert len(names) == 1 and names[0].endswith(".db"), on_share()
assert FILES["backups"]["calendar"][names[0]].startswith(b"SQLite format 3")
assert not os.path.exists(backups.UPLOAD_COPY)
assert [b["name"] for b in r.get_json()["backups"]] == names
for i in range(backups.KEEP + 2):
    FILES["backups"]["calendar"][f"calendar-20200101-0000{i:02d}.db"] = b"old"
c.post("/api/settings/backup/run")
kept = [n for n in on_share() if n.startswith("calendar-")]
assert len(kept) == backups.KEEP and "calendar-20200101-000000.db" not in kept, kept
assert "notes.txt" in on_share()  # only its own files are deleted
print("4 ok: a backup lands on the share whole, and only the newest are kept there")

reachable["nas"] = False
r = c.post("/api/settings/backup/run")
assert r.status_code == 400 and "Couldn't reach nas" in r.get_json()["error"], r.get_json()
status = c.get("/api/settings/backup").get_json()
assert "Couldn't reach nas" in status["network"]["error"] and status["last_error"]
assert "Backup failed" in [n["title"] for n in c.get("/api/notifications").get_json()]
assert not os.path.exists(backups.UPLOAD_COPY)
reachable["nas"] = True
assert c.post("/api/settings/backup/run").status_code == 200
assert "Backup failed" not in [n["title"] for n in c.get("/api/notifications").get_json()]
print("5 ok: a NAS that's off fails the backup with a notification, which goes once one works again")

# --- disconnecting ----------------------------------------------------------------------------------------------
r = c.delete("/api/settings/backup/network")
status = r.get_json()
assert r.status_code == 200 and status["folder"] == "" and status["network"]["share"] is None
assert saved("backup_share_password") is None and saved("backup_share_host") is None
assert any(n.startswith("calendar-") for n in on_share())  # the backups already there stay
print("6 ok: disconnecting forgets the login, leaves the backups there, and goes back to the default folder")

print("\nALL PASSED")

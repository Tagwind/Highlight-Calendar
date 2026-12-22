"""Network shares (a NAS or a PC's shared folder, over SMB), read and written straight from the app, without mounting.

The app talks SMB itself with smbprotocol, as the app's own user: no cifs mount, no /etc/fstab, no sudo, and nothing
to do by hand on the Pi. It works the same on a Windows PC running the backend. Two features use it, each with its own
login (an account that may read the photos needn't be one that may write the backups):

  photo_share.py          the sleep slideshow's photos (reads)
  blueprints/backups.py   the nightly backups (writes, lists and deletes its own backup files)

A feature's setting holds smb://host/share/folder, which tells it from a local folder. Its login (SavedLogin) is kept
in app_settings: the host and username as they are, the password encrypted with TOKEN_ENCRYPTION_KEY (token_crypto),
like the calendar sign-ins. It never goes back to the browser.

Everything typed is checked against strict patterns first (parse_share, parse_user, check_password), and every error
smbprotocol raises becomes a ShareError meant for people (_explain).
"""
import logging
import posixpath
import re
import shutil
import threading

logger = logging.getLogger(__name__)

PREFIX = "smb://"
CONNECT_SECONDS = 10
MAX_FOLDERS = 500

# \\host\share\optional\sub\folder: host an IP or a name; folder names without characters that would need escaping
_HOST = r"[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?"
_PART = r"[A-Za-z0-9 _.$'()&+@#!~-]{1,80}"
SHARE = re.compile(rf"^(?P<host>{_HOST})/(?P<path>{_PART}(?:/{_PART}){{0,8}})$")
USER = re.compile(r"^[A-Za-z0-9 _.@+-]{1,64}$")
DOMAIN = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")
MAX_PASSWORD = 256

_lock = threading.Lock()


class ShareError(Exception):
    """The share couldn't be used. The message is meant for people."""


# --- Checking what was typed --------------------------------------------------------------------------------------

def parse_share(raw, example="photos"):
    """'\\\\nas\\photos', '//nas/photos' or 'smb://nas/photos/Family' -> ('nas', 'photos/Family').
    Raises ShareError when it isn't a share address. example: the share name the message suggests."""
    text = (raw or "").strip().strip("\"'").replace("\\", "/")
    text = re.sub(r"^smb:", "", text, flags=re.I).lstrip("/").rstrip("/")
    text = re.sub(r"/{2,}", "/", text)
    match = SHARE.match(text)
    if not match or any(part in (".", "..") for part in match["path"].split("/")):
        raise ShareError(f"Give the share as \\\\NAS-ADDRESS\\SHARE, e.g. \\\\192.168.1.5\\{example} (a folder "
                         f"inside it can follow: \\\\192.168.1.5\\{example}\\calendar).")
    return match["host"], match["path"]


def parse_user(raw):
    """'user' or 'DOMAIN\\user' -> (user, domain or None)."""
    text = (raw or "").strip()
    domain = None
    if "\\" in text:
        domain, text = text.split("\\", 1)
        if not DOMAIN.match(domain):
            raise ShareError("The part of the username before the \\ isn't a valid domain.")
    if not USER.match(text):
        raise ShareError("Give the username of an account on the NAS (letters, numbers and . _ - @ only).")
    return text, domain


def check_password(password):
    if not isinstance(password, str) or not password:
        raise ShareError("Give the password of that account on the NAS.")
    if len(password) > MAX_PASSWORD or any(c in password for c in "\r\n\0"):
        raise ShareError("That password can't be used here (it's too long or has a line break in it).")
    return password


def parse(raw, example="photos"):
    """'\\\\nas\\photos\\Family' -> ('nas', 'photos', 'Family'). Raises ShareError."""
    host, path = parse_share(raw, example)
    share, _, folder = path.partition("/")
    return host, share, folder


def display_share(host, path):
    return "\\\\" + host + "\\" + path.replace("/", "\\")


def folder_setting(host, share, folder=""):
    """What a feature's folder setting holds for a folder in a share."""
    return PREFIX + "/".join(p for p in (host, share, folder) if p)


def from_setting(setting):
    """(host, share, folder) from smb://host/share/folder, or None for a local folder."""
    if not isinstance(setting, str) or not setting.lower().startswith(PREFIX):
        return None
    host, _, rest = setting[len(PREFIX):].partition("/")
    share, _, folder = rest.partition("/")
    return host, share, folder


def unc(host, share, folder=""):
    """\\\\host\\share\\folder, as smbclient wants it."""
    return display_share(host, "/".join(p for p in (share, folder) if p))


def _join(folder, rel):
    return posixpath.join(folder, rel) if folder else rel


# --- Saved logins -------------------------------------------------------------------------------------------------

class SavedLogin:
    """One feature's login, in app_settings as <prefix>_host, <prefix>_user and <prefix>_password (encrypted)."""

    def __init__(self, prefix):
        self.keys = (f"{prefix}_host", f"{prefix}_user", f"{prefix}_password")

    def get(self):
        """{'host', 'user', 'password'}, or None."""
        from db import get_db
        db = get_db()
        try:
            rows = db.execute(f"SELECT key, value FROM app_settings WHERE key IN ({','.join('?' * 3)})",
                              self.keys).fetchall()
        finally:
            db.close()
        saved = {row["key"]: row["value"] for row in rows if row["value"]}
        if not all(k in saved for k in self.keys):
            return None
        from cryptography.fernet import InvalidToken
        from token_crypto import decrypt_token
        try:
            password = decrypt_token(saved[self.keys[2]])
        except InvalidToken:
            logger.warning("A share's saved password (%s) can't be decrypted (TOKEN_ENCRYPTION_KEY changed?)",
                           self.keys[2])
            return None
        return {"host": saved[self.keys[0]], "user": saved[self.keys[1]], "password": password}

    def save(self, host, user, password):
        from db import get_db
        from token_crypto import encrypt_token
        db = get_db()
        try:
            for key, value in zip(self.keys, (host, user, encrypt_token(password))):
                db.execute("INSERT INTO app_settings (key, value) VALUES (?, ?) "
                           "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, value))
            db.commit()
        finally:
            db.close()
        forget_sessions()

    def forget(self):
        from db import get_db
        db = get_db()
        try:
            db.execute(f"DELETE FROM app_settings WHERE key IN ({','.join('?' * 3)})", self.keys)
            db.commit()
        finally:
            db.close()
        forget_sessions()


# --- Talking to the share -----------------------------------------------------------------------------------------

def _smbclient():
    import smbclient  # imported when used: the rest of the app (and its tests) don't need it
    return smbclient


def forget_sessions():
    """Drops the signed-in connections, so a changed login is used afresh (smbclient keeps one per server and
    username, and would otherwise reuse it without looking at the password)."""
    with _lock:
        try:
            _smbclient().reset_connection_cache()
        except Exception:  # noqa: BLE001 - only tidying up (smbprotocol may not even be installed)
            pass


def _explain(exc, host, share, need):
    """A ShareError for people from what smbprotocol raised. need: 'read' or 'write'."""
    from smbprotocol import exceptions as smb
    where = display_share(host, share)
    if isinstance(exc, (smb.LogonFailure, smb.SMBAuthenticationError)):
        return ShareError(f"{host} didn't accept that username and password. Use an account on the NAS or PC that "
                          "can open the share (not the calendar's).")
    if isinstance(exc, smb.BadNetworkName):
        return ShareError(f"{host} has no share called {share}. Check its name: it's the part after "
                          f"\\\\{host}\\.")
    if isinstance(exc, smb.AccessDenied):
        return ShareError(f"That account isn't allowed to {need} in {where}. Give it {need} access to the share on "
                          "the NAS or PC.")
    if isinstance(exc, (smb.ObjectNameNotFound, smb.ObjectPathNotFound)):
        return ShareError(f"There's no such folder in {where}.")
    if isinstance(exc, (ValueError, OSError, smb.SMBConnectionClosed)) and not isinstance(exc, smb.SMBResponseException):
        return ShareError(f"Couldn't reach {host}. Check the NAS or PC is on, on the same network, and that the "
                          "address is right (its IP address, like 192.168.1.5, works most reliably).")
    return ShareError(f"Couldn't use {where}: {exc}")


def _creds(login):
    """What every smbclient call is given, so each feature's calls use its own login."""
    return {"username": login["user"], "password": login["password"], "connection_timeout": CONNECT_SECONDS}


def _run(login, host, share, action, need="read"):
    """action(smbclient, creds) after signing in, with smbprotocol's errors explained."""
    smbclient = _smbclient()
    creds = _creds(login)
    try:
        smbclient.register_session(host, **creds)
        return action(smbclient, creds)
    except ShareError:
        raise
    except Exception as exc:  # noqa: BLE001 - smbprotocol raises many kinds; each is explained
        raise _explain(exc, host, share, need) from exc


def typed_login(raw_user, password):
    """A login from what was typed: {'user': 'DOMAIN\\\\user' or 'user', 'password'}. Raises ShareError."""
    user, domain = parse_user(raw_user)
    check_password(password)
    return {"user": f"{domain}\\{user}" if domain else user, "password": password}


def check(raw_share, raw_user, password, writable=False, example="photos"):
    """Checks a share and a login as typed: (host, share, folder, user) when the folder can be read (and, with
    writable, written). Raises ShareError."""
    host, share, folder = parse(raw_share, example)
    login = typed_login(raw_user, password)
    forget_sessions()  # a login typed again is tried afresh
    path = unc(host, share, folder)

    def look(smbclient, creds):
        smbclient.listdir(path, **creds)
        if writable:
            probe = unc(host, share, _join(folder, ".highlight-write-check"))
            with smbclient.open_file(probe, mode="wb", **creds) as f:
                f.write(b"ok")
            smbclient.remove(probe, **creds)

    _run(login, host, share, look, "write" if writable else "read")
    return host, share, folder, login["user"]


def folders(login, host, share, folder="", skip=lambda name: name.startswith(".")):
    """The folders inside one folder of the share, by name (for a folder picker)."""
    def listing(smbclient, creds):
        names = []
        for entry in smbclient.scandir(unc(host, share, folder), **creds):
            if entry.is_dir() and not skip(entry.name):
                names.append(entry.name)
                if len(names) >= MAX_FOLDERS:
                    break
        return sorted(names, key=str.lower)

    return _run(login, host, share, listing)


def walk(login, host, share, folder, wanted, keep_going, skip):
    """Every file under the folder that wanted(name) likes, as paths relative to it with forward slashes.
    keep_going(count) is asked after each folder; False stops early. skip(name) leaves a folder out."""
    def scan(smbclient, creds):
        found = []
        pending = [""]
        while pending:
            rel_dir = pending.pop(0)
            for entry in smbclient.scandir(unc(host, share, _join(folder, rel_dir)), **creds):
                rel = _join(rel_dir, entry.name)
                if entry.is_dir():
                    if not skip(entry.name):
                        pending.append(rel)
                elif wanted(entry.name):
                    found.append(rel)
            if not keep_going(len(found)):
                break
        return found

    return _run(login, host, share, scan)


def files(login, host, share, folder, wanted):
    """The files directly in the folder that wanted(name) likes: [(name, size, modified as a timestamp)]."""
    def listing(smbclient, creds):
        found = []
        for entry in smbclient.scandir(unc(host, share, folder), **creds):
            if not entry.is_dir() and wanted(entry.name):
                st = entry.stat()
                found.append((entry.name, st.st_size, st.st_mtime))
        return found

    return _run(login, host, share, listing)


def read(login, host, share, folder, rel):
    """The bytes of one file (rel: a path inside the folder, with forward slashes, checked by the caller)."""
    def get(smbclient, creds):
        with smbclient.open_file(unc(host, share, _join(folder, rel)), mode="rb", **creds) as f:
            return f.read()

    return _run(login, host, share, get)


def upload(login, host, share, folder, local_path, name):
    """Copies a local file into the folder as name. It's written as name.partial and renamed once it's all there, so
    a cut-off copy never has the real name."""
    final = unc(host, share, _join(folder, name))
    partial = final + ".partial"

    def put(smbclient, creds):
        try:
            with open(local_path, "rb") as source, smbclient.open_file(partial, mode="wb", **creds) as target:
                shutil.copyfileobj(source, target, 1024 * 1024)
            smbclient.rename(partial, final, **creds)
        except Exception:
            try:
                smbclient.remove(partial, **creds)
            except Exception:  # noqa: BLE001 - the copy's own error is the one that matters
                pass
            raise

    _run(login, host, share, put, "write")


def remove(login, host, share, folder, name):
    _run(login, host, share, lambda smbclient, creds: smbclient.remove(unc(host, share, _join(folder, name)),
                                                                        **creds), "write")

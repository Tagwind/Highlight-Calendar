"""The slideshow's photos straight from a network share (a NAS or a PC's shared folder, over SMB), without mounting it.

Settings > General > Sleep slideshow > "Connect a photo share" opens a wizard that asks for the share
(\\\\192.168.1.5\\photos), a username and a password, checks them, and lets people pick a folder in it. The app then
reads the photos itself with smbprotocol, as the app's own user: no cifs mount, no /etc/fstab, no root, and nothing to
do by hand on the Pi. It works the same on a Windows PC running the backend.

The share and the username are kept in app_settings, the password encrypted with TOKEN_ENCRYPTION_KEY (token_crypto),
like the calendar sign-ins; it never goes back to the browser. The slideshow's folder setting then holds
smb://host/share/folder (blueprints/slideshow.py tells it from a local folder by that).
"""
import logging
import posixpath
import threading

from network_folder import NetworkFolderError, check_password, display_share, parse_share, parse_user

logger = logging.getLogger(__name__)

PREFIX = "smb://"
HOST_KEY = "photo_share_host"
USER_KEY = "photo_share_user"
PASSWORD_KEY = "photo_share_password"  # encrypted
KEYS = (HOST_KEY, USER_KEY, PASSWORD_KEY)
CONNECT_SECONDS = 10
MAX_FOLDERS = 500

_session_lock = threading.Lock()
_sessions = set()  # (host, user) this process has signed in to, so smbclient's own pool is reused


class ShareError(Exception):
    """The share couldn't be read. The message is meant for people."""


# --- Addresses ----------------------------------------------------------------------------------------------------

def parse(raw):
    """'\\\\nas\\photos\\Family' -> ('nas', 'photos', 'Family'). Raises ShareError."""
    try:
        host, path = parse_share(raw)
    except NetworkFolderError as exc:
        raise ShareError(str(exc).replace("backups", "photos")) from exc
    share, _, folder = path.partition("/")
    return host, share, folder


def folder_setting(host, share, folder=""):
    """What the slideshow's folder setting holds for a folder in a share."""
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


# --- The saved login --------------------------------------------------------------------------------------------

def saved_login():
    """{'host', 'user', 'password'} saved by the wizard, or None."""
    from db import get_db
    db = get_db()
    try:
        rows = db.execute(f"SELECT key, value FROM app_settings WHERE key IN ({','.join('?' * len(KEYS))})",
                          KEYS).fetchall()
    finally:
        db.close()
    saved = {row["key"]: row["value"] for row in rows if row["value"]}
    if not all(k in saved for k in KEYS):
        return None
    from cryptography.fernet import InvalidToken
    from token_crypto import decrypt_token
    try:
        password = decrypt_token(saved[PASSWORD_KEY])
    except InvalidToken:
        logger.warning("The photo share's saved password can't be decrypted (TOKEN_ENCRYPTION_KEY changed?)")
        return None
    return {"host": saved[HOST_KEY], "user": saved[USER_KEY], "password": password}


def save_login(host, user, password):
    from db import get_db
    from token_crypto import encrypt_token
    db = get_db()
    try:
        for key, value in ((HOST_KEY, host), (USER_KEY, user), (PASSWORD_KEY, encrypt_token(password))):
            db.execute("INSERT INTO app_settings (key, value) VALUES (?, ?) "
                       "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, value))
        db.commit()
    finally:
        db.close()
    forget_sessions()


def forget_login():
    from db import get_db
    db = get_db()
    try:
        db.execute(f"DELETE FROM app_settings WHERE key IN ({','.join('?' * len(KEYS))})", KEYS)
        db.commit()
    finally:
        db.close()
    forget_sessions()


# --- Reading the share ------------------------------------------------------------------------------------------

def _smbclient():
    import smbclient  # imported when used: the rest of the app (and its tests) don't need it
    return smbclient


def forget_sessions():
    """Drops the signed-in connections, so a changed login is used for the next read."""
    with _session_lock:
        if _sessions:
            try:
                _smbclient().reset_connection_cache()
            except Exception:  # noqa: BLE001 - only tidying up
                pass
        _sessions.clear()


def _explain(exc, host, share):
    """A ShareError for people from what smbprotocol raised."""
    from smbprotocol import exceptions as smb
    where = display_share(host, share)
    if isinstance(exc, (smb.LogonFailure, smb.SMBAuthenticationError)):
        return ShareError(f"{host} didn't accept that username and password. Use an account on the NAS or PC that "
                          "can open the share (not the calendar's).")
    if isinstance(exc, smb.BadNetworkName):
        return ShareError(f"{host} has no share called {share}. Check its name: it's the part after "
                          f"\\\\{host}\\.")
    if isinstance(exc, smb.AccessDenied):
        return ShareError(f"That account isn't allowed to open {where}. Give it read access to the share on the "
                          "NAS or PC.")
    if isinstance(exc, (smb.ObjectNameNotFound, smb.ObjectPathNotFound)):
        return ShareError(f"There's no such folder in {where}.")
    if isinstance(exc, (ValueError, OSError, smb.SMBConnectionClosed)) and not isinstance(exc, smb.SMBResponseException):
        return ShareError(f"Couldn't reach {host}. Check the NAS or PC is on, on the same network, and that the "
                          "address is right (its IP address, like 192.168.1.5, works most reliably).")
    return ShareError(f"Couldn't read {where}: {exc}")


def _login(login, host):
    """Signs in to the host with the given login (once per process and login)."""
    key = (host, login["user"])
    with _session_lock:
        if key in _sessions:
            return
        _smbclient().register_session(host, username=login["user"], password=login["password"],
                                      connection_timeout=CONNECT_SECONDS)
        _sessions.add(key)


def _run(login, host, share, action):
    """action() after signing in, with smbprotocol's errors explained."""
    try:
        _login(login, host)
        return action()
    except ShareError:
        raise
    except Exception as exc:  # noqa: BLE001 - smbprotocol raises many kinds; each is explained
        with _session_lock:
            _sessions.discard((host, login["user"]))
        raise _explain(exc, host, share) from exc


def check(raw_share, raw_user, password):
    """Checks a share and a login typed in the wizard: (host, share, folder, user) when it can be read.
    Raises ShareError."""
    host, share, folder = parse(raw_share)
    try:
        user, domain = parse_user(raw_user)
        check_password(password)
    except NetworkFolderError as exc:
        raise ShareError(str(exc)) from exc
    user = f"{domain}\\{user}" if domain else user
    login = {"user": user, "password": password}
    forget_sessions()  # a login typed again is tried afresh
    _run(login, host, share, lambda: _smbclient().listdir(unc(host, share, folder)))
    return host, share, folder, user


def folders(login, host, share, folder=""):
    """The folders inside one folder of the share, by name (for the wizard's folder picker)."""
    smbclient = _smbclient()

    def listing():
        names = []
        for entry in smbclient.scandir(unc(host, share, folder)):
            if entry.is_dir() and not _skip(entry.name):
                names.append(entry.name)
                if len(names) >= MAX_FOLDERS:
                    break
        return sorted(names, key=str.lower)

    return _run(login, host, share, listing)


def _skip(name):
    from blueprints.slideshow import _skip_folder
    return _skip_folder(name)


def walk(login, host, share, folder, is_photo, keep_going):
    """Every photo under the folder, as paths relative to it with forward slashes. keep_going(count) is asked after
    each folder; False stops early (the slideshow's limits)."""
    smbclient = _smbclient()

    def scan():
        photos = []
        pending = [""]
        while pending:
            rel_dir = pending.pop(0)
            for entry in smbclient.scandir(unc(host, share, posixpath.join(folder, rel_dir) if folder else rel_dir)):
                rel = posixpath.join(rel_dir, entry.name) if rel_dir else entry.name
                if entry.is_dir():
                    if not _skip(entry.name):
                        pending.append(rel)
                elif is_photo(entry.name):
                    photos.append(rel)
            if not keep_going(len(photos)):
                break
        return photos

    return _run(login, host, share, scan)


def read(login, host, share, folder, rel):
    """The bytes of one photo (rel: a path inside the folder, with forward slashes, checked by the caller)."""
    smbclient = _smbclient()
    path = unc(host, share, posixpath.join(folder, rel) if folder else rel)

    def get():
        with smbclient.open_file(path, mode="rb") as f:
            return f.read()

    return _run(login, host, share, get)

"""Connects a network folder (a NAS or a PC's shared folder, over SMB) to the Pi for the backups, from the app.

Settings > General > Backups > "Connect a network folder" asks for the share (\\\\192.168.1.5\\backups), a username
and a password, and this does what docs/SETUP_NOTES.md section 11 describes by hand:

  1. installs cifs-utils if it's missing,
  2. keeps the login in CREDENTIALS, which only root can read (never in the database or the fstab line),
  3. mounts the share at MOUNT_POINT and checks the app can write in it, before anything is kept,
  4. adds one line to /etc/fstab, so it's mounted again after a restart. nofail lets the Pi start without it, and
     x-systemd.automount mounts it when a backup first needs it, so a NAS that starts after the Pi is fine.

Root's part goes through `sudo -n` (the Pi's first user has sudo without a password; install.py makes the service run
as that user). The app has no passwords, so anyone on the home network can use this. It is kept narrow: it only ever
mounts at MOUNT_POINT, every value is checked against a strict pattern before it reaches a command or a file, and no
command goes through a shell. Disconnecting takes it all away again.
"""
import os
import re
import shutil
import subprocess
import sys

MOUNT_POINT = "/mnt/highlight-backups"
CONFIG_DIR = "/etc/highlight-calendar"
CREDENTIALS = f"{CONFIG_DIR}/backup-share.credentials"
FSTAB = "/etc/fstab"
FSTAB_COMMENT = "# Highlight Calendar: the backup folder (Settings > General > Backups). The app adds and removes this."
TIMEOUT = 60

# \\host\share\optional\sub\folder: host an IP or a name, folder names without characters that mean something to
# mount's options or fstab (comma, quotes, backslash, control characters)
_HOST = r"[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?"
_PART = r"[A-Za-z0-9 _.$'()&+@#!~-]{1,80}"
SHARE = re.compile(rf"^(?P<host>{_HOST})/(?P<path>{_PART}(?:/{_PART}){{0,8}})$")
USER = re.compile(r"^[A-Za-z0-9 _.@+-]{1,64}$")
DOMAIN = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")
MAX_PASSWORD = 256


class NetworkFolderError(Exception):
    """The folder couldn't be connected. The message is meant for people."""


# --- Checking what was typed --------------------------------------------------------------------------------------

def parse_share(raw):
    """'\\\\nas\\backups', '//nas/backups' or 'smb://nas/backups/calendar' -> ('nas', 'backups/calendar').
    Raises NetworkFolderError when it isn't a share address."""
    text = (raw or "").strip().strip("\"'").replace("\\", "/")
    text = re.sub(r"^smb:", "", text, flags=re.I).lstrip("/").rstrip("/")
    text = re.sub(r"/{2,}", "/", text)
    match = SHARE.match(text)
    if not match or any(part in (".", "..") for part in match["path"].split("/")):
        raise NetworkFolderError("Give the share as \\\\NAS-ADDRESS\\SHARE, e.g. \\\\192.168.1.5\\backups (a folder "
                                 "inside it can follow: \\\\192.168.1.5\\backups\\calendar).")
    return match["host"], match["path"]


def parse_user(raw):
    """'user' or 'DOMAIN\\user' -> (user, domain or None)."""
    text = (raw or "").strip()
    domain = None
    if "\\" in text:
        domain, text = text.split("\\", 1)
        if not DOMAIN.match(domain):
            raise NetworkFolderError("The part of the username before the \\ isn't a valid domain.")
    if not USER.match(text):
        raise NetworkFolderError("Give the username of an account on the NAS (letters, numbers and . _ - @ only).")
    return text, domain


def check_password(password):
    if not isinstance(password, str) or not password:
        raise NetworkFolderError("Give the password of that account on the NAS.")
    if len(password) > MAX_PASSWORD or any(c in password for c in "\r\n\0"):
        raise NetworkFolderError("That password can't be used here (it's too long or has a line break in it).")
    return password


def display_share(host, path):
    return "\\\\" + host + "\\" + path.replace("/", "\\")


# --- The files root keeps -----------------------------------------------------------------------------------------

def _fstab_escape(text):
    return text.replace(" ", "\\040")


def fstab_line(host, path, uid, gid):
    options = ",".join([
        f"credentials={CREDENTIALS}", f"uid={uid}", f"gid={gid}", "file_mode=0660", "dir_mode=0770",
        "_netdev", "nofail", "x-systemd.automount", "x-systemd.mount-timeout=30",
    ])
    return f"//{host}/{_fstab_escape(path)}  {MOUNT_POINT}  cifs  {options}  0  0"


def _is_ours(line):
    fields = line.split()
    return len(fields) >= 2 and not line.lstrip().startswith("#") and fields[1] == MOUNT_POINT


def without_ours(fstab_text):
    """fstab without this app's line (and its comment)."""
    lines = [line for line in fstab_text.splitlines() if not _is_ours(line) and line.strip() != FSTAB_COMMENT]
    return "\n".join(lines).rstrip("\n") + "\n"


def with_ours(fstab_text, line):
    return without_ours(fstab_text) + f"{FSTAB_COMMENT}\n{line}\n"


def credentials_text(user, password, domain):
    text = f"username={user}\npassword={password}\n"
    return text + (f"domain={domain}\n" if domain else "")


def connected_share(fstab_text):
    """The share this app's fstab line mounts, as '\\\\host\\path', or None."""
    for line in fstab_text.splitlines():
        if _is_ours(line):
            source = line.split()[0].replace("\\040", " ")
            if source.startswith("//"):
                host, _, path = source[2:].partition("/")
                return display_share(host, path)
    return None


def _read_fstab():
    try:
        with open(FSTAB, encoding="utf-8") as f:
            return f.read()
    except OSError:
        return ""


def is_mounted():
    """A real share is mounted there now (not just the automount waiting for its first use)."""
    try:
        with open("/proc/mounts", encoding="utf-8") as f:
            return any(len(p) >= 3 and p[1] == MOUNT_POINT and p[2] in ("cifs", "smb3")
                       for p in (line.split() for line in f))
    except OSError:
        return False


# --- Running root's commands --------------------------------------------------------------------------------------

def _sudo(*args, text=None, timeout=TIMEOUT):
    """One command as root, without a shell and without waiting for a password."""
    try:
        return subprocess.run(["sudo", "-n", *args], input=text, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return subprocess.CompletedProcess(args, 124, "", "it took too long")
    except OSError as exc:
        return subprocess.CompletedProcess(args, 127, "", str(exc))


def problem():
    """Why folders can't be connected from the app here, or None."""
    if not sys.platform.startswith("linux"):
        return ("Connecting a folder from here works on the Raspberry Pi. On this computer, type a network path in "
                "the folder box instead (\\\\nas\\backups on Windows).")
    if not os.path.isdir("/run/systemd/system") or not shutil.which("sudo"):
        return "This computer can't mount folders for the calendar. Mount one by hand (docs/SETUP_NOTES.md, section 11)."
    if _sudo("true", timeout=10).returncode != 0:
        return ("The calendar isn't allowed to mount folders here (sudo asks for a password). Mount one by hand "
                "(docs/SETUP_NOTES.md, section 11), then type its path in the folder box.")
    return None


def _write_root_file(path, text, mode="600"):
    """Writes a file only root can read: made empty with its mode first, so it's never readable by others."""
    if _sudo("install", "-m", mode, "/dev/null", path).returncode != 0:
        raise NetworkFolderError(f"Couldn't write {path}.")
    if _sudo("tee", path, text=text).returncode != 0:
        raise NetworkFolderError(f"Couldn't write {path}.")


def _mount_error(stderr):
    text = (stderr or "").lower()
    if "permission denied" in text or "error(13)" in text:
        return "The NAS refused that username and password."
    if "no such file" in text or "error(2)" in text:
        return "The NAS answered, but has no share by that name. Check the name after the address."
    if "host is down" in text or "error(112)" in text or "no route" in text or "error(113)" in text \
            or "could not resolve" in text or "unable to find suitable address" in text:
        return "Couldn't reach the NAS at that address. Is it on, and is the address right?"
    if "operation not supported" in text or "error(95)" in text:
        return "The NAS doesn't offer a version of file sharing (SMB) the Pi can use. Turn on SMB 2 or 3 on the NAS."
    last = [line for line in (stderr or "").splitlines() if line.strip()]
    return f"Couldn't connect the folder: {last[-1] if last else 'no reason given'}."


def _ensure_cifs():
    if shutil.which("mount.cifs") or os.path.exists("/sbin/mount.cifs") or os.path.exists("/usr/sbin/mount.cifs"):
        return
    result = _sudo("apt-get", "install", "-y", "cifs-utils", timeout=300)
    if result.returncode != 0:
        raise NetworkFolderError("Couldn't install the network folder tools (cifs-utils). Is the Pi online?")


def _unmount():
    if is_mounted() or os.path.ismount(MOUNT_POINT):
        _sudo("umount", "-l", MOUNT_POINT)


def _write_check():
    probe = os.path.join(MOUNT_POINT, ".highlight-write-check")
    try:
        with open(probe, "w") as f:
            f.write("ok")
        os.remove(probe)
    except OSError as exc:
        raise NetworkFolderError(f"Connected, but the calendar can't write in that folder ({exc.strerror or exc}). "
                                 "Give the account on the NAS permission to write there.") from None


# --- Connecting and disconnecting ---------------------------------------------------------------------------------

def connect(share, username, password):
    """Mounts the share at MOUNT_POINT and keeps it mounted after restarts. Returns its display name ('\\\\nas\\x').
    Raises NetworkFolderError, leaving things as they were, when anything doesn't work."""
    host, path = parse_share(share)
    user, domain = parse_user(username)
    password = check_password(password)
    if reason := problem():
        raise NetworkFolderError(reason)
    fstab = _read_fstab()
    if os.path.ismount(MOUNT_POINT) and not connected_share(fstab):
        raise NetworkFolderError(f"Something else is mounted at {MOUNT_POINT}, so it was left alone.")

    _ensure_cifs()
    if _sudo("install", "-d", "-m", "700", CONFIG_DIR).returncode != 0 or \
            _sudo("install", "-d", "-m", "755", MOUNT_POINT).returncode != 0:
        raise NetworkFolderError("Couldn't make the folders the network folder needs.")

    # The login goes in a new file first, so a failed try leaves the folder that worked before as it was
    trial = f"{CREDENTIALS}.new"
    _write_root_file(trial, credentials_text(user, password, domain))
    _unmount()
    uid, gid = os.getuid(), os.getgid()
    options = f"credentials={trial},uid={uid},gid={gid},file_mode=0660,dir_mode=0770"
    result = _sudo("mount", "-t", "cifs", f"//{host}/{path}", MOUNT_POINT, "-o", options)
    if result.returncode != 0:
        _sudo("rm", "-f", trial)
        _sudo("mount", MOUNT_POINT)  # the earlier one, if there was one (its fstab line is still there)
        raise NetworkFolderError(_mount_error(result.stderr))
    try:
        _write_check()
    except NetworkFolderError:
        _unmount()
        _sudo("rm", "-f", trial)
        raise

    # It works: keep it. The login moves into place, then fstab gets the line (a copy of the old one is kept)
    if _sudo("mv", trial, CREDENTIALS).returncode != 0:
        raise NetworkFolderError("Couldn't save the login for the network folder.")
    _sudo("cp", "-p", FSTAB, f"{FSTAB}.highlight-bak")
    if _sudo("tee", FSTAB, text=with_ours(fstab, fstab_line(host, path, uid, gid))).returncode != 0:
        raise NetworkFolderError("Connected, but couldn't save it for after a restart (/etc/fstab).")
    _sudo("systemctl", "daemon-reload")
    return display_share(host, path)


def disconnect():
    """Unmounts it and takes the fstab line and the saved login away."""
    if reason := problem():
        raise NetworkFolderError(reason)
    _unmount()
    fstab = _read_fstab()
    if connected_share(fstab):
        _sudo("cp", "-p", FSTAB, f"{FSTAB}.highlight-bak")
        if _sudo("tee", FSTAB, text=without_ours(fstab)).returncode != 0:
            raise NetworkFolderError("Couldn't take it out of /etc/fstab.")
        _sudo("systemctl", "daemon-reload")
    _sudo("rm", "-f", CREDENTIALS)


def status():
    fstab = _read_fstab()  # "" where there is none (Windows)
    return {
        "problem": problem(),
        "share": connected_share(fstab),
        "mounted": is_mounted(),
        "mount_point": MOUNT_POINT,
    }


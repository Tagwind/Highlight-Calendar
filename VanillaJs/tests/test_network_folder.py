"""Connecting a network folder for backups (network_folder.py): what's accepted as a share, username and password,
the fstab line it adds and takes away, the reasons it gives, and the order of root's commands, with sudo faked."""
import os
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # VanillaJs
sys.path.insert(0, ROOT)
tmp = tempfile.mkdtemp()
os.environ["CALENDAR_DB_PATH"] = os.path.join(tmp, "test.db")
os.environ["FLASK_SECRET_KEY"] = "test"
from cryptography.fernet import Fernet  # noqa: E402
os.environ["TOKEN_ENCRYPTION_KEY"] = Fernet.generate_key().decode()

import app as appmod  # noqa: E402
import network_folder as nf  # noqa: E402

c = appmod.app.test_client()


def refused(fn, *args):
    try:
        fn(*args)
    except nf.NetworkFolderError as exc:
        return str(exc)
    raise AssertionError(f"{fn.__name__}{args} was accepted")


# --- what's accepted --------------------------------------------------------------------------------------------
assert nf.parse_share(r"\\192.168.1.5\backups") == ("192.168.1.5", "backups")
assert nf.parse_share("//nas.local/backups/calendar/") == ("nas.local", "backups/calendar")
assert nf.parse_share("smb://NAS/Family Photos") == ("NAS", "Family Photos")
assert nf.parse_share(r'"\\nas\backups"') == ("nas", "backups")  # Windows' "Copy as path"
for bad in ["", "nas", r"\\nas", r"\\nas\a,b", r"\\nas\..\etc", r"\\-x\s", "\\\\nas\\s\nx", r"\\nas\s;rm"]:
    assert "\\\\NAS-ADDRESS\\SHARE" in refused(nf.parse_share, bad), bad
assert nf.parse_user("pi") == ("pi", None)
assert nf.parse_user(r"WORKGROUP\anna") == ("anna", "WORKGROUP")
for bad in ["", "a,b", "a\nb", r"bad domain\x", "x" * 65]:
    refused(nf.parse_user, bad)
assert nf.check_password("p,a s=s'w\"d") == "p,a s=s'w\"d"  # anything but line breaks: it goes in a file
for bad in ["", "a\nb", "x" * 300]:
    refused(nf.check_password, bad)
print("1 ok: shares, usernames and passwords are checked before they reach a command")

# --- fstab ---------------------------------------------------------------------------------------------------------
base = "proc /proc proc defaults 0 0\nPARTUUID=1-01 /boot/firmware vfat defaults 0 2\n"
line = nf.fstab_line("nas", "Family Photos/cal", 1000, 1000)
assert line.startswith(r"//nas/Family\040Photos/cal  /mnt/highlight-backups  cifs  credentials=")
assert "nofail" in line and "x-systemd.automount" in line and "uid=1000" in line
once = nf.with_ours(base, line)
twice = nf.with_ours(once, nf.fstab_line("other", "share", 1000, 1000))
assert twice.count(nf.MOUNT_POINT) == 1 and twice.count(nf.FSTAB_COMMENT) == 1 and twice.startswith(base)
assert nf.connected_share(once) == r"\\nas\Family Photos\cal"
assert nf.connected_share(twice) == r"\\other\share"
assert nf.without_ours(twice) == base and nf.connected_share(base) is None
assert nf.credentials_text("anna", "pw", "WG") == "username=anna\npassword=pw\ndomain=WG\n"
print("2 ok: one fstab line of its own, replaced and removed without touching the others")

# --- reasons -------------------------------------------------------------------------------------------------------
assert "refused that username" in nf._mount_error("mount error(13): Permission denied")
assert "no share by that name" in nf._mount_error("mount error(2): No such file or directory")
assert "Couldn't reach the NAS" in nf._mount_error("mount error(112): Host is down")
assert "SMB 2 or 3" in nf._mount_error("mount error(95): Operation not supported")
assert "Couldn't connect the folder: odd" in nf._mount_error("odd")
print("3 ok: mount's errors become something to act on")

# --- connecting, with sudo faked --------------------------------------------------------------------------------
calls = []
mount_works = [True]
fstab_text = [base]


def fake_sudo(*args, text=None, timeout=None):
    calls.append((args, text))
    code = 0
    if args[0] == "mount" and len(args) > 2 and not mount_works[0]:
        return nf.subprocess.CompletedProcess(args, 32, "", "mount error(13): Permission denied")
    if args[:2] == ("tee", nf.FSTAB):
        fstab_text[0] = text
    return nf.subprocess.CompletedProcess(args, code, "", "")


nf._sudo = fake_sudo
nf.problem = lambda: None
nf._read_fstab = lambda: fstab_text[0]
nf._ensure_cifs = lambda: None
nf._write_check = lambda: None
nf.is_mounted = lambda: False
nf.os.path.ismount = lambda p: False
if not hasattr(nf.os, "getuid"):  # Windows, where the tests also run
    nf.os.getuid = nf.os.getgid = lambda: 1000

assert nf.connect(r"\\192.168.1.5\backups", "anna", "secret") == r"\\192.168.1.5\backups"
commands = [args for args, _ in calls]
trial = f"{nf.CREDENTIALS}.new"
assert ("install", "-m", "600", "/dev/null", trial) in commands
assert commands.index(("install", "-m", "600", "/dev/null", trial)) < commands.index(("tee", trial))
assert dict((args, t) for args, t in calls)[("tee", trial)] == "username=anna\npassword=secret\n"
mount = next(a for a in commands if a[0] == "mount")
assert mount[:5] == ("mount", "-t", "cifs", "//192.168.1.5/backups", nf.MOUNT_POINT), mount
assert "secret" not in " ".join(mount)  # the password is only ever in the root-only file
assert ("mv", trial, nf.CREDENTIALS) in commands and ("systemctl", "daemon-reload") in commands
assert nf.connected_share(fstab_text[0]) == r"\\192.168.1.5\backups" and fstab_text[0].startswith(base)
assert "secret" not in fstab_text[0]
print("4 ok: connecting tests the login, then keeps it root-only and adds the fstab line")

calls.clear()
mount_works[0] = False
before = fstab_text[0]
assert "refused that username" in refused(nf.connect, r"\\192.168.1.5\backups", "anna", "wrong")
commands = [args for args, _ in calls]
assert ("rm", "-f", trial) in commands and ("mv", trial, nf.CREDENTIALS) not in commands
assert fstab_text[0] == before  # the folder that worked is kept
print("5 ok: a wrong login changes nothing that was working")

mount_works[0] = True
nf.disconnect()
assert nf.connected_share(fstab_text[0]) is None and fstab_text[0] == base
assert ("rm", "-f", nf.CREDENTIALS) in [args for args, _ in calls]
print("6 ok: disconnecting takes the line and the login away")

# --- the routes -----------------------------------------------------------------------------------------------------
r = c.post("/api/settings/backup/network", json={"share": r"\\192.168.1.5\backups", "username": "anna",
                                                 "password": "secret"})
assert r.status_code == 200, r.get_json()
s = r.get_json()
assert s["folder"] == nf.MOUNT_POINT and s["network"]["share"] == r"\\192.168.1.5\backups", s
assert c.post("/api/settings/backup/network", json={"share": "nas"}).status_code == 400
r = c.delete("/api/settings/backup/network")
assert r.status_code == 200 and r.get_json()["folder"] == "" and r.get_json()["network"]["share"] is None
nf.problem = lambda: "This computer can't mount folders for the calendar."
r = c.post("/api/settings/backup/network", json={"share": r"\\nas\b", "username": "a", "password": "b"})
assert r.status_code == 400 and "can't mount" in r.get_json()["error"]
print("7 ok: the routes connect, set the backup folder to it, and disconnect")

print("\nALL PASSED")

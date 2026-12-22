"""The slideshow's photos straight from a network share (a NAS or a PC's shared folder), without mounting it.

Settings > General > Sleep screen > "Connect a photo share" opens a wizard that asks for the share
(\\\\192.168.1.5\\photos), a username and a password, checks them, and lets people pick a folder in it. The app then
reads the photos itself (smb_share.py): nothing to mount or set up on the Pi. The slideshow's folder setting holds
smb://host/share/folder (blueprints/slideshow.py tells it from a local folder by that), and the login is kept as
photo_share_host, photo_share_user and photo_share_password (encrypted).
"""
import smb_share
from smb_share import ShareError, folder_setting, forget_sessions, from_setting, unc  # noqa: F401 - used by callers

LOGIN = smb_share.SavedLogin("photo_share")
saved_login = LOGIN.get
save_login = LOGIN.save
forget_login = LOGIN.forget


def _skip(name):
    from blueprints.slideshow import _skip_folder
    return _skip_folder(name)


def check(raw_share, raw_user, password):
    """(host, share, folder, user) when the share can be read with that login. Raises ShareError."""
    return smb_share.check(raw_share, raw_user, password, example="photos")


def folders(login, host, share, folder=""):
    """The folders inside one folder of the share, by name (for the wizard's folder picker)."""
    return smb_share.folders(login, host, share, folder, skip=_skip)


def walk(login, host, share, folder, is_photo, keep_going):
    """Every photo under the folder, as paths relative to it with forward slashes."""
    return smb_share.walk(login, host, share, folder, is_photo, keep_going, skip=_skip)


def read(login, host, share, folder, rel):
    """The bytes of one photo."""
    return smb_share.read(login, host, share, folder, rel)

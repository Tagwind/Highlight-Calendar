"""Announces the app on the home network under a friendly name, so people can open
http://highlight-calendar.local:5000 instead of typing an IP address.

It uses mDNS (the same thing that makes printers and Chromecasts show up by name): this process answers "who is
highlight-calendar.local?" questions on the local network with this machine's address. iPhones, iPads, Macs, Windows
and most newer Android phones understand .local names; some older Android phones don't, and need the IP address.

MDNS_NAME in .env sets the name (default highlight-calendar; leave it empty to turn this off). Only one process per
installation should announce, so app.py starts it from the process that runs the background jobs.
"""
import atexit
import logging
import os
import re
import socket
import threading

logger = logging.getLogger(__name__)

DEFAULT_NAME = "highlight-calendar"
SERVICE_TYPE = "_http._tcp.local."

_zeroconf = None


def server_port() -> int:
    """The port the app listens on: PORT in .env, default 5000. PORT=80 drops the ':port' from the address, with
    some extra setup (docs/SETUP_NOTES.md)."""
    return int(os.environ.get("PORT") or 5000)


def _announce_name():
    raw = os.environ.get("MDNS_NAME", DEFAULT_NAME).strip().lower().removesuffix(".local")
    # A .local name is a single label: letters, digits and hyphens
    name = re.sub(r"[^a-z0-9-]+", "-", raw).strip("-")
    return name or None


def _lan_ip():
    """This machine's address on the home network: the one it would use to reach the internet. A UDP "connect"
    sends nothing; it only makes the OS pick the outgoing interface. That skips Docker, WSL and VPN adapters, whose
    addresses other devices on the network can't reach."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("192.0.2.1", 9))  # TEST-NET-1: never routed, only used to choose the interface
            ip = s.getsockname()[0]
        except OSError:
            return None
    return None if ip.startswith(("127.", "0.")) else ip


def announced_host():
    """The .local name this app answers to (e.g. 'highlight-calendar.local'), or None with announcing off."""
    name = _announce_name()
    return f"{name}.local" if name else None


def own_addresses():
    """This machine's IP addresses: loopback, the home-network one, and any others its hostname resolves to.
    Tells a browser on this machine (the wall display) from one on another device."""
    addresses = {"127.0.0.1", "::1"}
    lan = _lan_ip()
    if lan:
        addresses.add(lan)
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None):
            addresses.add(info[4][0].split("%")[0])
    except OSError:
        pass
    return addresses


def _register(name, port):
    global _zeroconf
    try:
        from zeroconf import IPVersion, ServiceInfo, Zeroconf
    except ImportError:
        logger.warning("mDNS: the zeroconf package isn't installed (pip install -r requirements.txt); "
                       "the app is only reachable by IP address")
        return
    ip = _lan_ip()
    if not ip:
        logger.warning("mDNS: couldn't find this machine's network address, so %s.local isn't announced", name)
        return
    try:
        zc = Zeroconf(interfaces=[ip], ip_version=IPVersion.V4Only)
        info = ServiceInfo(
            SERVICE_TYPE,
            f"Highlight Calendar.{SERVICE_TYPE}",
            addresses=[socket.inet_aton(ip)],
            port=port,
            server=f"{name}.local.",
            properties={"path": "/"},
        )
        # Another device already using the service name gets a numbered one instead of a failure
        zc.register_service(info, allow_name_change=True)
    except Exception:
        logger.exception("mDNS: couldn't announce %s.local", name)
        return
    _zeroconf = zc
    atexit.register(_unregister, zc, info)
    suffix = "" if port == 80 else f":{port}"
    logger.info("mDNS: the app is at http://%s.local%s (announcing %s)", name, suffix, ip)


def _unregister(zc, info):
    try:
        zc.unregister_service(info)
    finally:
        zc.close()


def start_announcing(port=None):
    """Announce the app in the background (registering takes a couple of seconds, which startup shouldn't wait for)."""
    name = _announce_name()
    if not name or _zeroconf is not None:
        return
    threading.Thread(target=_register, args=(name, port or server_port()), name="mdns", daemon=True).start()

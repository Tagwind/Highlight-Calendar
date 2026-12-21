#!/usr/bin/env bash
# Installs Highlight Calendar on this computer, or updates it after a `git pull`:   ./install.sh
# On a Raspberry Pi it also offers to start the calendar on boot and show it full-screen on the Pi's screen.
# What it does, and its options: VanillaJs/install.py. Everything else: docs/SETUP_NOTES.md.
set -e
exec python3 "$(cd "$(dirname "$0")" && pwd)/VanillaJs/install.py" "$@"

#!/bin/bash
# The wall display: shows the calendar full-screen in Chromium. The Pi's desktop runs this when it logs in
# (install.py put a line in its autostart; install.py --remove-kiosk takes it out). docs/SETUP_NOTES.md, section 1.
#
# It waits for the app to answer first (the service may still be starting), and opens Chromium again if it closes
# or crashes. To get to the desktop for maintenance: ssh in and run  pkill -f kiosk.sh; pkill chromium

HERE="$(cd "$(dirname "$0")" && pwd)"
PORT=$(grep -E '^[[:space:]]*PORT=' "$HERE/.env" 2>/dev/null | tail -n 1 | cut -d= -f2 | tr -d ' "\r')
URL="http://localhost:${PORT:-5000}/"

# Up to 3 minutes for the app to start
for _ in $(seq 1 90); do
  python3 -c "import sys, urllib.request; urllib.request.urlopen(sys.argv[1], timeout=2)" \
    "${URL}api/settings/setup" 2>/dev/null && break
  sleep 2
done

BROWSER=$(command -v chromium || command -v chromium-browser)
if [ -z "$BROWSER" ]; then
  echo "kiosk.sh: Chromium isn't installed (sudo apt install chromium)" >&2
  exit 1
fi

# Touch: on a Wayland desktop (labwc, wayfire) Chromium must run on Wayland itself. Run through XWayland, it gets the
# touchscreen as a mouse, so dragging selects text instead of scrolling. --touch-events=enabled makes the page get
# touches on any desktop.
PLATFORM=()
if [ -n "${WAYLAND_DISPLAY:-}" ]; then
  PLATFORM=(--ozone-platform=wayland)
fi

# labwc draws a full-screen window over the on-screen keyboard, so there the calendar opens as an app window that a
# window rule (system_setup.py puts it in ~/.config/labwc/rc.xml) makes fill the screen with no title bar. The
# keyboard then shows below the page, which shrinks to fit above it. The taskbar would show over that window, so
# it's closed while the kiosk runs (it comes back at the next login without the kiosk).
WINDOW=(--kiosk "$URL")
if pgrep -x labwc > /dev/null; then
  WINDOW=(--app="$URL" --start-maximized)
  pkill -f "[l]wrespawn /usr/bin/wf-panel-pi"
  pkill -x wf-panel-pi
fi

while true; do
  # A power cut looks like a crash to Chromium, which then offers to restore the last session: say it closed cleanly
  PREFS="$HOME/.config/chromium/Default/Preferences"
  if [ -f "$PREFS" ]; then
    sed -i 's/"exited_cleanly":false/"exited_cleanly":true/; s/"exit_type":"[^"]*"/"exit_type":"Normal"/' "$PREFS"
  fi
  # The wall screen size (Settings > General > Appearance), read each time Chromium opens: changing it closes
  # Chromium, and this opens it again at the new scale. Normal size if the app doesn't answer or says something odd.
  SCALE=()
  FACTOR=$(python3 -c "
import json, sys, urllib.request
s = json.load(urllib.request.urlopen(sys.argv[1], timeout=5)).get('scale')
if isinstance(s, int) and not isinstance(s, bool) and 50 <= s <= 300 and s != 100:
    print(s / 100)
" "${URL}api/settings/display" 2>/dev/null)
  if [[ "$FACTOR" =~ ^[0-9]+(\.[0-9]+)?$ ]]; then
    SCALE=(--force-device-scale-factor="$FACTOR")
  fi
  # --enable-wayland-ime and --wayland-text-input-version=3 let the on-screen keyboard type into the page
  "$BROWSER" \
    "${WINDOW[@]}" \
    --noerrdialogs \
    --disable-infobars \
    --no-first-run \
    --disable-session-crashed-bubble \
    --disable-features=Translate \
    --password-store=basic \
    --check-for-update-interval=31536000 \
    "${PLATFORM[@]}" \
    "${SCALE[@]}" \
    --touch-events=enabled \
    --enable-wayland-ime \
    --wayland-text-input-version=3
  sleep 3
done

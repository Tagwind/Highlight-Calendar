#!/usr/bin/env bash
# Copies the backend and the built app to the Pi, installs what's new there, and restarts the app.
# Run from Git Bash on the PC (or any bash with ssh and tar):   ./deploy.sh        (--dry-run lists the files only)
#
# What goes: every file of this folder that git knows about, committed or not, including new files that aren't
# ignored. So a new module can't be forgotten, and .env, the database, venv/ and backups never leave the PC
# (they're in .gitignore). The Pi keeps its own .env: it has its own addresses (OAUTH_REDIRECT_BASE, the PC's
# address for Ollama and Hermes) and must not get the PC's.
#
# Then on the Pi: frontend/ is replaced whole (old bundles don't pile up), `python3 install.py` installs any new
# packages (and on a first deploy makes venv/ and .env with new keys), and the highlight service is restarted.
#
# Where to: set these in deploy.conf next to this script (not in git), or in the environment. Defaults:
#   DEPLOY_HOST=highlight   DEPLOY_USER=pi   DEPLOY_PATH=/home/pi/highlight   DEPLOY_SERVICE=highlight
# Build the app first when the Angular code changed: `npm run deploy` in Angular/highlight-calendar.
set -euo pipefail

cd "$(dirname "$0")"
[ -f deploy.conf ] && . ./deploy.conf
HOST="${DEPLOY_HOST:-highlight}"
USER_NAME="${DEPLOY_USER:-pi}"
REMOTE_PATH="${DEPLOY_PATH:-/home/pi/highlight}"
SERVICE="${DEPLOY_SERVICE:-highlight}"
TARGET="$USER_NAME@$HOST"
DRY_RUN=0
[ "${1:-}" = "--dry-run" ] && DRY_RUN=1

# Never sent, even if git were told to track them
is_private() {
  case "$1" in
    .env|.env.*|*.db|*.db-wal|*.db-shm|*.bak|*.scheduler.lock|venv/*|deploy.conf|build.sh|*/__pycache__/*|__pycache__/*) return 0 ;;
  esac
  return 1
}

# Tracked files plus new ones that aren't ignored; skips ones deleted from disk but not yet from git
file_list() {
  git ls-files -z --cached --others --exclude-standard -- . | while IFS= read -r -d '' f; do
    [ -f "$f" ] && ! is_private "$f" && printf '%s\0' "$f"
  done
}

if [ ! -f frontend/index.html ]; then
  echo "frontend/index.html is missing: build the app first (npm run deploy in Angular/highlight-calendar)." >&2
  exit 1
fi
# A reminder, not a stop: Angular code changed since the app was last built
ANGULAR_SRC="../Angular/highlight-calendar/src"
if [ -d "$ANGULAR_SRC" ] && [ -n "$(find "$ANGULAR_SRC" -newer frontend/index.html -type f -print -quit)" ]; then
  echo "Note: the Angular code changed after the last build, so the Pi gets the older app."
  echo "      Run 'npm run deploy' in Angular/highlight-calendar first if those changes should go too."
fi

COUNT=$(file_list | tr -cd '\0' | wc -c)
if [ "$DRY_RUN" = 1 ]; then
  file_list | tr '\0' '\n'
  echo "($COUNT files would go to $TARGET:$REMOTE_PATH)"
  exit 0
fi

echo "Sending $COUNT files to $TARGET:$REMOTE_PATH ..."
Q_PATH=$(printf '%q' "$REMOTE_PATH")
# Unpacked beside the app first, so a dropped connection leaves the running app as it was
file_list | tar --null -T - -czf - | ssh "$TARGET" "set -e
  mkdir -p $Q_PATH && cd $Q_PATH
  rm -rf .deploy-incoming && mkdir .deploy-incoming
  tar -xzf - -C .deploy-incoming
  rm -rf frontend
  cp -a .deploy-incoming/. .
  rm -rf .deploy-incoming"

echo "Installing on the Pi ..."
ssh "$TARGET" "cd $Q_PATH && python3 install.py"

Q_SERVICE=$(printf '%q' "$SERVICE")
ssh "$TARGET" "if systemctl cat $Q_SERVICE.service >/dev/null 2>&1; then
    sudo -n systemctl restart $Q_SERVICE && echo 'Restarted the $SERVICE service.' \
      || echo 'Could not restart $SERVICE (sudo wants a password): run  sudo systemctl restart $SERVICE  on the Pi.'
  else
    echo 'No $SERVICE service on the Pi yet, so nothing was restarted. Start the app there by hand, or set up the service (docs/SETUP_NOTES.md, section 1).'
  fi"
echo "Deployed to $HOST."

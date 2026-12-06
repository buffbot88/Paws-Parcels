#!/usr/bin/env bash
set -euo pipefail

# Deployments also run unattended over SSH; never block on a credential prompt.
export GIT_TERMINAL_PROMPT=0

# Paws & Parcels — exact-commit deploy updater (A2)
# Checks out one immutable SHA *before* build/restart. Never `git pull` to tip.
# Usage: EXPECTED_SHA=<40-hex> bash scripts/update.sh
# Optional: DRY_RUN=1 skips npm/build/restart (tests / preflight).

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SERVICE="paws-and-parcels.service"
DEPLOY_KEY="${DEPLOY_KEY:-$REPO_DIR/.deploy_key}"
LOCK_FILE="${DEPLOY_LOCK_FILE:-/tmp/paws-and-parcels-deploy.lock}"
EXPECTED_SHA="${EXPECTED_SHA:-}"
DRY_RUN="${DRY_RUN:-0}"

cd "$REPO_DIR"

echo "==> Paws & Parcels updater (exact-commit)"
echo "    Repo: $REPO_DIR"

if ! [[ "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]]; then
  echo "ERROR: EXPECTED_SHA must be a full 40-char lowercase hex commit (got '${EXPECTED_SHA:-<empty>}')."
  echo "       Refusing to pull branch tip. Pass the CI-verified SHA before build/restart."
  exit 1
fi
echo "    Expected SHA: $EXPECTED_SHA"

# Serialize every deployer on this host (workflow concurrency is not enough).
mkdir -p "$(dirname "$LOCK_FILE")"
if command -v flock >/dev/null 2>&1; then
  exec 9>"$LOCK_FILE"
  if ! flock -n 9; then
    echo "ERROR: another deploy holds $LOCK_FILE — refusing overlapping promotion."
    exit 1
  fi
else
  # mkdir is atomic on both Linux and test hosts without util-linux flock.
  if ! mkdir "$LOCK_FILE.d" 2>/dev/null; then
    echo "ERROR: another deploy holds $LOCK_FILE — refusing overlapping promotion."
    exit 1
  fi
  trap 'rmdir "$LOCK_FILE.d" 2>/dev/null || true' EXIT
fi

PREVIOUS_HEAD="$(git rev-parse HEAD)"
echo "    Previous HEAD: $PREVIOUS_HEAD"

echo ""
echo "==> Fetching origin (no checkout yet)..."
if [ -f "$DEPLOY_KEY" ]; then
  echo "    Using deploy key: $DEPLOY_KEY"
  export GIT_SSH_COMMAND="ssh -i $DEPLOY_KEY -o IdentitiesOnly=yes -o StrictHostKeyChecking=no -o BatchMode=yes -o ConnectTimeout=15"
else
  echo "    No deploy key found at $DEPLOY_KEY — using default SSH."
fi
git fetch --prune origin

if ! git cat-file -e "${EXPECTED_SHA}^{commit}" 2>/dev/null; then
  echo "ERROR: commit $EXPECTED_SHA is not available after fetch — refusing build/restart."
  exit 1
fi

echo ""
echo "==> Checking out exact commit $EXPECTED_SHA (detached)..."
# Detached HEAD pins the release; branch tip movement cannot silently change it mid-run.
git checkout --detach "$EXPECTED_SHA"
ACTIVE_SHA="$(git rev-parse HEAD)"
if [ "$ACTIVE_SHA" != "$EXPECTED_SHA" ]; then
  echo "ERROR: checkout landed on $ACTIVE_SHA instead of $EXPECTED_SHA."
  exit 1
fi
echo "    Active SHA: $ACTIVE_SHA"

if [ "$DRY_RUN" = "1" ]; then
  echo ""
  echo "==> DRY_RUN=1 — skipping npm ci, build, and service restart."
  echo "DEPLOYED_SHA=$ACTIVE_SHA"
  exit 0
fi

# --- Install deps (only if package-lock.json changed) ---
if ! git diff --quiet "$PREVIOUS_HEAD" HEAD -- package-lock.json 2>/dev/null || [ ! -x node_modules/.bin/vite ]; then
  echo ""
  echo "==> Installing dependencies..."
  npm ci
else
  echo ""
  echo "==> No dependency changes — skipping npm ci."
fi

# --- Build client ---
echo ""
echo "==> Building client..."
npm run build

# --- Restart service ---
if [ ! -t 0 ] && ! sudo -n true 2>/dev/null; then
  echo ""
  echo "ERROR: passwordless sudo is required to restart $SERVICE from an unattended deploy."
  echo "       Add the sudoers entry from deploy/README.md, or run this script in a terminal."
  exit 1
fi
echo ""
echo "==> Restarting $SERVICE..."
if systemctl is-active --quiet "$SERVICE" 2>/dev/null; then
  sudo systemctl restart "$SERVICE"
  echo "    Service restarted."
else
  echo "    Service is not running. Starting..."
  sudo systemctl start "$SERVICE"
  echo "    Service started."
fi

# --- Verify ---
sleep 2
if systemctl is-active --quiet "$SERVICE" 2>/dev/null; then
  echo ""
  echo "==> Service is running."
else
  echo ""
  echo "==> WARNING: Service failed to start. Check: sudo journalctl -u $SERVICE -n 30"
  exit 1
fi

# Confirm the tree was not moved after build/restart.
FINAL_SHA="$(git rev-parse HEAD)"
if [ "$FINAL_SHA" != "$EXPECTED_SHA" ]; then
  echo "ERROR: HEAD is $FINAL_SHA after deploy; expected $EXPECTED_SHA."
  exit 1
fi

echo ""
echo "==> Running release cache smoke check..."
npm run release:smoke

echo ""
echo "DEPLOYED_SHA=$FINAL_SHA"
echo "==> Done."

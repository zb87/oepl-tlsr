#!/usr/bin/env bash
# ==============================================================================
# push_to_server.sh
#
# Builds epaper-hub locally, syncs prebuilt dist/, runtime assets (fonts & SVG
# icons), and manifests to a remote host over SSH/rsync, installs production
# deps if needed, and reloads PM2. Preserves remote data/ and .env.
#
# Configure via environment variables or a gitignored hub/.deploy.env file:
#   EH_SYNC_HOST=your-server.example.com
#   EH_SYNC_USER=deploy            # defaults to $USER
#   EH_SYNC_DEST=~/epaper-hub/     # defaults to ~/epaper-hub/
# ==============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_ROOT="${SCRIPT_DIR}"

_CALLER_HOST="${EH_SYNC_HOST-}"
_CALLER_USER="${EH_SYNC_USER-}"
_CALLER_DEST="${EH_SYNC_DEST-}"

if [[ -f "${APP_ROOT}/.deploy.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "${APP_ROOT}/.deploy.env"
  set +a
fi

REMOTE_HOST="${_CALLER_HOST:-${EH_SYNC_HOST:-}}"
REMOTE_USER="${_CALLER_USER:-${EH_SYNC_USER:-$USER}}"
DEST_PATH="${_CALLER_DEST:-${EH_SYNC_DEST:-~/epaper-hub/}}"

DRY_RUN=false
FORCE=false

usage() {
  cat <<EOF
Usage: $(basename "$0") [OPTIONS]

Build and deploy epaper-hub to a remote server via rsync + PM2.

Required environment variable (or hub/.deploy.env):
  EH_SYNC_HOST   Target SSH host or IP

Optional environment variables:
  EH_SYNC_USER   SSH user (default: \$USER)
  EH_SYNC_DEST   Remote path (default: ~/epaper-hub/)

Options:
  -n, --dry-run  Simulate sync without modifying remote files
  -f, --force    Force PM2 reload even if no file changes detected
  -h, --help     Show this help message and exit
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -n|--dry-run)
      DRY_RUN=true
      shift
      ;;
    -f|--force)
      FORCE=true
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Error: Unknown option '$1'" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ -z "${REMOTE_HOST}" ]]; then
  echo "Error: EH_SYNC_HOST is not set. Export EH_SYNC_HOST or create hub/.deploy.env." >&2
  usage >&2
  exit 1
fi

DEST="${REMOTE_USER}@${REMOTE_HOST}:${DEST_PATH}"

echo "==> Testing SSH connectivity to ${REMOTE_USER}@${REMOTE_HOST}..."
if ! ssh -o BatchMode=yes -o ConnectTimeout=5 "${REMOTE_USER}@${REMOTE_HOST}" "echo 'SSH OK'" >/dev/null; then
  echo "Error: Unable to connect to ${REMOTE_USER}@${REMOTE_HOST} via SSH." >&2
  exit 1
fi

echo "==> Running local build..."
(cd "${APP_ROOT}" && npm run build)

if ! $DRY_RUN; then
  ssh "${REMOTE_USER}@${REMOTE_HOST}" "mkdir -p ${DEST_PATH}"
fi

RSYNC_ARGS=(
  -az
  --delete
  --itemize-changes
  --exclude='/.git/'
  --exclude='/node_modules/'
  --exclude='/data/'
  --exclude='/.env'
  --exclude='/.deploy.env'
  --exclude='/client/'
  --exclude='/tests/'
  --exclude='/tsconfig*.json'
  --exclude='*.ts'
)

if $DRY_RUN; then
  RSYNC_ARGS+=(--dry-run)
  echo "==> [DRY RUN] Previewing rsync to ${DEST}..."
else
  echo "==> Syncing epaper-hub runtime to ${DEST}..."
fi

SYNC_OUTPUT="$(rsync "${RSYNC_ARGS[@]}" "${APP_ROOT}/" "${DEST}")"
echo "${SYNC_OUTPUT}"

if $DRY_RUN; then
  echo "==> [DRY RUN] Complete. No remote changes made."
  exit 0
fi

NEED_NPM_CI=false
if echo "${SYNC_OUTPUT}" | grep -qE "package(-lock)?\.json"; then
  NEED_NPM_CI=true
fi

if ! ssh "${REMOTE_USER}@${REMOTE_HOST}" "test -d ${DEST_PATH}node_modules/@resvg"; then
  NEED_NPM_CI=true
fi

if $NEED_NPM_CI; then
  echo "==> Installing production dependencies on ${REMOTE_HOST}..."
  ssh "${REMOTE_USER}@${REMOTE_HOST}" "cd ${DEST_PATH} && npm ci --omit=dev"
fi

if [[ -n "${SYNC_OUTPUT}" ]] || $FORCE || $NEED_NPM_CI; then
  echo "==> Reloading PM2 process epaper-hub..."
  ssh "${REMOTE_USER}@${REMOTE_HOST}" "cd ${DEST_PATH} && pm2 startOrReload ecosystem.config.cjs --update-env && pm2 save"
  sleep 2
  echo "==> Verifying http://${REMOTE_HOST}:18640/api/health..."
  curl -fsS --max-time 8 "http://${REMOTE_HOST}:18640/api/health"
  echo ""
else
  echo "==> No changes detected. Use --force to reload PM2 anyway."
fi

echo "==> Deployment complete!"

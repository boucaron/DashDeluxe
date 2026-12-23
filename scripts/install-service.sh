#!/usr/bin/env bash
# Installs DashDeluxe as a systemd service on Linux (see README, "Linux service (systemd)").
#
# Copies this checkout to /opt/dashdeluxe, builds it there, creates the dashdeluxe system user
# and the data directory /var/lib/dashdeluxe, writes /etc/systemd/system/dashdeluxe.service,
# enables and starts the unit, then smoke-checks GET /api/state.
#
# Re-running converges: the checkout is re-copied, the build re-run and the unit regenerated;
# the data directory is never touched.
#
# Usage: sudo scripts/install-service.sh [--node-path <path>] [--host <addr>] [--port <n>]

set -euo pipefail

INSTALL_DIR=/opt/dashdeluxe
DATA_DIR=/var/lib/dashdeluxe
SERVICE_USER=dashdeluxe
UNIT_NAME=dashdeluxe.service
UNIT_PATH=/etc/systemd/system/$UNIT_NAME
# node:sqlite runs unflagged only from 23.4; package.json "engines" says the same.
MIN_NODE_MAJOR=23
MIN_NODE_MINOR=4

HOST=0.0.0.0
PORT=4173
NODE_OVERRIDE=""

die() { echo "install-service: error: $*" >&2; exit 1; }
warn() { echo "install-service: warning: $*" >&2; }
step() { echo; echo "==> $*"; }

usage() {
  cat <<'EOF'
Usage: sudo scripts/install-service.sh [options]

Installs DashDeluxe as a systemd service.

Options:
  --node-path <path>  use this node binary instead of searching PATH and
                      /usr/local/bin, /usr/bin (must be >= 23.4)
  --host <addr>       listen address for the service (default: 0.0.0.0)
  --port <n>          TCP port to listen on (default: 4173)
  -h, --help          show this help and exit
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --node-path)
      [[ $# -ge 2 && -n "${2:-}" ]] || die "--node-path needs a value"
      NODE_OVERRIDE="$2"; shift 2 ;;
    --host)
      [[ $# -ge 2 && -n "${2:-}" ]] || die "--host needs a value"
      HOST="$2"; shift 2 ;;
    --port)
      [[ $# -ge 2 && -n "${2:-}" ]] || die "--port needs a value"
      PORT="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown option: $1 (try --help)" ;;
  esac
done

if ! [[ "$PORT" =~ ^[0-9]+$ ]] || (( PORT < 1 || PORT > 65535 )); then
  die "--port must be a number between 1 and 65535 (got: $PORT)"
fi
[[ "$HOST" =~ ^[A-Za-z0-9._:-]+$ ]] \
  || die "--host must be an address or hostname without spaces or quotes (got: $HOST)"

if [[ "$HOST" == "0.0.0.0" ]]; then
  echo
  echo "=================================================================="
  echo "WARNING: HOST is 0.0.0.0 — the service will listen on every"
  echo "interface. DashDeluxe is a LAN dashboard with no TLS: do NOT"
  echo "expose this machine to the internet. Keep it on a trusted local"
  echo "network, or pass --host 127.0.0.1 to bind to localhost only."
  echo "=================================================================="
  echo
fi

# True when the given node binary reports a version >= MIN_NODE_MAJOR.MIN_NODE_MINOR.
node_version_ok() {
  local bin="$1" version major minor
  version="$("$bin" --version 2>/dev/null)" || return 1
  version="${version#v}"
  major="${version%%.*}"
  minor="${version#*.}"; minor="${minor%%.*}"
  [[ "$major" =~ ^[0-9]+$ && "$minor" =~ ^[0-9]+$ ]] || return 1
  if (( major > MIN_NODE_MAJOR )); then return 0; fi
  if (( major == MIN_NODE_MAJOR )) && (( minor >= MIN_NODE_MINOR )); then return 0; fi
  return 1
}

# True when any process listens on TCP $PORT. Uses ss or netstat; when neither exists the
# check is skipped (a clash then fails loudly in the journal at start instead).
port_in_use() {
  local listeners
  if command -v ss >/dev/null 2>&1; then
    listeners="$(ss -H -ltn "sport = :$PORT" 2>/dev/null)" || listeners=""
    [[ -n "$listeners" ]]
  elif command -v netstat >/dev/null 2>&1; then
    netstat -ltn 2>/dev/null | awk -v p=":$PORT" '$4 ~ p "$" { found = 1 } END { exit !found }'
  else
    return 1
  fi
}

step "checking prerequisites"
[[ $EUID -eq 0 ]] || die "this script must run as root: use sudo $0"
command -v systemctl >/dev/null 2>&1 || die "systemctl not found: this script installs a systemd unit"

step "finding node (>= $MIN_NODE_MAJOR.$MIN_NODE_MINOR)"
NODE_BIN=""
if [[ -n "$NODE_OVERRIDE" ]]; then
  [[ -x "$NODE_OVERRIDE" ]] || die "--node-path points at a missing or non-executable file: $NODE_OVERRIDE"
  # ExecStart needs an absolute path; resolve a relative argument against its directory.
  if [[ "$NODE_OVERRIDE" == /* ]]; then
    NODE_BIN="$NODE_OVERRIDE"
  else
    NODE_BIN="$(cd "$(dirname "$NODE_OVERRIDE")" && pwd)/$(basename "$NODE_OVERRIDE")"
  fi
  node_version_ok "$NODE_BIN" \
    || die "$NODE_BIN is not node >= $MIN_NODE_MAJOR.$MIN_NODE_MINOR ($("$NODE_BIN" --version 2>/dev/null || echo 'no version'))"
elif command -v node >/dev/null 2>&1 && node_version_ok "$(command -v node)"; then
  NODE_BIN="$(command -v node)"
else
  for candidate in /usr/local/bin/node /usr/bin/node; do
    if [[ -x "$candidate" ]] && node_version_ok "$candidate"; then
      NODE_BIN="$candidate"
      break
    fi
  done
fi
[[ -n "$NODE_BIN" ]] || die "no Node.js >= $MIN_NODE_MAJOR.$MIN_NODE_MINOR found (tried PATH, /usr/local/bin/node, /usr/bin/node). Install a system node, or pass --node-path /path/to/node"
# The nvm trap: a node under /home belongs to one user's environment and breaks under systemd
# (or when that user's nvm directory moves). Warn, but the owner may mean it.
case "$NODE_BIN" in
  /home/*)
    warn "the chosen node is under /home ($NODE_BIN), which looks like an nvm install."
    warn "System services should use a distro or system-wide node; nvm paths break when the user's environment changes. Continuing anyway." ;;
esac
echo "    using $NODE_BIN ($("$NODE_BIN" --version))"

# npm must belong to the same node installation: take it from node's own bin dir, not PATH.
NODE_BIN_DIR="$(dirname "$NODE_BIN")"
NPM="$NODE_BIN_DIR/npm"
[[ -x "$NPM" ]] || die "npm not found next to node at $NPM — the build needs the npm of the same node installation"

SOURCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
[[ -f "$SOURCE_DIR/server/index.js" ]] \
  || die "run this script from the DashDeluxe checkout: $SOURCE_DIR has no server/index.js"

step "checking port $PORT"
if systemctl is-active --quiet "$UNIT_NAME"; then
  echo "    $UNIT_NAME is already running; skipping the port check (its own listener is expected)."
elif port_in_use; then
  die "something already listens on port $PORT. Stop it, or pick another port with --port, then re-run."
else
  echo "    port $PORT is free."
fi

step "copying the checkout to $INSTALL_DIR"
mkdir -p "$INSTALL_DIR"
# .git, node_modules, data/ and web/dist are excluded: the first two are rebuilt or irrelevant,
# data/ is replaced by /var/lib/dashdeluxe, and web/dist is regenerated by the build below.
if command -v rsync >/dev/null 2>&1; then
  rsync -a --delete \
    --exclude='/.git' --exclude='/node_modules' --exclude='/data' --exclude='/web/dist' \
    "$SOURCE_DIR"/ "$INSTALL_DIR"/ || die "copying to $INSTALL_DIR failed"
else
  # tar fallback: no --delete equivalent, so stale files can survive a re-run; everything that
  # matters (deps, web/dist) is regenerated below.
  tar -C "$SOURCE_DIR" \
    --exclude='./.git' --exclude='./node_modules' --exclude='./data' --exclude='./web/dist' \
    -cf - . | tar -C "$INSTALL_DIR" -xf - || die "copying to $INSTALL_DIR failed"
fi
chown -R root:root "$INSTALL_DIR"
echo "    copied (root-owned)."

step "installing dependencies and building in $INSTALL_DIR"
(
  cd "$INSTALL_DIR"
  # Put node's bin dir first so npm's "#!/usr/bin/env node" resolves to the same node.
  export PATH="$NODE_BIN_DIR:$PATH"
  "$NPM" ci --ignore-scripts || die "npm ci failed in $INSTALL_DIR"
  "$NPM" run build || die "npm run build failed in $INSTALL_DIR"
)
echo "    built web/dist."

step "creating the $SERVICE_USER system user and $DATA_DIR"
if ! getent group "$SERVICE_USER" >/dev/null 2>&1; then
  groupadd --system "$SERVICE_USER"
fi
if ! getent passwd "$SERVICE_USER" >/dev/null 2>&1; then
  useradd --system --gid "$SERVICE_USER" --comment "DashDeluxe service" \
    --no-create-home --home-dir /var/empty --shell /usr/sbin/nologin "$SERVICE_USER"
fi
# mkdir -p keeps an existing data directory's permissions untouched across re-runs.
mkdir -p "$DATA_DIR"
chown "$SERVICE_USER:$SERVICE_USER" "$DATA_DIR"
echo "    user $SERVICE_USER and data dir $DATA_DIR ready."

step "writing $UNIT_PATH"
cat > "$UNIT_PATH" <<EOF
# Generated by scripts/install-service.sh — re-running the script regenerates this file.
[Unit]
Description=DashDeluxe personal LAN dashboard
# A LAN server on a local bind needs no network-online.target wait.
After=network.target

[Service]
Type=simple
User=$SERVICE_USER
Group=$SERVICE_USER
WorkingDirectory=$INSTALL_DIR
ExecStart="$NODE_BIN" $INSTALL_DIR/server/index.js
Environment=PORT=$PORT
Environment=HOST=$HOST
Environment=DASHDELUXE_DATA_DIR=$DATA_DIR
Restart=on-failure
RestartSec=3
# The app shuts down within ~2 s of SIGTERM; 10 s leaves room for a hung probe pass.
TimeoutStopSec=10
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$DATA_DIR
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF
chmod 644 "$UNIT_PATH"

step "reloading systemd and (re)starting $UNIT_NAME"
systemctl daemon-reload
systemctl enable "$UNIT_NAME"
systemctl restart "$UNIT_NAME"

step "smoke check"
if ! command -v curl >/dev/null 2>&1; then
  warn "curl not found; skipping the HTTP smoke check"
else
  answered=false
  for _ in $(seq 1 10); do
    if curl -sf "http://127.0.0.1:$PORT/api/state" >/dev/null 2>&1; then
      answered=true
      break
    fi
    sleep 1
  done
  if [[ "$answered" != true ]]; then
    echo "install-service: error: the service did not answer on http://127.0.0.1:$PORT/api/state" >&2
    echo "  Look at the logs: journalctl -u dashdeluxe -n 50 --no-pager" >&2
    exit 1
  fi
  echo "    GET /api/state answered."
fi

step "done"
echo "  app:    http://<this machine>:$PORT"
echo "  data:   $DATA_DIR (untouched by re-runs)"
echo "  logs:   journalctl -u dashdeluxe -f"
echo "  update: pull the new version in the checkout, re-run this script"

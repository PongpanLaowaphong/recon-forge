#!/usr/bin/env bash
# ReconForge launcher - starts the FastAPI backend and Next.js UI on 127.0.0.1 only.
#   ./start.sh          production mode (builds the UI on first run)
#   ./start.sh --dev    hot-reload dev mode for the UI
#   RF_PORT / RF_FRONTEND_PORT override the default ports (8000 / 3000)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND="$ROOT/backend"
FRONTEND="$ROOT/frontend"
VENV="$BACKEND/.venv"
export RF_PORT="${RF_PORT:-8000}"
export RF_FRONTEND_PORT="${RF_FRONTEND_PORT:-3000}"
export NEXT_PUBLIC_API_PORT="$RF_PORT"
export NEXT_TELEMETRY_DISABLED=1
export PATH="$HOME/go/bin:$HOME/.local/bin:/usr/local/bin:/usr/sbin:$PATH"
MODE="prod"
[[ "${1:-}" == "--dev" ]] && MODE="dev"

c_red=$'\e[31m'; c_grn=$'\e[32m'; c_ylw=$'\e[33m'; c_off=$'\e[0m'
info() { echo "${c_grn}[+]${c_off} $*"; }
warn() { echo "${c_ylw}[!]${c_off} $*"; }
die()  { echo "${c_red}[x]${c_off} $*" >&2; exit 1; }

# ---------------------------------------------------------------- prerequisites
command -v python3 >/dev/null || die "python3 not found (sudo apt install python3 python3-venv)"
python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)' || die "Python 3.11+ required"
if command -v node >/dev/null && command -v npm >/dev/null; then
  NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
  [[ "$NODE_MAJOR" -ge 18 ]] || die "Node.js 18+ required (found $(node -v)). See README."
  PKG="npm"
elif command -v bun >/dev/null; then
  PKG="bun"
else
  die "Node.js 18+ (with npm) not found. Install: sudo apt install -y nodejs npm"
fi

# ---------------------------------------------------------------- backend venv
if [[ ! -x "$VENV/bin/python" ]]; then
  info "Creating Python virtualenv in backend/.venv"
  python3 -m venv "$VENV" || die "venv creation failed (sudo apt install python3-venv)"
fi
if [[ ! -f "$VENV/.deps_ok" || "$BACKEND/requirements.txt" -nt "$VENV/.deps_ok" ]]; then
  info "Installing backend requirements"
  "$VENV/bin/pip" install -q --upgrade pip
  "$VENV/bin/pip" install -q -r "$BACKEND/requirements.txt"
  touch "$VENV/.deps_ok"
fi

# ---------------------------------------------------------------- frontend deps
cd "$FRONTEND"
if [[ ! -d node_modules ]]; then
  info "Installing frontend dependencies ($PKG)"
  if [[ "$PKG" == "npm" ]]; then npm install --no-audit --no-fund; else bun install; fi
fi
run_next() { if [[ "$PKG" == "npm" ]]; then npx next "$@"; else bun --bun next "$@"; fi; }
if [[ "$MODE" == "prod" ]]; then
  if [[ ! -f .next/BUILD_ID ]] || [[ -n "$(find app components lib -newer .next/BUILD_ID -print -quit 2>/dev/null)" ]]; then
    info "Building UI (first run or sources changed)"
    run_next build
  fi
fi

# ---------------------------------------------------------------- launch
PIDS=()
cleanup() {
  echo
  info "Shutting down"
  for p in "${PIDS[@]}"; do
    pkill -TERM -P "$p" 2>/dev/null || true   # children (node / npx)
    kill "$p" 2>/dev/null || true
  done
  wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

TOKEN_FILE="$ROOT/data/.session_token"
rm -f "$TOKEN_FILE"
info "Starting backend on http://127.0.0.1:$RF_PORT"
( cd "$BACKEND" && exec "$VENV/bin/python" main.py ) &
PIDS+=($!)

for _ in $(seq 1 50); do
  [[ -s "$TOKEN_FILE" ]] && break
  sleep 0.2
done
[[ -s "$TOKEN_FILE" ]] || die "backend did not start - see output above"

info "Starting UI on http://127.0.0.1:$RF_FRONTEND_PORT ($MODE)"
NEXT_CMD=start; [[ "$MODE" == "dev" ]] && NEXT_CMD=dev
( run_next "$NEXT_CMD" -H 127.0.0.1 -p "$RF_FRONTEND_PORT" ) &
PIDS+=($!)

sleep 2
echo
echo "  ${c_red}ReconForge${c_off} is running. Open (token is regenerated every launch):"
echo
echo "    ${c_grn}http://127.0.0.1:$RF_FRONTEND_PORT/?token=$(cat "$TOKEN_FILE")${c_off}"
echo
echo "  Press Ctrl+C to stop."
# exit (and clean up both) as soon as either process dies
while kill -0 "${PIDS[0]}" 2>/dev/null && kill -0 "${PIDS[1]}" 2>/dev/null; do sleep 1; done
warn "A component exited - stopping ReconForge"

#!/usr/bin/env bash
#
# Run backend + frontend dev servers in parallel, interleaving their output
# and propagating Ctrl-C / SIGTERM to both. Pixi's `depends-on` is strictly
# sequential (as of pixi 0.x), so we need this wrapper for the combined
# `pixi run dev` experience.
#
# Usage:
#   scripts/dev.sh                   # both backend + frontend
#   scripts/dev.sh --backend-only    # backend only (debug)
#   scripts/dev.sh --frontend-only   # frontend only (debug)
#
# Backend selection:
#   - Default demo:
#       pixi run dev
#   - Autodiscovered top-file project:
#       RTLVIEWER_TOP_FILE=/path/to/top.sv RTLVIEWER_ROOT=/path/to/repo pixi run dev
#     Optional:
#       RTLVIEWER_TOP=<module_name>
#       RTLVIEWER_SCAN_ROOT=/path/to/rtl-subtree
set -euo pipefail

MODE="${1:-both}"

BOLD="\033[1m"; RESET="\033[0m"
BE_COLOR="\033[36m"   # cyan
FE_COLOR="\033[35m"   # magenta

pids=()

prefix() {
  local color="$1" label="$2"
  # Stream stdin with a colored prefix per line so the two servers don't
  # blend into each other.
  while IFS= read -r line; do
    printf "%b[%s]%b %s\n" "${color}${BOLD}" "$label" "$RESET" "$line"
  done
}

start_backend() {
  (
    if [[ -n "${RTLVIEWER_TOP_FILE:-}" ]]; then
      args=(
        rtlviewer serve
        --top-file "$RTLVIEWER_TOP_FILE"
        --reload
      )
      if [[ -n "${RTLVIEWER_TOP:-}" ]]; then
        args+=(--top "$RTLVIEWER_TOP")
      fi
      if [[ -n "${RTLVIEWER_ROOT:-}" ]]; then
        args+=(--root "$RTLVIEWER_ROOT")
      fi
      if [[ -n "${RTLVIEWER_SCAN_ROOT:-}" ]]; then
        args+=(--scan-root "$RTLVIEWER_SCAN_ROOT")
      fi
    else
      args=(
        rtlviewer serve
        --manifest examples/hello_world/hello_top.f
        --top hello_top
        --reload
      )
    fi

    exec "${args[@]}" 2>&1 | prefix "$BE_COLOR" "be"
  ) &
  pids+=($!)
}

start_frontend() {
  (
    cd frontend
    # `pnpm install` is idempotent and fast when the lockfile is up to date.
    pnpm install --silent
    exec pnpm dev 2>&1 | prefix "$FE_COLOR" "fe"
  ) &
  pids+=($!)
}

cleanup() {
  trap - INT TERM EXIT
  for pid in "${pids[@]:-}"; do
    if kill -0 "$pid" 2>/dev/null; then
      kill -TERM "$pid" 2>/dev/null || true
    fi
  done
  # Give children a moment, then SIGKILL stragglers.
  sleep 0.5
  for pid in "${pids[@]:-}"; do
    if kill -0 "$pid" 2>/dev/null; then
      kill -KILL "$pid" 2>/dev/null || true
    fi
  done
}
trap cleanup INT TERM EXIT

case "$MODE" in
  --backend-only)  start_backend ;;
  --frontend-only) start_frontend ;;
  both|"")         start_backend; start_frontend ;;
  *) echo "unknown arg: $MODE" >&2; exit 2 ;;
esac

# Wait for any child to exit. macOS ships bash 3.2 which lacks `wait -n`,
# so we poll. Interval is short enough to feel instant on ^C propagation.
while true; do
  for pid in "${pids[@]}"; do
    if ! kill -0 "$pid" 2>/dev/null; then
      # A child has died — tear the rest down.
      exit 0
    fi
  done
  sleep 0.5
done

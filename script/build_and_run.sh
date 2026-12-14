#!/usr/bin/env bash
# Developer entrypoint for macOS. The distributed .app needs none of this setup.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
MODE="${1:-run}"
case "$MODE" in
  run|--verify|--debug|--logs|--telemetry) ;;
  *) echo "usage: $0 [run|--verify|--debug|--logs|--telemetry]" >&2; exit 2 ;;
esac
if [[ "$(uname -s)" != Darwin ]]; then
  echo 'Running the AppKit window requires macOS and Xcode Command Line Tools.' >&2
  exit 1
fi
xcrun --find clang >/dev/null
APP="$PWD/.mac-build/Headquarters.app"
BIN="$APP/Contents/MacOS/Headquarters"
# Match this checkout's development app only. Never stop the installed copy.
if [[ -f "$BIN" ]]; then
  for pid in $(pgrep -x Headquarters || true); do
    if [[ "$(ps -p "$pid" -o comm= || true)" == "$BIN" ]]; then
      kill -TERM "$pid"
    fi
  done
fi
if [[ ! -x node_modules/.bin/vite ]]; then npm ci; fi
npm run package
python3 -B -m mac.dev
/usr/bin/codesign --verify --strict --verbose=2 "$APP"
/usr/bin/open -n "$APP"
case "$MODE" in
  --debug|--verify)
    for n in {1..25}; do
      for pid in $(pgrep -x Headquarters || true); do
        if [[ "$(ps -p "$pid" -o comm= || true)" == "$BIN" ]]; then
          if [[ "$MODE" == --debug ]]; then exec xcrun lldb -p "$pid"; fi
          /usr/sbin/lsof -a -p "$(pgrep -P "$pid" -x node | head -1)" -iTCP:4317 -sTCP:LISTEN >/dev/null && exit 0
        fi
      done
      sleep 0.4
    done
    echo 'The development window and companion did not both start.' >&2; exit 1 ;;
  --logs) exec /usr/bin/log stream --info --style compact --predicate 'process == "Headquarters"' ;;
  --telemetry) exec /usr/bin/log stream --info --style compact --predicate 'subsystem == "app.headquarters.daybook.dev"' ;;
esac

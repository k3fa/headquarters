#!/bin/sh
set -eu
# Resolve the launcher relative to the caller even if CDPATH is set.
case "$0" in
  /*) cd "${0%/*}/" ;;
  */*) cd "./${0%/*}" ;;
esac
if [ "${PWD##*/}" = launchers ] && [ -f ../companion/check-install.cjs ]; then
  cd ..
fi
if [ ! -f ./companion/check-install.cjs ]; then
  echo 'Headquarters files are missing. Extract the entire archive, then run the launcher from the extracted folder.'
  exit 1
fi
if [ -x ./runtime/node ]; then
  if ./runtime/node ./companion/check-install.cjs 2>/dev/null; then
    exec ./runtime/node ./companion/server.mjs --open
  else
    [ "$?" -ne 66 ] || exit 66
  fi
fi
if ! command -v node >/dev/null 2>&1; then
  if [ -d ./runtime ]; then
    echo "The bundled Node.js runtime couldn't start. Download the Headquarters package for your operating system and processor, extract it fully, and try again."
  else
    echo 'Headquarters needs Node.js 22.18.0 or later. Install it from https://nodejs.org/ and run this launcher again.'
  fi
  exit 1
fi
node ./companion/check-install.cjs
exec node ./companion/server.mjs --open

#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")/.."
[ -f .env ] || { echo 'Missing .env; run scripts/setup.sh first.' >&2; exit 1; }
npm run dev

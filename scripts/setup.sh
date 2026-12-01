#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")/.."
[ -f .env ] || cp .env.example .env
mkdir -p data storage logs
if grep -q '^CRM_ADMIN_PASSWORD=Change-this' .env; then
  echo 'Set a unique CRM_ADMIN_PASSWORD of at least 14 characters in .env before setup.' >&2
  exit 1
fi
npm install
npm run db:generate
npm run db:migrate
npm run db:seed
echo 'Set secrets in .env before exposing the service. Run scripts/start.sh.'

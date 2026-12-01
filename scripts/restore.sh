#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")/.."
backup=${1:?Usage: scripts/restore.sh <backup-folder>}
db_url=$(sed -n 's/^DATABASE_URL=//p' .env | head -n 1)
case "$db_url" in file:*) db_path=${db_url#file:} ;; *) echo 'Restore script supports SQLite databases only.' >&2; exit 1 ;; esac
case "$db_path" in /*) db="$db_path" ;; *) db="prisma/$db_path" ;; esac
[ -f "$backup/crm.db" ] || { echo 'Backup folder has no crm.db' >&2; exit 1; }
mkdir -p "$(dirname "$db")"
[ ! -f "$db" ] || cp "$db" "$db.before-restore-$(date -u +%Y%m%d-%H%M%S)"
cp "$backup/crm.db" "$db"
if [ -d "$backup/storage" ]; then [ ! -d storage ] || mv storage "storage.before-restore-$(date -u +%Y%m%d-%H%M%S)"; cp -a "$backup/storage" storage; fi
echo 'Restore copied. Validate API health before routing users.'

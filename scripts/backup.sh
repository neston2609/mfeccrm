#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")/.."
stamp=$(date -u +%Y%m%d-%H%M%S)
target="${1:-./backups}/$stamp"
mkdir -p "$target"
db_url=$(sed -n 's/^DATABASE_URL=//p' .env | head -n 1)
case "$db_url" in file:*) db_path=${db_url#file:} ;; *) echo 'Backup script supports SQLite databases only.' >&2; exit 1 ;; esac
case "$db_path" in /*) db="$db_path" ;; *) db="prisma/$db_path" ;; esac
[ -f "$db" ] || { echo "SQLite database not found: $db" >&2; exit 1; }
cp "$db" "$target/crm.db"
if [ -d storage ]; then cp -a storage "$target/storage"; fi
echo "Backup written to $target. Stop API/worker for a consistent SQLite file copy."

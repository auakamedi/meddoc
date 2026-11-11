#!/usr/bin/env bash
set -euo pipefail
root=${1:?Project directory required}
archive=${2:?Release archive required}
revision=${3:?Revision required}
root=$(realpath "$root")
cd "$root"
backup_root="$(dirname "$root")/deploy-backups"
install -d -m 700 "$backup_root"
exec 9>"$backup_root/.deploy.lock"
flock -n 9 || { echo 'Another deployment is running.' >&2; exit 1; }

available_kib=$(df -Pk "$root" | awk 'NR == 2 {print $4}')
if (( available_kib < 4194304 )); then
    echo 'Deployment requires at least 4 GiB of free disk space.' >&2
    exit 1
fi
test -s .env.production
stamp=$(date -u +%Y%m%d-%H%M%S)
backup="$backup_root/$stamp"
pending_backup=$(mktemp -d "$backup_root/.$stamp.XXXXXX")
cleanup() {
    if [[ -d "$pending_backup" ]]; then
        rm -f -- "$pending_backup/database.dump" "$pending_backup/source.tar.gz"
        rmdir -- "$pending_backup"
    fi
    docker builder prune -af >/dev/null || true
}
trap cleanup EXIT
dc() { docker compose --env-file .env.production -f docker-compose.prod.yml -f docker-compose.redis.yml "$@"; }
cron_running=$(dc ps --status running --services | grep '^cron$' || true)
echo 'Backing up database and current source...'
(
    ulimit -f 1258291
    dc exec -T db pg_dump -U postgres -d meddoc -Fc > "$pending_backup/database.dump"
    tar -czf "$pending_backup/source.tar.gz" --exclude='./.git' --exclude='./node_modules' --exclude='./admin-panel/node_modules' --exclude='./.deploy' .
)
chmod 600 "$pending_backup"/*
mv -T -- "$pending_backup" "$backup"
docker tag meddoc-main-app:latest "meddoc-main-app:rollback-$stamp"
echo 'Extracting committed release; production environment remains on server...'
tar -xzf "$archive" -C "$root"
dc config --quiet
echo 'Building application using prebuilt admin assets...'
dc build app
echo 'Running migrations...'
dc run --rm --no-deps app npm run migrate
echo 'Updating application...'
dc up -d --no-build --no-deps app
ready=false
for attempt in $(seq 1 30); do
    if dc exec -T app node -e "fetch('http://127.0.0.1:3000/readyz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; then
        ready=true
        break
    fi
    sleep 2
done
if [ "$ready" != true ]; then
    echo 'Readiness failed; restoring previous application image.' >&2
    docker tag "meddoc-main-app:rollback-$stamp" meddoc-main-app:latest
    dc up -d --no-build --no-deps app
    echo "Database and source backups: $backup" >&2
    exit 1
fi
dc exec -T caddy caddy reload --config /etc/caddy/Caddyfile
if [ -n "$cron_running" ]; then
    dc up -d --no-build --no-deps cron
fi
printf '%s\n' "$revision" > .deployed-revision
echo "Deployment ready: $revision"
echo "Backups: $backup"
mapfile -t old_backups < <(find "$backup_root" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' |
    LC_ALL=C sort -r | awk '/^[0-9]{8}-[0-9]{6}$/ && ++count > 3')
for old_stamp in "${old_backups[@]}"; do
    old_backup="$backup_root/$old_stamp"
    rm -f -- "$old_backup/database.dump" "$old_backup/source.tar.gz"
    rmdir -- "$old_backup" || true
    docker image rm "meddoc-main-app:rollback-$old_stamp" >/dev/null 2>&1 || true
done
dc ps

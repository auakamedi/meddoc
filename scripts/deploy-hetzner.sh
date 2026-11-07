#!/usr/bin/env bash
set -euo pipefail
root=${1:?Project directory required}
archive=${2:?Release archive required}
revision=${3:?Revision required}
cd "$root"
test -s .env.production
stamp=$(date -u +%Y%m%d-%H%M%S)
backup="$(dirname "$root")/deploy-backups/$stamp"
mkdir -p "$backup"
chmod 700 "$backup"
dc() { docker compose --env-file .env.production -f docker-compose.prod.yml -f docker-compose.redis.yml "$@"; }
cron_running=$(dc ps --status running --services | grep '^cron$' || true)
echo 'Backing up database and current source...'
dc exec -T db pg_dump -U postgres -d meddoc -Fc > "$backup/database.dump"
tar -czf "$backup/source.tar.gz" --exclude='./.git' --exclude='./node_modules' --exclude='./admin-panel/node_modules' --exclude='./.deploy' .
chmod 600 "$backup"/*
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
dc ps

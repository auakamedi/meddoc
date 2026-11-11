#!/usr/bin/env bash
set -euo pipefail
root=${1:?Project directory required}
archive=${2:?Release archive required}
revision=${3:?Revision required}
root=$(realpath "$root")
cd "$root"
exec 9>/run/lock/meddoc-deploy.lock
flock -n 9 || { echo 'Another deployment is running.' >&2; exit 1; }

available_kib=$(df -Pk "$root" | awk 'NR == 2 {print $4}')
if (( available_kib < 4194304 )); then
    echo 'Deployment requires at least 4 GiB of free disk space.' >&2
    exit 1
fi
test -s .env.production
previous_image=$(docker image inspect --format '{{.Id}}' meddoc-main-app:latest)
docker tag "$previous_image" meddoc-main-app:deploy-previous
cleanup() {
    docker image rm meddoc-main-app:deploy-previous >/dev/null 2>&1 || true
    docker builder prune -af >/dev/null || true
}
trap cleanup EXIT
dc() { docker compose --env-file .env.production -f docker-compose.prod.yml -f docker-compose.redis.yml "$@"; }
cron_running=$(dc ps --status running --services | grep '^cron$' || true)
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
    docker tag "$previous_image" meddoc-main-app:latest
    dc up -d --no-build --no-deps app
    exit 1
fi
dc exec -T caddy caddy reload --config /etc/caddy/Caddyfile
if [ -n "$cron_running" ]; then
    dc up -d --no-build --no-deps cron
fi
printf '%s\n' "$revision" > .deployed-revision
echo "Deployment ready: $revision"
dc ps

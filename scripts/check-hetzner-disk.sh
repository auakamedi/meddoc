#!/usr/bin/env bash
set -euo pipefail
backup_root=/opt/meddoc/deploy-backups
exec 9>"$backup_root/.deploy.lock"
if flock -n 9; then
    docker builder prune -af --filter until=24h >/dev/null
fi

available_kib=$(df -Pk "$backup_root" | awk 'NR == 2 {print $4}')
if (( available_kib < 4194304 )); then
    echo "Meddoc disk has less than 4 GiB available: $available_kib KiB" >&2
    exit 1
fi
echo "Meddoc disk available: $available_kib KiB"

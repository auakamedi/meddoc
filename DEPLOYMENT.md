# Hetzner production deployment

The production server is `root@188.245.31.241`, project directory
`/opt/meddoc/meddoc-main`. Hostinger manages the domain DNS.

## Prepare a release

1. Build the admin panel on the development computer:
   `npm --prefix admin-panel run build`.
2. Commit the updated source and generated `public/admin` assets, then push.
3. From PowerShell in this repository, run `./deploy-prod.ps1`.

The script archives the committed Git revision, uploads it over SSH, backs up
PostgreSQL and the existing source, builds the Node.js 22 image without rebuilding
the admin panel, runs migrations, and updates the app. It verifies `/readyz` and
restores the previous image if that readiness check fails. Database migrations
are not automatically reversed. Backups are stored outside the build context in
`/opt/meddoc/deploy-backups/`, with restricted permissions.

The production `.env.production` stays on the server and is never uploaded from
the development computer. Required values include DATABASE_URL, POSTGRES_PASSWORD,
JWT_SECRET, JWT_REFRESH_SECRET, DOMAIN, BASE_URL, and ALLOWED_ORIGINS. The database
password must match both POSTGRES_PASSWORD and DATABASE_URL. Changing environment
variables does not change an existing PostgreSQL user's password.

## Production commands

```bash
cd /opt/meddoc/meddoc-main
alias dc='docker compose --env-file .env.production -f docker-compose.prod.yml -f docker-compose.redis.yml'
dc ps
dc logs --tail=50 app
```

The Redis override provides a private Redis service. Persistent named volumes hold
the database, uploads, Redis, and TLS certificates. Never use `down -v` on production.
The deployment preserves the existing cron state; it does not enable cron or
configure SMTP/payment credentials. To enable cron after configuring those services:
`dc up -d --no-build cron`.

For a fresh installation, create `.env.production` from the example, configure all
credentials, start `db redis`, build `app`, run migrations, then start `app caddy`.
Use `--env-file .env.production` with both Compose files for every command.

Verify the home page, `/login.html`, `/register.html`, `/admin/`, `/healthz`, and
`/readyz` after publishing. SMTP, payment, and content/data migration require
separate functional verification.

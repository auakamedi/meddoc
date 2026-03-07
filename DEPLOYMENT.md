# Meddoc Production Deployment

This repository is prepared for a clean production setup with:

- `app`: main Node.js web process
- `cron`: separate subscription cron worker
- `caddy`: TLS termination and reverse proxy
- managed PostgreSQL and managed Redis provided via environment variables

## 1. Prepare the server

- Provision an Ubuntu 24.04 VPS.
- Point your domain DNS to the server IP.
- Install Docker Engine and Docker Compose plugin.

## 2. Create the production env file

- Copy `.env.production.example` to `.env.production`.
- Fill every secret with real production values.
- Set `DOMAIN` and `BASE_URL` to the final HTTPS domain.
- Keep `AUTO_MIGRATE=false` and `RUN_SUBSCRIPTION_CRON=false` for the web process.
- Set `SEED_DEFAULT_ADMIN=true` only for the first migration run if you want a bootstrap admin account.

## 3. Build and migrate

Run these commands on the server:

```bash
docker compose -f docker-compose.prod.yml build
docker compose -f docker-compose.prod.yml run --rm app npm run migrate
```

If you enabled admin seeding for first boot, set it back to `false` after the initial migration.

## 4. Start the stack

```bash
docker compose -f docker-compose.prod.yml up -d app cron caddy
```

## 5. Validate the deployment

- `https://your-domain/healthz` should return `200`.
- `https://your-domain/readyz` should return `200` after DB connectivity succeeds.
- Open `/admin` and verify the SPA loads.
- Check `docker compose -f docker-compose.prod.yml logs -f app`.
- Check `docker compose -f docker-compose.prod.yml logs -f cron`.

## 6. Release process

For every release:

```bash
git pull
docker compose -f docker-compose.prod.yml build
docker compose -f docker-compose.prod.yml run --rm app npm run migrate
docker compose -f docker-compose.prod.yml up -d app cron caddy
```

## Operational notes

- Uploads persist in the `uploads_data` volume mounted to `/app/public/uploads`.
- The web service does not run migrations automatically in production.
- The cron worker is isolated from the web process for cleaner restarts and scaling.
- Caddy automatically provisions and renews TLS certificates.


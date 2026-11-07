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

## Manual live-source synchronization

Scraper starts from the four configured Lolonolo university URLs; PDF/static seed refresh is no longer used. Each new manual scan fetches existing exams again, discovers new departments/courses/exams and supplements course links with matching sitemap records. Resume retries outstanding work within the same scan. There is no scheduled automatic scan.

Questions are committed per complete, validated exam. Missing options, ambiguous or contradictory answer keys, duplicate/gapped question numbers, unsupported question media and wrong-exam redirects block publication and appear in the coverage panel. Source answers are copied, not independently certified academically. Existing records and user history are preserved on failed or incomplete source responses. The app uses a persistent scraper_runtime volume and a PostgreSQL task queue; worker heap is capped at 192 MB.

Validation: node --test tests/scraper.test.js. PostgreSQL integration requires an explicitly named disposable meddoc_scraper_test_* database; never run it against production.

Nonblocking exam import: incomplete/empty source exams are recorded as processed with warnings. Only safely parsed questions are upserted; omitted source questions never delete existing records. Different source URLs sharing a title receive a stable URL-hash title suffix. Incorrect redirects and network failures remain errors.

Source-fidelity question import: every identified question is stored even when options or the answer key are missing. Missing choices and unknown/contradictory answers use NULL; source HTML and image metadata are retained in questions.source_content. Quiz APIs include these questions; unknown answers are excluded from scoring and attempt statistics. Source image URLs are rendered as image elements, never as raw imported HTML.

Catalog scheduling: catalog, university and sitemap work precede department course-table discovery. Every pending department is processed before course/exam detail work, regardless of legacy task priority values. The scraper panel reports department-table coverage; the student course page refreshes its live hierarchy when opened or refreshed.

Strict content stages: University -> Department -> Course -> Exam -> Question. Exam jobs save metadata and enqueue separate question jobs. Task claiming selects only the earliest unfinished stage, including running jobs and pending retries whose backoff has not elapsed. Finished legacy jobs and existing questions remain intact.

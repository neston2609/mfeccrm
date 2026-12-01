# Installation (Native)

Requirements: Node.js 20+ (use x64 or ARM64 build matching Prisma engine), npm, and no container runtime.

1. Copy `.env.example` to `.env` and set `CRM_ADMIN_PASSWORD` (at least 14 characters, not the template value), a unique random `SESSION_SECRET` of at least 32 bytes, and a unique encryption key. For separated workflow maker-checker, also configure `CRM_SUPERVISOR_PASSWORD` to provision a distinct supervisor publisher account. Do not commit `.env`. Production startup rejects an unset, short, or template session secret.
2. Set `DATABASE_URL=file:../data/crm.db` for SQLite. Prisma resolves SQLite paths relative to the schema file under `prisma/`, so this places the database in the repository-root `data/` folder. Create `data`, `storage`, and `logs` folders.
3. Run `npm install`, `npm run db:generate`, `npm run db:migrate`, and `npm run db:seed`. Use a Node/Prisma binary combination supported by the deployment OS and CPU architecture; successful schema validation alone does not confirm a working query engine.
4. Start `npm run dev`. React runs on `http://localhost:5173`, API on `http://localhost:4200`, OpenAPI docs at `http://localhost:4200/docs`.
5. Sign in as `admin` with the configured `CRM_ADMIN_PASSWORD`.

Convenience scripts: `scripts/setup.ps1`, `scripts/setup.sh`, `scripts/start.ps1`, `scripts/start.sh`, backup and restore scripts. Setup refuses the template admin password. For a live SQLite backup, stop API and worker first; validate restored DB before redirecting traffic.

Production build commands: `npm run build`, then run `npm run start` and `npm run worker`. On Linux, the API and worker should run as the dedicated least-privilege `mfec-crm` account under systemd; example units are in `deploy/systemd/`. Keep SQLite data under `/var/lib/mfec-crm`, outside the app release directory. The Nginx sample configures `mfeccrm.demohub24.com`, HTTP-to-HTTPS redirect, ACME webroot challenges, and `/api` proxying to localhost. Obtain the matching certificate before enabling the TLS vhost. The domain may use Cloudflare proxying with its origin A record set to the production server; configure Cloudflare SSL mode to Full (strict) when the origin certificate is installed. If the API is behind Nginx, set `TRUST_PROXY_HOPS=1` for this single local proxy and prevent direct public access to the API listener.

For the prepared Linux/x64 production pattern, build a release under `/opt/mfec-banking-crm/releases/<commit>`, install dependencies and build as described above, create `/etc/mfec-crm/crm.env` with Unix LF line endings, mode `0640`, and group `mfec-crm`, then run `sudo bash scripts/deploy-linux-release.sh /opt/mfec-banking-crm/releases/<commit>`. The script validates configuration before changing the active release, enforces the isolated SQLite URL and mock/read-only Banking settings, stops CRM processes and creates a verified SQLite backup before migrations, deploys migrations and seed data as `mfec-crm`, restricts SQLite database permissions, publishes only built frontend assets to `/var/www/mfeccrm`, starts and checks the API and worker, serves the ACME challenge over HTTP, obtains the hostname certificate with Certbot webroot, and only then installs/enables the HTTPS Nginx vhost. It does not change other sites or enable live Banking access.

## Limitations

The tracked migration path is SQLite. A PostgreSQL schema variant is present, but generation, migrations and runtime against PostgreSQL have not been validated. Never point CRM to the Banking database. SQLite setup uses `prisma migrate deploy`; generated migrations are tracked under `prisma/migrations`.

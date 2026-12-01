# Installation (Native)

Requirements: Node.js 20+ (use x64 or ARM64 build matching Prisma engine), npm, and no container runtime.

1. Copy `.env.example` to `.env` and set `CRM_ADMIN_PASSWORD` (at least 14 characters, not the template value), a unique random `SESSION_SECRET` of at least 32 bytes, and a unique encryption key. For separated workflow maker-checker, also configure `CRM_SUPERVISOR_PASSWORD` to provision a distinct supervisor publisher account. Do not commit `.env`. Production startup rejects an unset, short, or template session secret.
2. Set `DATABASE_URL=file:../data/crm.db` for SQLite. Prisma resolves SQLite paths relative to the schema file under `prisma/`, so this places the database in the repository-root `data/` folder. Create `data`, `storage`, and `logs` folders.
3. Run `npm install`, `npm run db:generate`, `npm run db:migrate`, and `npm run db:seed`. Use a Node/Prisma binary combination supported by the deployment OS and CPU architecture; successful schema validation alone does not confirm a working query engine.
4. Start `npm run dev`. React runs on `http://localhost:5173`, API on `http://localhost:4200`, OpenAPI docs at `http://localhost:4200/docs`.
5. Sign in as `admin` with the configured `CRM_ADMIN_PASSWORD`.

Convenience scripts: `scripts/setup.ps1`, `scripts/setup.sh`, `scripts/start.ps1`, `scripts/start.sh`, backup and restore scripts. Setup refuses the template admin password. For a live SQLite backup, stop API and worker first; validate restored DB before redirecting traffic.

Production build commands: `npm run build`, then run `npm run start` and `npm run worker`. Serve `apps/web/dist` using a static web server/reverse proxy, and proxy `/api` to the API process. The Nginx sample configures `mfeccrm.demohub24.com`, HTTP-to-HTTPS redirection, ACME webroot challenges, and API proxying; obtain the matching certificate before enabling the TLS vhost. Point the domain's A record directly at the production origin (and configure/remove its AAAA record consistently). Example Nginx and systemd unit files are under `deploy/`. Windows services can wrap the production Node command using the organization's approved service manager; ensure API and worker run as a dedicated least-privilege account. If the API is behind a reverse proxy, set `TRUST_PROXY_HOPS` to the exact trusted hop count and prevent direct public access to the API listener; otherwise leave it unset.

## Limitations

The tracked migration path is SQLite. A PostgreSQL schema variant is present, but generation, migrations and runtime against PostgreSQL have not been validated. Never point CRM to the Banking database. SQLite setup uses `prisma migrate deploy`; generated migrations are tracked under `prisma/migrations`.

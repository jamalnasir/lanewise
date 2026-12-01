# ADR 0005: One database per company

- Status: Accepted (supersedes the data model in ADR 0004; AWS hosting choices still stand)
- Date: 2026-12-01

## Decision
Every company (tenant) gets its own database. A shared **control database** holds only what
is needed before we know which company a request belongs to:

| Control database | Company database (one each) |
|---|---|
| users, organizations, memberships | customers, contacts |
| sessions, invitations, password resets, auth events | shipments, shipment events |
| tenant registry (`tenant_databases`: company → database name, cluster, status) | outbox, idempotency keys |
| tracking-number index (carrier webhooks → company) | |

- Sign-up creates and migrates the company's database **before** writing any control rows, so a
  provisioning failure leaves nothing half-made.
- Each request's verified access token names the company; the API opens that company's
  database (`get_tenant_session`). Connection pools are cached per database (LRU).
- Two Alembic trees: `migrations/control` and `migrations/tenant`.
  `alembic -n tenant upgrade head` upgrades every active company database from the registry.
- Postgres Row-Level Security is no longer used. Tenant tables keep `tenant_id` and queries still
  filter on it, as defence in depth and to keep exports self-describing.
- The registry stores a `cluster` name, never credentials, so large customers can be moved to
  a dedicated database server later without code changes.

## Consequences
- Strong isolation: a query bug can't read another company's rows; per-company backup, restore,
  export and deletion are single-database operations; data residency per company is possible.
- More databases to operate. Plan for PgBouncer in front of the clusters, migrations that run
  across many databases (sharded, resumable), and monitoring per database.
- Sign-up waits for `CREATE DATABASE` + migrations (seconds on Postgres). If that becomes a
  problem, keep a pool of pre-provisioned databases and assign one on sign-up.
- Cross-company reporting (Lanewise's own analytics) reads from the event stream / data lake,
  never by querying company databases directly.

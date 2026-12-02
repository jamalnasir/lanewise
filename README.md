# Lanewise: shipping & logistics platform

Monorepo for the platform described in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

| Folder | What |
|---|---|
| `backend/` | Python 3.12+ / FastAPI modular monolith (identity, crm, shipments, rating, carrier gateway, tracking, dashboard) |
| `web/` | Next.js 16 + Tailwind 4 web app (Geist type), typed from the OpenAPI contract |
| `contracts/openapi/` | API contract, source for the TypeScript / Swift / Kotlin clients |
| `mobile/ios`, `mobile/android` | Native apps (Phase 2) |
| `infra/` | Terraform (AWS) and Kubernetes manifests |
| `docs/` | Architecture and decision records |

**Data layout:** one shared *control* database (sign-in accounts, companies, the registry of
company databases) plus **one database per company** for all business data. Signing up creates
the company's database. See [ADR 0005](docs/adr/0005-database-per-company.md).

## Run locally

**Everything in Docker (simplest; needs Docker Desktop)**

```powershell
docker compose up -d --build
```

This starts Postgres, Redis, a one-off `migrate` step (control database, then every company
database), the API on http://localhost:8000, the worker, and the web app on
http://localhost:3000 (a production build). The containers read `backend/.env` when it exists,
with the database, Redis and mail hosts pointed at the containers and at MailCatch on your
machine. Labels and invoices are kept in `backend/data/files/`, shared with an API run outside
Docker.

| Task | Command |
|---|---|
| Load the demo company (resets its data) | `docker compose run --rm seed` |
| Rebuild after code changes | `docker compose up -d --build` |
| Logs | `docker compose logs -f api worker web` |
| Stop (data is kept) | `docker compose down` |
| Kafka, OpenSearch, LocalStack (not used by the app yet) | `docker compose --profile extras up -d` |

Stop the Docker `api` and `web` services before running them on your machine (ports 8000 and
3000): `docker compose stop api worker web`.

**Option A: databases in Docker, API and web on your machine (for development with reload)**

```powershell
docker compose up -d postgres redis
```

`backend/.env` (not committed) holds the local settings:

```
APP_ENV=local
DATABASE_URL=postgresql+asyncpg://logistics:logistics@localhost:5432/logistics?ssl=disable
TENANT_DATABASE_URL=postgresql+asyncpg://logistics:logistics@localhost:5432/{db}?ssl=disable
REDIS_URL=redis://localhost:6379/0
MAIL_HOST=127.0.0.1
MAIL_PORT=1025
MAIL_USERNAME=lanewise
MAIL_PASSWORD=anything
MAIL_ENCRYPTION=null
```

```powershell
cd backend; uv sync --all-extras; uv run alembic -n control upgrade head; uv run python -m app.scripts.seed; uv run uvicorn app.entrypoints.api:app --reload
```

`?ssl=disable` is for the local container only (it has no TLS). On Windows machines where
antivirus software sets `SSLKEYLOGFILE`, asyncpg's TLS attempt otherwise crashes OpenSSL.

**Option B: no Docker (SQLite files under `backend/data/`)**: in `backend/.env` use
`DATABASE_URL=sqlite+aiosqlite:///./data/control.db`,
`TENANT_DATABASE_URL=sqlite+aiosqlite:///./data/tenants/{db}.db` and remove `REDIS_URL`
(rate limits then live in memory), then run the same backend command.

Then the web app (in a second terminal):

```powershell
cd web; npm install; npm run dev
```

Open http://localhost:3000 and use a **Demo** button on the sign-in page: one per role (owner,
admin, operations manager, dispatcher, customer success, read only), no password needed. They
appear only where `DEMO_LOGIN_ENABLED` is on (default: `APP_ENV=local`). The accounts and their
shared password are in `backend/app/modules/identity/demo.py`; an older demo company gets the
new ones with `python -m app.scripts.seed --accounts` (Docker: `docker compose run --rm seed python
-m app.scripts.seed --accounts`), which keeps its data. Or create a new workspace at `/signup`.

**Email:** password resets and invitations go over SMTP to [MailCatch](../mailcatch) on
`127.0.0.1:1025`, inbox `lanewise`. A copy is also shown at http://localhost:3000/dev/mailbox.

> Behind a TLS-inspecting proxy, add `--system-certs` to `uv` commands.

**Background worker** (outbox relay and carrier tracking checks), in a third terminal:

```powershell
cd backend; uv run python -m app.entrypoints.worker
```

## Carriers and labels

Open a shipment, choose **Get rates**, pick a quote and **Buy label**. Labels are 4×6 PDF (or ZPL
for Zebra printers) and are stored under `backend/data/files/` locally, or in `FILES_BUCKET` (S3)
in production. Void works until the carrier scans the package.

- **Test carriers:** locally, Swiftline, BayLink and Pacific give made-up prices and print labels
  marked "TEST LABEL". They are off outside `APP_ENV=local` (override with `TEST_CARRIERS_ENABLED`).
- **UPS:** an owner or admin connects the company's own UPS account in **Settings → Carriers**
  with a shipper number and an app from [developer.ups.com](https://developer.ups.com) that has the
  Rating, Shipping and Tracking APIs. Choose *Sandbox* for testing. Lanewise checks the credentials
  with UPS before saving and stores them encrypted (`ENCRYPTION_KEY`) in the company's database.
- **FedEx:** the same, with a FedEx account number and a project from
  [developer.fedex.com](https://developer.fedex.com) that has the Rates and Transit Times, Ship and
  Track APIs. If Track is in a separate project, add its keys under *Separate Track API keys*.
- **USPS:** an app from [developers.usps.com](https://developers.usps.com) with the Domestic and
  International Prices and Labels, Payments and Tracking APIs, plus the EPS account number, CRID
  and Mailer ID (MID) that pay for labels. Shipments leave from the US; international labels
  (Priority Mail International, Priority Mail Express International, First-Class Package
  International up to 4 lb) carry the customs declaration on the label. Goods over $2,500 per HS
  code need an EEI filing (ITN), which Lanewise doesn't collect yet, so ship those with UPS,
  FedEx or DHL. *Sandbox* uses USPS's test environment (TEM).
- **DHL Express:** a MyDHL API key and secret from [developer.dhl.com](https://developer.dhl.com) and
  your DHL Express account number. Labels are limited to routes that need no customs declaration
  (within one country or within the EU) unless the shipment has a customs declaration. DHL has no void call: an
  unused label is never scanned, so it isn't billed; voiding marks it void in Lanewise.
- **International shipments:** pick the destination country when creating a shipment. A
  shipment that crosses a customs border (anything outside one country, the EU, or US + Puerto
  Rico) needs a **customs declaration** on its page before a label can be bought: contents type,
  who pays duties (DAP: receiver, DDP: you), and one line per item with value, weight, country of
  origin and HS code. UPS, FedEx and DHL Express file it electronically and return their own
  commercial invoice, which Lanewise keeps with the label; for test carriers (or before a label
  exists) Lanewise prints its own. The declaration locks once a label is bought; void the label
  to change it. USPS prints the customs form on its international labels.
- **Tracking:** the worker checks labelled shipments every `TRACKING_POLL_MINUTES` (default 30);
  **Refresh tracking** on the shipment page checks immediately.

## Maps and road routes

Map lines follow real roads, from a self-hosted [OSRM](https://project-osrm.org) server with
OpenStreetMap data (no account or per-request cost; route data stays on your machine).
`docker compose up` runs it: the first start downloads the Northern California road map (~650
MB, from Geofabrik) and prepares it (10-20 minutes); later starts reuse it. Until it's ready, or
with `ROUTING_URL` empty, maps draw straight lines. Routes are cached (Redis) for 30 days.

- Another region: set `OSRM_REGION_URL` to a Geofabrik `.osm.pbf` link, delete the volume
  (`docker volume rm lanewise_osrmdata`) and start again.
- API and web outside Docker: `ROUTING_URL=http://localhost:5000` in `backend/.env`.
- OSRM's car profile ignores truck restrictions (height, weight, hazmat); production can use a
  truck-aware provider such as Amazon Location Service behind the same `/v1/routes` API.
- Stops are still placed at city centres; geocoding street addresses is a separate step.

## Fleet, routes and insights

- **Drivers and Vehicles** (Network): a roster with live status from each driver's current
  load (driving, assigned, available, on break, off duty), 30-day on-time and delivery counts,
  licence and medical-card expiry warnings, and vehicles with fuel, odometer and service-due
  alerts. Assign a driver (and their usual vehicle) on a shipment, from the driver's page, or
  when creating a shipment. Existing shipments' driver and vehicle names were turned into
  driver and vehicle records by the `t0006` migration.
- **Routes**: multi-stop route plans for a day (driver, vehicle, depot, stops with delivery
  windows). **Optimize stop order** uses real road travel times from OSRM and the windows to
  propose a better order (distance, drive time, fuel cost, stops in window, CO2), which you
  apply or keep. Edit stops, export the driver manifest (CSV), and switch map layers and style.
  Fuel and CO2 per mile: `FUEL_COST_PER_MILE`, `CO2_KG_PER_MILE`.
- **Tracking**: loads on the road on a map with a detail panel. Positions are estimated along
  each road route from the schedule until vehicle GPS (telematics) is connected.
- **Exceptions**: one list of everything that needs a person (failed and late deliveries, at-risk
  loads, unassigned pickups, store sync and tracking-update failures, return requests, vehicle
  service, expiring driver papers), by severity.
- **Analytics**: on-time trend, volume, freight revenue by customer, busiest lanes, drivers,
  exception mix, for 7, 30 or 90 days.
- **Documents**: upload bills of lading, PODs, rate confirmations, receipts and driver or
  vehicle papers (PDF or photo, up to 10 MB), mark them verified, and find the shipping labels
  and commercial invoices Lanewise generated.

## AI agents

Four agents watch the data and suggest actions; nothing changes until someone approves:
**Dispatch** (a driver and truck for loads picking up within 24 hours with no driver),
**Customer** (an update email when a load is 30+ min late or a delivery fails; you can edit it
before sending), **Fleet** (book a truck into the shop when service is due; expiring driver
papers) and **Ops briefing** (a summary of the exceptions list). The worker runs them every 15
minutes, or press **Run agents now** on the AI agents page. Suggestions also appear on Dispatch
and under the bell.

**Settings → AI & automation** (owners and admins) switches the engine:

- **Rules**: templates and a fixed ranking. Free, instant, no data leaves Lanewise. The default.
- **LLM**: a model writes the suggestions and emails and picks the driver from the shortlist the
  rules have already checked. Its answer is validated; on any error, an invalid answer or the
  monthly call limit, rules write that suggestion instead and it says why.

Each agent can follow the default or be set to rules or LLM on its own. Providers: **Anthropic
Claude** (Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable 5.2, through the official SDK), **OpenAI**,
**Google Gemini**, and any **OpenAI-compatible** server (Ollama, Azure OpenAI, Mistral, Groq,
vLLM) by base URL. Enter the API key there: it's tested before it's saved, stored encrypted and
never shown again. Usage (calls and tokens) is counted per month.

## Shopify orders

An owner or admin connects a store in **Settings → Integrations**:

1. In the [Shopify Dev Dashboard](https://dev.shopify.com/dashboard) of the organization that
   owns the store, create an app with the scopes `read_orders`,
   `read_merchant_managed_fulfillment_orders` and `write_merchant_managed_fulfillment_orders`,
   and install it on the store. (Shopify no longer lets merchants create the older "custom apps"
   in the store admin.)
2. Enter the store's `myshopify.com` address, the app's client ID and secret, the customer the
   store's shipments are booked for, and the ship-from address. Lanewise checks the keys with
   Shopify, stores them encrypted, and gets a 24-hour access token from them as needed (client
   credentials grant, which works only when the app and the store are in the same Shopify
   organization).

Unfulfilled orders then appear under **Orders**; the worker checks for new ones every
`SHOPIFY_SYNC_MINUTES` (default 10), and **Sync now** checks right away. **Create shipment** makes
a draft shipment from the order (international orders get a customs declaration from the
products' HS codes and countries of origin). Buying its label marks the Shopify order fulfilled
with the tracking number (Shopify emails the buyer if that option is on); voiding the label
cancels that fulfillment. If Shopify refuses the update, the order shows why, and the worker and
**Try again** retry it. Orders fulfilled or cancelled in Shopify itself move to *Closed in store*.

## Returns

- **Buyers** open the public return page at `/return` (no sign-in), enter the tracking number
  and the postal code the parcel was delivered to, pick the items and a reason, and leave their
  email. Requests are accepted for delivered parcels, up to `RETURN_WINDOW_DAYS` (default 30)
  after delivery. The page answers the same way for a wrong number or a wrong postal code, and is
  rate limited, so it can't be used to look up other people's parcels.
- **Your team** reviews requests under **Returns**. Approving one (or choosing **Start a return**
  on a delivered or failed shipment) creates a *return shipment*: the original route reversed,
  as a draft. Buy its label like any other; the label PDF is emailed to the buyer (store orders
  use the Shopify buyer's email). International returns get a "returned goods" customs
  declaration copied from the original. Rejecting a request emails the buyer your note. Mark a
  return **Received** when it's back.
- Refunds aren't issued from Lanewise yet: refund the buyer in Shopify (or your billing system).

## Everyday commands

| Task | Command |
|---|---|
| Backend tests (SQLite) | `cd backend; uv run pytest` |
| Backend tests (Postgres + Redis) | `cd backend; $env:TEST_POSTGRES_URL="postgresql+asyncpg://logistics:logistics@localhost:5432/postgres?ssl=disable"; $env:TEST_REDIS_URL="redis://localhost:6379/15"; uv run pytest` |
| API fuzzing (Schemathesis; not in the default run, about 8 minutes) | `cd backend; uv run pytest -m fuzz` |
| Deeper fuzzing, or one area | `cd backend; $env:FUZZ_EXAMPLES="500"; uv run pytest -m fuzz -k shipments` |
| Backend lint | `cd backend; uv run ruff check .` |
| Migrate the control database | `cd backend; uv run alembic -n control upgrade head` |
| Migrate every company database | `cd backend; uv run alembic -n tenant upgrade head` |
| New company-database migration | `cd backend; uv run alembic -n tenant -x url=<scratch db url> revision --autogenerate -m "..."` |
| New control-database migration | `cd backend; uv run alembic -n control revision --autogenerate -m "..."` |
| Export API contract | `cd backend; uv run python -m app.scripts.export_openapi ../contracts/openapi/openapi.json` |
| Regenerate web API types | `cd web; npm run gen:api` |
| Web lint / typecheck / build | `cd web; npm run lint; npm run typecheck; npm run build` |

## What is real vs. sample data

Real (backend): sign-up, sign-in, two-step verification (authenticator apps, recovery codes,
workspace-wide requirement), password reset, invitations, roles, devices and security events;
shipments, customers, counts, the create-shipment flow, rate shopping, carrier accounts (UPS, FedEx, USPS, DHL Express),
label purchase/void/download, customs declarations and commercial invoices, carrier tracking and tracking webhooks.

Sample content in `web/src/lib/demo.ts`, each labelled with the backend module that will own it:
conversations and the driver timeline.

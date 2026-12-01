# Lanewise: shipping & logistics platform

Monorepo for the platform described in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

| Folder | What |
|---|---|
| `backend/` | Python 3.12+ / FastAPI modular monolith (crm, shipments, rating, carrier gateway, tracking, dashboard) |
| `web/` | Next.js 16 + Tailwind 4 web app (Geist type), typed from the OpenAPI contract |
| `contracts/openapi/` | API contract, source for the TypeScript / Swift / Kotlin clients |
| `mobile/ios`, `mobile/android` | Native apps (Phase 2) |
| `infra/` | Terraform (AWS) and Kubernetes manifests |
| `docs/` | Architecture and decision records |

## Run locally

**Option A: full stack (Docker Desktop running)**

```powershell
docker compose up -d postgres redis redpanda
```

```powershell
cd backend; uv sync --all-extras; uv run alembic upgrade head; uv run python -m app.scripts.seed; uv run uvicorn app.entrypoints.api:app --reload
```

**Option B: no Docker (SQLite file)**

```powershell
cd backend; $env:DATABASE_URL="sqlite+aiosqlite:///./dev.db"; uv sync --all-extras; uv run alembic upgrade head; uv run python -m app.scripts.seed; uv run uvicorn app.entrypoints.api:app --reload
```

Then the web app (in a second terminal):

```powershell
cd web; npm install; npm run dev
```

Open http://localhost:3000. API docs: http://localhost:8000/docs.

> Behind a TLS-inspecting proxy, add `--system-certs` to `uv` commands.

## Everyday commands

| Task | Command |
|---|---|
| Backend tests | `cd backend; uv run pytest` |
| Backend lint | `cd backend; uv run ruff check .` |
| New migration | `cd backend; uv run alembic revision --autogenerate -m "..."` |
| Export API contract | `cd backend; uv run python -m app.scripts.export_openapi ../contracts/openapi/openapi.json` |
| Regenerate web API types | `cd web; npm run gen:api` |
| Web lint / typecheck / build | `cd web; npm run lint; npm run typecheck; npm run build` |

## What is real vs. sample data

Shipments, customers, counts, the create-shipment flow, rate shopping and tracking webhooks run against the real API.
AI agent recommendations, conversations, route plans and the driver timeline are sample content in
`web/src/lib/demo.ts`, each labelled with the backend module that will own it.

The tenant is passed as an `X-Tenant-ID` header for now (`web/.env.example`); Phase 1 replaces it with real sign-in.

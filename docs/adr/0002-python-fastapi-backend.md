# ADR 0002: Python + FastAPI backend, API-first with OpenAPI contracts

- Status: Accepted
- Date: 2026-12-01

## Decision
FastAPI + Pydantic v2 + async SQLAlchemy 2.0 + Alembic. Every client (web, iOS, Android, partners) uses the same versioned REST API (`/v1`). The OpenAPI spec in `contracts/openapi/` is the source of truth, and the TypeScript, Swift and Kotlin clients and the public SDKs are generated from it.

## Consequences
- Async I/O fits the fan-out to many carriers when shopping for rates.
- Generated clients keep web and mobile in step with the API.
- CPU-heavy work (PDF/ZPL rendering, bulk batches) runs on workers, not in request handlers.

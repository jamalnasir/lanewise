# Lanewise architecture: multi-carrier shipping & logistics platform

## Context
Greenfield project (`D:\workspace\unravelersapplications\shipping_logistics` is empty). Goal: a shipping/logistics SaaS that can compete with ShipStation / Shippo / EasyPost and grow toward a full TMS. Decisions made:
- **Business model:** multi-carrier SaaS (rate shopping, labels, tracking, orders, returns; own fleet/warehouse later)
- **Backend:** Python + FastAPI
- **Mobile/tablet:** native — Swift (iOS/iPadOS) and Kotlin (Android/tablets)
- **Cloud:** AWS

What wins in this market: carrier coverage, label speed (<1s p95), tracking accuracy, e-commerce integrations, a clean public API, and per-label economics. The architecture is built around those.

## 1. Architectural style
**Modular monolith first, event-driven, extract services on demand.**
- One FastAPI codebase split into strict bounded-context modules (own tables, own public interface, no cross-module DB joins). Lets a small team move fast without microservice overhead.
- Modules talk via in-process interfaces for sync calls and **domain events** (transactional outbox → Kafka) for async.
- Hot paths with different scaling needs ship as **separate deployables from the same repo** from day one: `api`, `carrier-gateway` workers, `tracking-ingest`, `notifications`, `webhooks-dispatcher`. Any module can later be peeled out into its own service because its boundary already exists.
- **API-first:** every client (web, iOS, Android, partners) consumes the same versioned REST API (`/v1`), described by OpenAPI, from which SDKs and mobile clients are generated.

### System overview
```mermaid
flowchart LR
  subgraph Clients
    WEB[Next.js web<br/>merchant / admin / tracking]
    IOS[iOS / iPadOS<br/>Swift + SwiftUI]
    AND[Android / tablets<br/>Kotlin + Compose]
    PARTNER[Partner API / SDKs]
  end
  subgraph Edge[AWS edge]
    CF[CloudFront] --> WAF[WAF + ALB / API Gateway]
  end
  subgraph EKS[EKS cluster]
    API[api<br/>FastAPI modular monolith]
    CGW[carrier-gateway workers]
    TRK[tracking-ingest]
    NOTIF[notifications]
    WHK[webhooks-dispatcher]
  end
  subgraph Data
    PG[(Aurora PostgreSQL<br/>control DB + one DB per company)]
    RDS[(ElastiCache Redis)]
    KAFKA[[MSK Kafka]]
    OS[(OpenSearch)]
    S3[(S3 labels/docs)]
  end
  CARRIERS[FedEx / UPS / DHL / USPS / regional]
  CHANNELS[Shopify / Amazon / WooCommerce]

  WEB & IOS & AND & PARTNER --> CF
  WAF --> API
  API --> PG & RDS & OS & S3
  API -- outbox --> KAFKA
  KAFKA --> CGW & NOTIF & WHK
  CGW <--> CARRIERS
  CARRIERS -- webhooks --> TRK --> KAFKA
  CHANNELS <--> API
  NOTIF -- APNs/FCM/SMS/email --> IOS & AND
```

## 2. Bounded contexts (backend modules)
| Module | Responsibility |
|---|---|
| `identity` | Users, orgs (tenants), roles/permissions, API keys, SSO (OIDC/SAML), MFA |
| `billing` | Plans, metered usage (per label), wallet/prepaid postage, invoices (Stripe) |
| `addresses` | Address book, validation/normalization, geocoding, residential detection |
| `catalog` | Products, package presets, HS codes, dimensions/weights |
| `orders` | Orders imported from channels, order → shipment conversion, batching |
| `integrations` | Sales channels (Shopify, WooCommerce, Amazon, eBay, Magento), ERP/CSV import |
| `rating` | Rate shopping across carriers, rules engine (cheapest/fastest/preferred), surcharges, negotiated vs. platform rates, rate caching |
| `shipments` | Shipment lifecycle state machine, labels, manifests, voids, pickups, multi-piece |
| `carrier_gateway` | Adapter per carrier (FedEx, UPS, DHL, USPS, regional/local couriers) behind one `CarrierAdapter` interface: rate, ship, void, track, pickup, manifest |
| `tracking` | Ingest carrier webhooks + polling, normalize to a unified event taxonomy, ETA, exceptions |
| `customs` | Commercial invoices, CN22/23, duties & taxes estimate, restricted-party screening |
| `returns` | Return portal, RMA, return labels, refunds hooks |
| `automation` | Shipping rules ("if weight > 5kg and country = X use carrier Y"), workflows |
| `notifications` | Email/SMS/push/WhatsApp, branded tracking pages |
| `webhooks` | Customer-facing outbound webhooks with retries and signing |
| `analytics` | Spend, carrier performance, delivery SLA dashboards |
| `crm` | Customer accounts, contacts, account health (built in Phase 0) |
| `messaging` | Unified inbox across email, SMS and portal threads, linked to shipments and customers |
| `agents` | LLM agents (Route, Dispatch, Customer, Exception, Booking) that consume domain events and propose actions. Every action is approved by a person or allowed by an explicit tenant policy (e.g. "routine ETA updates"), and each one is written to the audit log |
| `route_planning` | Multi-stop route optimization (VRP solver such as OR-Tools) with time windows, plus the current-vs-optimized comparison |
| `fleet` *(phase 3)* | Own drivers, routes, proof of delivery |
| `warehouse` *(phase 3)* | Inventory, pick/pack, scanning |

**Carrier gateway is the competitive moat** — each adapter isolated, with contract tests against recorded carrier sandbox responses, circuit breakers, per-carrier rate limits, and a normalized error model.

## 3. Tech stack
**Backend (Python 3.12+)**
- FastAPI + Pydantic v2, Uvicorn/Gunicorn
- SQLAlchemy 2.0 (async) + Alembic migrations
- Async workers: **Celery** or **Arq** on Redis for jobs; **Kafka consumers** (aiokafka) for event streams
- httpx (async carrier calls), tenacity (retries), pybreaker (circuit breakers)
- Label generation: carrier-native PDF/ZPL; ReportLab for custom docs
- Testing: pytest, pytest-asyncio, Testcontainers, Schemathesis (API fuzzing from OpenAPI), Postman collections for API smoke tests

**Data**
- **PostgreSQL (Aurora)** — system of record; a shared control database (identity, tenant registry) plus **one database per company** for all business data ([ADR 0005](adr/0005-database-per-company.md))
- **Redis (ElastiCache)** — cache (rates, sessions), rate limiting, job queue
- **Kafka (Amazon MSK)** — domain events: `shipment.created`, `label.purchased`, `tracking.updated`, etc.
- **OpenSearch** — search across orders/shipments/tracking numbers
- **S3** — labels, invoices, POD photos, documents (signed URLs)
- **Analytics:** events → S3 data lake (Parquet) → Athena/Redshift; ClickHouse optional later for customer-facing dashboards

**Web frontend**
- Next.js (React + TypeScript), Tailwind + component library, TanStack Query, typed client generated from OpenAPI
- Separate surfaces: merchant dashboard, admin/back-office console, public tracking pages (SSR, cacheable, SEO)

**Mobile & tablet (native)**
- **iOS/iPadOS:** Swift, SwiftUI, Swift Concurrency, Core Data/SwiftData for offline, AVFoundation/Vision for barcode scanning, MapKit
- **Android/tablets:** Kotlin, Jetpack Compose, Coroutines/Flow, Room for offline, CameraX + ML Kit barcode, Google Maps SDK
- Tablet support via adaptive layouts (SwiftUI `NavigationSplitView`, Compose window size classes) — tablets serve the warehouse/packing-station use case
- API clients generated from OpenAPI (`openapi-generator` → Swift/Kotlin) so web, iOS and Android never drift
- Bluetooth/AirPrint/ZPL label printing, push via APNs/FCM (through AWS SNS / Pinpoint)
- App personas: **Merchant app** (create shipments, scan, print, track) first; **Driver/POD app** in phase 3

**Infrastructure (AWS)**
- EKS (Kubernetes) for api/workers; Karpenter autoscaling
- API Gateway or ALB + **AWS WAF**, CloudFront for web/tracking pages
- Built-in identity module: email + password, JWT access tokens + rotating refresh tokens, invitations and roles ([ADR 0006](adr/0006-identity-and-sessions.md)); SSO (OIDC/SAML) added later; API keys for partners
- Secrets Manager + KMS (carrier credentials encrypted per tenant)
- Terraform for IaC; GitHub Actions CI/CD; Argo CD for GitOps deploys
- Observability: OpenTelemetry → CloudWatch/Grafana (Prometheus, Loki, Tempo), Sentry for app + mobile crashes
- Multi-AZ from day one; multi-region (active-passive) once revenue justifies it; data residency per region (EU/US/ME)

## 4. Key flows
1. **Rate shop & buy label:** client → `POST /v1/rates` → `rating` fans out to carrier adapters in parallel (asyncio.gather with per-carrier timeout) → cached quotes returned → `POST /v1/shipments/{id}/buy` → adapter purchases label → PDF/ZPL to S3 → `label.purchased` event → billing debits wallet, notifications fire.
2. **Tracking:** carrier webhooks → `tracking-ingest` (fast 200, enqueue) + scheduled pollers for carriers without webhooks → normalize → dedupe → `tracking.updated` → customer webhooks, push notifications, branded tracking page, ETA model.
3. **Order sync:** channel webhooks/polling → `integrations` → `orders` → automation rules auto-select carrier/service → bulk label batches (thousands per run, processed by workers with progress via WebSocket/SSE).

## 5. Cross-cutting concerns
- **Multi-tenancy:** company resolved from the verified access token (or API key) and routed to that company's own database; per-company rate limits and quotas
- **Idempotency keys** on all mutating endpoints (label buys must never double-charge)
- **Outbox pattern** for reliable event publishing; consumers idempotent
- **Security:** OWASP ASVS, PCI scope minimized (Stripe handles cards), encrypted carrier creds, audit log of every label/void/refund, SOC 2 readiness
- **API productization:** public docs portal, sandbox environment with test keys, Python/Node/PHP SDKs, versioning + deprecation policy
- **i18n/l10n:** multi-currency, units (kg/lb, cm/in), RTL support (Arabic) in web and apps

## 6. Repository layout (monorepo)
```
shipping_logistics/
  backend/
    app/
      core/            # config, db, security, tenancy, events/outbox, errors
      modules/
        identity/  billing/  addresses/  orders/  integrations/
        rating/  shipments/  carrier_gateway/adapters/{fedex,ups,dhl,usps}/
        tracking/  customs/  returns/  automation/  notifications/  webhooks/  analytics/
          # each module: api.py, schemas.py, models.py, service.py, repository.py, events.py
      entrypoints/     # api.py, worker.py, tracking_ingest.py, webhooks_dispatcher.py
    migrations/  tests/  pyproject.toml
  web/                 # Next.js: merchant app, admin console, tracking pages
  mobile/
    ios/               # Swift/SwiftUI (iPhone + iPad)
    android/           # Kotlin/Compose (phone + tablet)
  contracts/openapi/   # source-of-truth spec → generated clients
  infra/terraform/  infra/k8s/
  docs/adr/            # architecture decision records
  docker-compose.yml   # local: postgres, redis, kafka (redpanda), opensearch, localstack
```

## 7. Delivery roadmap
- **Phase 0 (weeks 1–3):** monorepo scaffold, FastAPI skeleton with `core/` (config, async DB, tenancy, auth, outbox), docker-compose, CI, Terraform base, OpenAPI pipeline, ADRs.
- **Phase 1 – MVP (months 1–4):** identity, addresses, rating + shipments + 3–4 carrier adapters, tracking, wallet billing, Shopify integration, web dashboard, public API + sandbox.
- **Phase 2 (months 4–8):** iOS + Android merchant apps (phone/tablet), more carriers & channels, automation rules, returns, customs, branded tracking, analytics.
- **Phase 3 (8+ months):** fleet & driver/POD app, warehouse/inventory, ML (ETA prediction, carrier selection, address correction), multi-region.

## Verification
For the Phase 0 scaffold once implementation starts:
- `docker compose up -d --build` brings up Postgres, Redis, migrations, API, worker and web (Redpanda, OpenSearch, LocalStack via `--profile extras`)
- `pytest` passes (unit + Testcontainers integration); `/health` and `/docs` respond
- OpenAPI spec generated in CI and Swift/Kotlin/TS clients build from it
- Postman CLI runs a smoke collection against local API (`postman collection run`)
- Mock carrier adapter end-to-end: create shipment → rate → buy label → tracking event → webhook delivered

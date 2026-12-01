# ADR 0001: Modular monolith, event-driven, extract services on demand

- Status: Accepted
- Date: 2026-12-01

## Context
A small team has to ship a multi-carrier shipping platform fast. Parts of it (carrier calls, tracking ingest) need to scale on their own.

## Decision
One FastAPI codebase made of strict bounded-context modules. Each module owns its own tables and exposes a public interface, and modules never join across each other's tables. Modules publish domain events through a transactional outbox to Kafka (MSK). Hot paths run as separate deployables from the same repo: `api`, `carrier-gateway`, `tracking-ingest`, `notifications`, `webhooks-dispatcher`.

## Consequences
- Simple local dev and deploys, one migration history.
- A module can be pulled out into its own service later without redesign.
- Module boundaries need enforcing, for example with import-linter in CI.

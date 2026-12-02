# Lanewise SDKs

Client libraries for the Lanewise API, and a Postman collection. All three are generated from
the API contract, so they always match the endpoints an API key can call.

| Folder | What | Status |
|---|---|---|
| `python/` | `lanewise` for Python 3.11+ (httpx) | Not published yet |
| `node/` | `@lanewise/sdk` for Node.js 20.3+, typed from the OpenAPI schema | Not published yet |
| `postman/` | `lanewise.postman_collection.json` (also served at `/lanewise.postman_collection.json`) | Ready |

Each SDK adds, on top of the generated methods:

- **Authentication** from `LANEWISE_KEY`, and the base URL from `LANEWISE_BASE_URL`.
- **A pinned API version.** Each SDK sends `Lanewise-Version` with the version it was generated against (`API_VERSION`), so its types always match the responses, whatever version the key is pinned to. Override it with `api_version=` / `apiVersion:`.
- **Retries.** A `429` is always retried after `Retry-After`. Network errors and `502`/`503`/`504` are retried only for GET requests and requests with an `Idempotency-Key`.
- **Idempotency keys** on label purchases, generated automatically and kept across retries.
- **Typed errors** with the status, Lanewise error code, message and `Lanewise-Request-Id`.
- **Webhook signature checks:** `webhooks.verify` and `construct_event` / `constructEvent`.

## Regenerating after an API change

From the repository root:

```powershell
cd backend; uv run python -m app.scripts.export_openapi; uv run python -m app.scripts.export_api_reference; cd ..
```

```powershell
cd web; npx openapi-typescript ../contracts/openapi/openapi.json -o ../sdks/node/src/schema.ts; cd ..
```

```powershell
python sdks/generate.py
```

## Testing

```powershell
cd sdks/python; $env:PYTHONPATH = "src"; ../../backend/.venv/Scripts/python -m pytest tests
```

```powershell
cd sdks/node; ../../web/node_modules/.bin/tsc -p tsconfig.json; ../../web/node_modules/.bin/tsc -p tests/tsconfig.json; node --test tests/client.test.mjs
```

The second Node `tsc` command checks `tests/types.check.ts`. It must compile, which proves that the
generated types accept real calls and reject wrong ones.

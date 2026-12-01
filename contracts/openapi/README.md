# API contract

`openapi.json` is exported from the FastAPI app and is the source for the generated TypeScript, Swift and Kotlin clients.

```powershell
cd backend; uv run python -m app.scripts.export_openapi ../contracts/openapi/openapi.json
```

# Kubernetes manifests

Helm charts / Kustomize overlays for the deployables live here, deployed by Argo CD:

| Deployable | Command |
|---|---|
| `api` | `uvicorn app.entrypoints.api:app` |
| `worker` | `python -m app.entrypoints.worker` |
| `tracking-ingest` | `uvicorn app.entrypoints.tracking_ingest:app` |

# ADR 0004: AWS hosting and multi-tenant data model

- Status: Partly superseded: the data model is replaced by ADR 0005 (one database per company); AWS hosting choices still apply
- Date: 2026-12-01

## Decision
AWS: EKS + Karpenter, Aurora PostgreSQL, ElastiCache Redis, MSK Kafka, OpenSearch, S3, CloudFront + WAF, Secrets Manager + KMS. Infrastructure is defined in Terraform and deployed through GitHub Actions and Argo CD. The database is a shared schema with a `tenant_id` column on every table, and Postgres Row-Level Security enforces the tenant boundary. Carrier credentials are encrypted per tenant with KMS.

## Consequences
- Cheap to onboard each tenant, and RLS backs up the tenant filters in application code.
- Very large tenants can later move to dedicated clusters, and data can be kept in a specific region (EU/US/ME).

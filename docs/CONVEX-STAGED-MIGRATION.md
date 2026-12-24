# Convex Staged Schema Migration Runbook

Fresh Convex deployments can deploy `convex/schema.ts` directly.

For **pre-existing Convex deployments** that still hold legacy onboarding documents (`partnerId`, `mobile`, `upiId`, raw KYC fields, or storage file references) or pre-taxonomy `zones` documents without `tier`, default Convex schema validation rejects pushing the tightened `convex/schema.ts` directly until legacy fields are cleaned.

## Two-Stage Production Upgrade Procedure

### Stage 0: Stop Legacy Writers & Take Snapshot Backup
1. Deploy the new `apps/user-dashboard` frontend (or pause legacy onboarding endpoints) so no writer writes legacy fields anymore.
2. Export a Convex snapshot backup (`npx convex export --prod --path backup-pre-v1.zip`). Note: once deleted in Stage 2, legacy KYC files (`pancardStorageId`, `selfieStorageId`) are intentionally unrecoverable for UIDAI compliance.

### Stage 1: Deploy Compatible Intermediate Migration Stage
Before pushing the tightened schema, temporarily deploy `migrations.ts` alongside an intermediate schema that marks legacy `users` fields optional (`v.optional(v.any())`) so `npx convex deploy --prod` publishes `migrations:stripLegacyUserFields`, `migrations:verifyLegacyCleanupComplete`, and `migrations:backfillZoneTiers` without failing validation on existing records.

### Stage 2: Run Cursor-Paginated Cleanup & Verify Zero Remaining Legacy Records
Loop `migrations:stripLegacyUserFields` against the target deployment (`--prod` for production) passing `continueCursor` from each response until `isDone === true` and `failedUserIds.length === 0`:

```bash
# Batch 1 (production deployment)
npx convex run --prod migrations:stripLegacyUserFields '{"batchSize": 100, "cursor": null}'

# Subsequent batches (repeat until isDone === true and failedUserIds === [])
npx convex run --prod migrations:stripLegacyUserFields '{"batchSize": 100, "cursor": "<continueCursor>"}'
```

If `failedUserIds` is non-empty, the affected user's storage reference was intentionally preserved intact; inspect Convex storage health and re-run that batch before tightening the schema.

Verify full-table completion across every page:
```bash
npx convex run --prod migrations:verifyLegacyCleanupComplete '{"batchSize": 200, "cursor": null}'
# Repeat with continueCursor until isDone === true and every page returns remainingLegacyUsers === 0
```

Optionally backfill `zones.tier` across all pages:
```bash
npx convex run --prod migrations:backfillZoneTiers '{"defaultTier": "ORANGE", "batchSize": 100, "cursor": null}'
```

### Stage 3: Deploy Tightened Schema
Once `verifyLegacyCleanupComplete` confirms `remainingLegacyUsers === 0` across all pages:
```bash
npx convex deploy --prod
```

## Rollback & Forward Recovery Policy
- Because v1.0 writes `users.workerToken` and optional `zones.tier` (and deletes legacy KYC storage files), rolling back directly to the pre-v1.0 schema will fail validation unless you keep a compatible rollback schema accepting optional `workerToken` and `zones.tier`.
- Preferred operational path after Stage 3 is **forward recovery** (fixing forward while retaining the tightened UIDAI-compliant schema).

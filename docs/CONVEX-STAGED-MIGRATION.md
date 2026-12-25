# Convex Staged Schema Migration Runbook

## Prerequisite: Configure `CLERK_JWT_ISSUER_DOMAIN` Before First Push

Both `convex/auth.config.ts` and `apps/user-dashboard/convex/auth.config.ts` fail closed unless `CLERK_JWT_ISSUER_DOMAIN` is configured on the target Convex deployment with a clean `https://` Clerk Frontend API issuer URL (matching the Clerk instance wired into `apps/user-dashboard`, with no query string, fragment, or embedded credentials).

Set `CLERK_JWT_ISSUER_DOMAIN` on **every target Convex deployment before your first `npx convex deploy`** (and before Stage 1 or Stage 3 below):

```bash
# Production Convex deployment
npx convex env set CLERK_JWT_ISSUER_DOMAIN "https://<your-instance>.clerk.accounts.dev" --prod

# Development / staging deployment (omit --prod or pass deployment flag)
npx convex env set CLERK_JWT_ISSUER_DOMAIN "https://<your-instance>.clerk.accounts.dev"
```

Fresh Convex deployments with `CLERK_JWT_ISSUER_DOMAIN` set can push `convex/schema.ts` directly.

For **pre-existing Convex deployments** that still hold legacy onboarding documents (`partnerId`, `mobile`, `upiId`, raw KYC fields, or storage file references) or pre-taxonomy `zones` documents without `tier`, default Convex schema validation rejects pushing the tightened `convex/schema.ts` directly until legacy fields are cleaned.

## Two-Stage Production Upgrade Procedure

### Stage 0: Stop Legacy Writers & Take Snapshot Backup
1. Deploy the new `apps/user-dashboard` frontend (or pause legacy onboarding endpoints) so no writer writes legacy fields anymore.
2. Export a Convex snapshot backup (`npx convex export --prod --path backup-pre-v1.zip`). Note: once deleted in Stage 2, legacy KYC files (`pancardStorageId`, `selfieStorageId`) are intentionally unrecoverable for UIDAI compliance.

### Stage 1: Deploy Compatible Intermediate Migration Stage
Confirm `CLERK_JWT_ISSUER_DOMAIN` is already set on the target deployment (see Prerequisite above; retain the current issuer while upgrading an existing deployment unless performing the Clerk Issuer Cutover procedure below). Before pushing the tightened schema, temporarily deploy `migrations.ts` alongside an intermediate schema that marks legacy `users` fields optional (`v.optional(v.any())`) so `npx convex deploy` publishes `migrations:stripLegacyUserFields`, `migrations:verifyLegacyCleanupComplete`, `migrations:backfillZoneTiers`, `migrations:reconcileIssuerIdentities`, and `migrations:verifyIssuerReconciliationComplete` without failing validation on existing records.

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
Confirm `CLERK_JWT_ISSUER_DOMAIN` is set on the target deployment and `verifyLegacyCleanupComplete` confirms `remainingLegacyUsers === 0` across all pages:
```bash
npx convex env get CLERK_JWT_ISSUER_DOMAIN --prod
npx convex deploy
```

## Clerk Issuer Cutover & Profile Continuity Procedure

Convex keys `users.tokenIdentifier` as `<CLERK_JWT_ISSUER_DOMAIN>|<clerkSubject>` and `sandboxPayouts.userId` as `<clerkSubject>`. If a stateful deployment switches `CLERK_JWT_ISSUER_DOMAIN` from an old Clerk issuer to a new Clerk issuer without reconciling existing rows, returning users authenticate against the new issuer yet miss `by_tokenIdentifier` and create duplicate blank profiles (`onboardingComplete: false`).

Before switching `CLERK_JWT_ISSUER_DOMAIN` on a stateful Convex deployment:

1. **Freeze Writers & Take a Snapshot Backup:**
   Pause sign-in/onboarding traffic and export a snapshot (`npx convex export --prod --path backup-pre-issuer-cutover.zip`).
2. **Dry-Run Inventory (Read-Only):**
   Paginate `migrations:reconcileIssuerIdentities` with `dryRun: true` (repeat with `continueCursor` until `isDone === true`) to inspect affected user counts, `conflictingUserIds`, `skippedMismatchedClerkId`, and `skippedUnmappedUsers`:
   ```bash
   npx convex run --prod migrations:reconcileIssuerIdentities '{"fromIssuer":"https://<old>.clerk.accounts.dev","toIssuer":"https://<new>.clerk.accounts.dev","dryRun":true,"batchSize":100,"cursor":null}'
   ```
   If the Clerk cutover also changes user subject IDs (`user_*`) across tenants, supply an operator-verified `subjectMappings` array (`[{"fromSubject":"user_old","toSubject":"user_new"}]`); the migration atomically rebinds both `users.tokenIdentifier`/`users.clerkId` and matching `sandboxPayouts.userId` rows, and skips unmapped users instead of guessing.
3. **Execute Live Cursor-Paginated Reconciliation:**
   Re-run `migrations:reconcileIssuerIdentities` with `dryRun: false` across every page until `isDone === true` and `conflictingUserIds`, `skippedMismatchedClerkId`, and `skippedUnmappedUsers` are empty (or explicitly resolved):
   ```bash
   npx convex run --prod migrations:reconcileIssuerIdentities '{"fromIssuer":"https://<old>.clerk.accounts.dev","toIssuer":"https://<new>.clerk.accounts.dev","dryRun":false,"batchSize":100,"cursor":null}'
   ```
4. **Verify Zero Remaining Old-Issuer Profiles:**
   Paginate `migrations:verifyIssuerReconciliationComplete` across all pages and confirm `remainingOldIssuerUsers === 0` (and `remainingOldSubjectPayouts === 0` when passing `oldSubjects` for subject-changing cutovers):
   ```bash
   npx convex run --prod migrations:verifyIssuerReconciliationComplete '{"fromIssuer":"https://<old>.clerk.accounts.dev","toIssuer":"https://<new>.clerk.accounts.dev","batchSize":200,"cursor":null}'
   ```
5. **Switch `CLERK_JWT_ISSUER_DOMAIN` & Redeploy:**
   Update the Convex environment variable to match the new Clerk instance used by `apps/user-dashboard`, redeploy Convex, and verify an existing account's profile, onboarding state, and payout history after signing in:
   ```bash
   npx convex env set CLERK_JWT_ISSUER_DOMAIN "https://<new>.clerk.accounts.dev" --prod
   npx convex deploy
   ```
6. **Issuer Cutover Rollback:**
   To roll back to the previous issuer, freeze writes, run `migrations:reconcileIssuerIdentities` in reverse (`fromIssuer: new`, `toIssuer: old`, with inverted `subjectMappings` if subjects changed), set `CLERK_JWT_ISSUER_DOMAIN` back to the old issuer, and run `npx convex deploy`. Any brand-new accounts created exclusively under the new issuer during the window will be reported in `skippedUnmappedUsers` (when using `subjectMappings`) or reconciled cleanly without overwriting existing records.

## Rollback & Forward Recovery Policy
- Because v1.0 writes `users.workerToken` and optional `zones.tier` (and deletes legacy KYC storage files), rolling back directly to the pre-v1.0 schema will fail validation unless you keep a compatible rollback schema accepting optional `workerToken` and `zones.tier`.
- Preferred operational path after Stage 3 is **forward recovery** (fixing forward while retaining the tightened UIDAI-compliant schema).

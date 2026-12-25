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
Confirm `CLERK_JWT_ISSUER_DOMAIN` is already set on the target deployment (see Prerequisite above; retain the current issuer while upgrading an existing deployment unless performing the Clerk Issuer Cutover procedure below). Before pushing the tightened schema, temporarily deploy `migrations.ts` alongside an intermediate schema that marks legacy `users` fields optional (`v.optional(v.any())`) so `npx convex deploy` publishes `migrations:stripLegacyUserFields`, `migrations:verifyLegacyCleanupComplete`, `migrations:backfillZoneTiers`, `migrations:reconcileIssuerIdentities`, `migrations:reconcileSandboxPayoutSubjects`, and `migrations:verifyIssuerReconciliationComplete` without failing validation on existing records.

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

1. **Drain Producers, Freeze ALL Convex Writes (Including Existing Sessions), & Take a Snapshot Backup:**
   - Drain all in-flight privileged payout producer writes (`payments:recordSandboxPayout`) and wait for every pending acknowledgment before mutating subjects. `payments:recordSandboxPayout` intentionally enforces strict `existing.userId === args.userId` idempotency validation; rebinding a payout's `userId` while an unacknowledged pre-cutover producer request is still retrying will reject the old-subject retry as a conflicting payload unless drained first (and updated on the producer side before resuming).
   - Enable the backend write-freeze guard so **existing signed-in browser sessions** (including reload-triggered `users:storeUser` calls, `completeOnboarding`, `updateProfile`, and `payments:recordSandboxPayout`) cannot create new old-issuer rows during reconciliation, verification, or the issuer switch:
     ```bash
     npx convex env set CONVEX_WRITE_FREEZE true --prod
     ```
     Keep `CONVEX_WRITE_FREEZE=true` enabled continuously from snapshot export through Step 5 (issuer deployment and verification).
   - **Pause Clerk Onboarding Writes Separately & Reconcile Clerk Metadata:** `CONVEX_WRITE_FREEZE=true` freezes Convex mutations ONLY and does NOT prevent the dashboard's `completeOnboarding` Server Action from modifying Clerk `publicMetadata` (`onboardingComplete`, `selectedZones`, etc.) on the old Clerk account. Before switching accounts, pause/maintenance-gate dashboard onboarding traffic so no Clerk metadata writes occur during the cutover, and reconcile each old Clerk account's onboarding metadata (`onboardingComplete`, selected zones, and worker preferences) into the corresponding target Clerk account before resuming traffic.
   - Export a snapshot backup:
     ```bash
     npx convex export --prod --path backup-pre-issuer-cutover.zip
     ```

2. **Dry-Run Inventory (Read-Only):**
   Choose the explicit cutover mode and paginate `migrations:reconcileIssuerIdentities` with `dryRun: true` (repeat with `continueCursor` until `isDone === true`) to inspect `pageReconciledUsers`, `conflictingUserIds`, `skippedMismatchedClerkId`, and `skippedUnmappedUsers`:
   - **Subject-preserving cutover** (Clerk `user_*` subject IDs stay identical, e.g. dev -> prod custom domain):
     ```bash
     npx convex run --prod migrations:reconcileIssuerIdentities '{"fromIssuer":"https://<old>.clerk.accounts.dev","toIssuer":"https://<new>.clerk.accounts.dev","mode":"same_subject","dryRun":true,"batchSize":100,"cursor":null}'
     ```
   - **Subject-changing cutover** (Clerk subjects change across tenants):
     1. **Complete Payout-Subject & User Inventory First:** Extract every distinct `userId` from `sandboxPayouts` and every `clerkId`/`tokenIdentifier` from `users` in `backup-pre-issuer-cutover.zip` BEFORE building `subjectMappings`, and resolve every old subject (including payout-only workers who have no `users` profile row) into an operator-verified, disjoint `subjectMappings` array (overlapping changed targets such as `a->b` with `b->c` are rejected).
     2. Dry-run BOTH `migrations:reconcileIssuerIdentities` (across every `users` page) AND `migrations:reconcileSandboxPayoutSubjects` (across every `sandboxPayouts` page). Confirm `skippedUnmappedUsers` is empty (`[]`) on every user page AND `pageUnmappedPayoutSubjects` is empty (`[]`) on every payout page before proceeding to live execution (`reconcileSandboxPayoutSubjects` skips any `userId` absent from `subjectMappings` and surfaces it in `pageUnmappedPayoutSubjects` so omitted payout-only owners are caught before live writes):
     ```bash
     npx convex run --prod migrations:reconcileIssuerIdentities '{"fromIssuer":"https://<old>.clerk.accounts.dev","toIssuer":"https://<new>.clerk.accounts.dev","mode":"mapped_subjects","dryRun":true,"batchSize":100,"cursor":null,"subjectMappings":[{"fromSubject":"user_old_1","toSubject":"user_new_1"}]}'

     npx convex run --prod migrations:reconcileSandboxPayoutSubjects '{"dryRun":true,"batchSize":100,"cursor":null,"subjectMappings":[{"fromSubject":"user_old_1","toSubject":"user_new_1"}]}'
     ```

3. **Execute Live Cursor-Paginated Reconciliation:**
   - **Subject-preserving cutover (`mode: "same_subject"`):** Re-run with `dryRun: false` across every page until `isDone === true` and `conflictingUserIds` / `skippedMismatchedClerkId` are empty:
     ```bash
     npx convex run --prod migrations:reconcileIssuerIdentities '{"fromIssuer":"https://<old>.clerk.accounts.dev","toIssuer":"https://<new>.clerk.accounts.dev","mode":"same_subject","dryRun":false,"batchSize":100,"cursor":null}'
     ```
   - **Subject-changing cutover (`mode: "mapped_subjects"`):** Pass the **exact same `subjectMappings`** on **every live page** of `reconcileIssuerIdentities` AND on **every live page** of `reconcileSandboxPayoutSubjects` until both return `isDone === true` with zero unresolved conflicts or unmapped users:
     ```bash
     npx convex run --prod migrations:reconcileIssuerIdentities '{"fromIssuer":"https://<old>.clerk.accounts.dev","toIssuer":"https://<new>.clerk.accounts.dev","mode":"mapped_subjects","dryRun":false,"batchSize":100,"cursor":null,"subjectMappings":[{"fromSubject":"user_old_1","toSubject":"user_new_1"}]}'

     npx convex run --prod migrations:reconcileSandboxPayoutSubjects '{"dryRun":false,"batchSize":100,"cursor":null,"subjectMappings":[{"fromSubject":"user_old_1","toSubject":"user_new_1"}]}'
     ```
   - **Client-Local Browser Storage Limitation (Subject-Changing Cutovers Only):** Client browser receipts (`RideSuraksha_filed_claims_<clerkUserId>`) and payout handles (`RideSuraksha_upi_<clerkUserId>`) are intentionally scoped per Clerk subject in browser `localStorage` and are never auto-adopted across different subjects on shared browsers. Subject-preserving cutovers (`mode: "same_subject"`) retain client-local history automatically; before a subject-changing cutover (`mode: "mapped_subjects"`), advise affected workers to note/export any browser-local sandbox receipts they wish to keep, and update any privileged payout producer subject mappings before resuming writes.

4. **Verify Zero Remaining Old-Issuer Profiles (Every Page) & Zero Leftover Old-Subject Payouts:**
   Iterate `migrations:verifyIssuerReconciliationComplete` across **every page** (`continueCursor` until `isDone === true`), confirming `pageRemainingOldIssuerUsers === 0` on every page. Counts are strictly page-scoped. For subject-changing cutovers, pass `oldSubjects` containing **every changed source subject (`fromSubject !== toSubject`)** and **excluding self-mapped subjects (`fromSubject === toSubject`)**, since payouts under a self-mapped subject legitimately remain under that subject. Pass `oldSubjects` on the final page (or every page; the verifier runs the payout scan once when `isDone === true` and returns `payoutCheckPerformed: true` with `remainingOldSubjectPayouts === 0`, or `payoutCheckPerformed: false` and `remainingOldSubjectPayouts: null` when omitted or on intermediate pages). Confirm BOTH `pageUnmappedPayoutSubjects === []` across all `reconcileSandboxPayoutSubjects` pages AND `remainingOldSubjectPayouts === 0` (`payoutCheckPerformed === true`) on the final verifier page:
   ```bash
   # Subject-preserving cutover (repeat until isDone === true; verify pageRemainingOldIssuerUsers === 0 on every page)
   npx convex run --prod migrations:verifyIssuerReconciliationComplete '{"fromIssuer":"https://<old>.clerk.accounts.dev","toIssuer":"https://<new>.clerk.accounts.dev","batchSize":200,"cursor":null}'

   # Subject-changing cutover (pass oldSubjects; verify pageRemainingOldIssuerUsers === 0 on every page AND payoutCheckPerformed === true, remainingOldSubjectPayouts === 0 on the final page)
   npx convex run --prod migrations:verifyIssuerReconciliationComplete '{"fromIssuer":"https://<old>.clerk.accounts.dev","toIssuer":"https://<new>.clerk.accounts.dev","batchSize":200,"cursor":null,"oldSubjects":["user_old_1"]}'
   ```

5. **Switch `CLERK_JWT_ISSUER_DOMAIN`, Deploy, Verify, & Unfreeze Writes:**
   While `CONVEX_WRITE_FREEZE=true` is still active, update `CLERK_JWT_ISSUER_DOMAIN` and deploy Convex (and update `apps/user-dashboard` Clerk keys + privileged producer subject mappings if applicable):
   ```bash
   npx convex env set CLERK_JWT_ISSUER_DOMAIN "https://<new>.clerk.accounts.dev" --prod
   npx convex deploy
   ```
   Verify a real signed-in account can read its existing profile (`users:getProfile`), onboarding state, and payout history (`payments:listUserSandboxPayouts`), then release the write freeze:
   ```bash
   npx convex env remove CONVEX_WRITE_FREEZE --prod
   ```

6. **Mid-Cutover Failure Recovery & Post-Cutover Rollback:**
   - **Mid-Cutover Failure After Live Pages Commit (Before Unfreezing):** Once any live page of `reconcileIssuerIdentities` or `reconcileSandboxPayoutSubjects` commits, restoring the old issuer or previous deployment alone will miss the already-moved profiles and payouts. **DO NOT remove `CONVEX_WRITE_FREEZE=true` in a partially migrated state** (unfreezing lets the old `storeUser` path create blank old-issuer profiles that conflict with reverse reconciliation). Instead, while `CONVEX_WRITE_FREEZE=true` stays enabled, either:
     - **Fix forward:** resolve the deployment error, finish any remaining live migration pages (`reconcileIssuerIdentities` and, for `mapped_subjects`, `reconcileSandboxPayoutSubjects` with `pageUnmappedPayoutSubjects === []`), complete Step 4 verification (including `oldSubjects` for every changed source subject on `mapped_subjects`), deploy the target issuer and matching dashboard Clerk keys, **for subject-changing cutovers update the privileged payout producer's recipient mappings and verify they point to the target subjects (including when the failure occurred before Step 5)**, verify signed-in profile/payout continuity through the User Dashboard, and only then remove `CONVEX_WRITE_FREEZE` and resume producer writes; OR
     - **Abort cleanly while frozen:** run `migrations:reconcileIssuerIdentities` in reverse (`fromIssuer: new`, `toIssuer: old`, using inverted `subjectMappings` for `mapped_subjects`) and, for subject-changing cutovers, run `migrations:reconcileSandboxPayoutSubjects` with inverted `subjectMappings` across every page confirming `pageUnmappedPayoutSubjects === []` on every page (or restore from `backup-pre-issuer-cutover.zip`); iterate `migrations:verifyIssuerReconciliationComplete` across every page (passing every changed new-issuer subject, excluding self-mappings, in `oldSubjects` for `mapped_subjects`) and confirm `pageRemainingOldIssuerUsers === 0` on every page AND (for `mapped_subjects`) `payoutCheckPerformed === true` with `remainingOldSubjectPayouts === 0` on the final page; restore `CLERK_JWT_ISSUER_DOMAIN` to the old issuer and run `npx convex deploy`; **if `apps/user-dashboard` Clerk keys (`NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`) were already switched, restore the old dashboard Clerk keys and redeploy the User Dashboard**; **if privileged payout producer subject mappings were updated, restore and verify the producer's active recipient mappings back to the old subjects**; verify real signed-in authentication, `users:getProfile`, onboarding access, and `payments:listUserSandboxPayouts` through the restored User Dashboard; and **only after every check passes**, remove `CONVEX_WRITE_FREEZE` and resume producer writes.
   - **Post-Cutover Rollback & New-Window Account Recovery:** Before rolling back after traffic has resumed under the new issuer, drain all privileged payout producers, pause Clerk onboarding writes, re-enable `CONVEX_WRITE_FREEZE=true`, and **inventory every account created or modified during the new-issuer window** (compare current `users`, `sandboxPayouts`, and new-issuer Clerk user/metadata exports against `backup-pre-issuer-cutover.zip` and pre-cutover Clerk exports):
     - **Risk without mappings (`mode: "same_subject"`):** Running an unmapped reverse pass rewrites non-conflicting new-window profiles to `<oldIssuer>|<newSubject>`, even though no matching account exists in the old Clerk instance, leaving those users **unable to authenticate** to reach their moved profiles, onboarding state, or payout history.
     - **Behavior with mappings (`mode: "mapped_subjects"`):** New-window accounts absent from the inverted `subjectMappings` are skipped (`skippedUnmappedUsers` / `pageUnmappedPayoutSubjects`) and remain bound to the new issuer (inaccessible after switching `CLERK_JWT_ISSUER_DOMAIN` back).
     - **Mandatory Pre-Rollback Requirements:** Before completing rollback, operators MUST complete ALL of the following while `CONVEX_WRITE_FREEZE=true` remains active:
       1. **New-window accounts & reverse Convex migrations:** Either (a) provision verified counterpart accounts in the old Clerk instance and include them in the inverted `subjectMappings` for BOTH `reconcileIssuerIdentities` and `reconcileSandboxPayoutSubjects` (or confirm identical subject IDs exist in the old Clerk instance), OR (b) export and establish an explicit recovery/forward retention path for those new-window accounts rather than blindly rolling back. Then execute `migrations:reconcileIssuerIdentities` in reverse (`fromIssuer: new`, `toIssuer: old`) across every `users` page AND (for subject-changing rollbacks) execute `migrations:reconcileSandboxPayoutSubjects` with the inverted `subjectMappings` across **every `sandboxPayouts` page**, confirming `skippedUnmappedUsers === []` and `pageUnmappedPayoutSubjects === []` on every page.
       2. **Clerk metadata reconciliation for ALL affected accounts (new AND returning):** Copy and verify all new-window Clerk `publicMetadata` changes (`onboardingComplete`, selected zones, worker preferences) back into the old Clerk instance for **both** newly provisioned accounts **and** pre-existing returning workers who completed or updated onboarding during the new-issuer window (because the User Dashboard's route gate evaluates Clerk claims/metadata, not only the Convex profile).
       3. **Verify all reverted users & payouts, then restore Convex, User Dashboard Clerk keys, and privileged producer mappings:** Iterate `migrations:verifyIssuerReconciliationComplete` (`fromIssuer: new`, `toIssuer: old`) across every page, passing **every changed new-issuer subject** (excluding self-mappings) in `oldSubjects` for subject-changing rollbacks, and confirm BOTH `pageRemainingOldIssuerUsers === 0` on every page AND `payoutCheckPerformed === true` with `remainingOldSubjectPayouts === 0` on the final page (do not treat user-only verification or a single signed-in account check as proof that all payouts were reconciled). Then restore `CLERK_JWT_ISSUER_DOMAIN` to the old issuer and run `npx convex deploy`, **restore the old Clerk keys (`NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`) on `apps/user-dashboard` and redeploy the User Dashboard**, and **restore and verify the privileged payout producer's active recipient subject mappings back to the old subjects** (preventing post-rollback fresh credits from being written to obsolete new-issuer subjects).
       4. **Verify end-to-end before unfreezing:** Verify real signed-in authentication, dashboard access (including returning workers whose onboarding completed during the new-issuer window), `users:getProfile`, and `payments:listUserSandboxPayouts` through the restored User Dashboard before removing `CONVEX_WRITE_FREEZE` and resuming producer writes.

## Rollback & Forward Recovery Policy
- Because v1.0 writes `users.workerToken` and optional `zones.tier` (and deletes legacy KYC storage files), rolling back directly to the pre-v1.0 schema will fail validation unless you keep a compatible rollback schema accepting optional `workerToken` and `zones.tier`.
- Preferred operational path after Stage 3 is **forward recovery** (fixing forward while retaining the tightened UIDAI-compliant schema).

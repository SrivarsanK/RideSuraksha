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
Confirm `CLERK_JWT_ISSUER_DOMAIN` is already set on the target deployment (see Prerequisite above; retain the current issuer while upgrading an existing deployment unless performing the Clerk Issuer Cutover procedure below). Before pushing the tightened schema, temporarily deploy `migrations.ts` alongside an intermediate schema that marks legacy `users` fields optional (`v.optional(v.any())`) so `npx convex deploy` publishes `migrations:stripLegacyUserFields`, `migrations:verifyLegacyCleanupComplete`, `migrations:backfillZoneTiers`, `migrations:reconcileIssuerIdentities`, `migrations:reconcileSandboxPayoutSubjects`, `migrations:verifyIssuerReconciliationComplete`, and `migrations:verifySandboxPayoutReconciliationComplete` without failing validation on existing records.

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
     1. **Complete Payout-Subject & User Inventory First:** Extract every distinct `userId` from `sandboxPayouts` and every `clerkId`/`tokenIdentifier` from `users` in `backup-pre-issuer-cutover.zip` BEFORE building `subjectMappings`, and resolve every old subject (including payout-only workers who have no `users` profile row) into an operator-verified, disjoint `subjectMappings` array (overlapping changed targets such as `a->b` with `b->c` are rejected). **Convex 8,192-Element Array Limit:** Convex limits array function arguments to **8,192 elements**. Both `reconcileIssuerIdentities` and `reconcileSandboxPayoutSubjects` require the complete `subjectMappings` array on every page, so dry runs fail validation before any write if `subjectMappings.length > 8,192`. **Stop before live execution if the complete mapping exceeds 8,192 entries** (do not split `subjectMappings` across partial live runs; a table-backed mapping workflow is required above 8,192 mapped subjects).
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

4. **Verify Zero Remaining Old-Issuer Profiles (Every Page) & Zero Leftover Old-Subject Payouts (Every Page):**
   Iterate `migrations:verifyIssuerReconciliationComplete` across **every `users` page** (`continueCursor` until `isDone === true`), confirming `pageRemainingOldIssuerUsers === 0` on every page. Counts are strictly page-scoped and bounded by `batchSize` (max 500).
   - **Subject-preserving cutovers (`mode: "same_subject"`):** Clerk subjects do not change, so only `verifyIssuerReconciliationComplete` is required (do not run `verifySandboxPayoutReconciliationComplete`).
   - **Subject-changing cutovers (`mode: "mapped_subjects"` with at least one changed subject `fromSubject !== toSubject`):** Confirm `pageUnmappedPayoutSubjects === []` across all `reconcileSandboxPayoutSubjects` pages AND iterate `migrations:verifySandboxPayoutReconciliationComplete` across **every `sandboxPayouts` page** (`continueCursor` until `isDone === true`), passing **every changed source subject (`fromSubject !== toSubject`)** and **excluding self-mapped subjects (`fromSubject === toSubject`)** in `oldSubjects`. Confirm `pageRemainingOldSubjectPayouts === 0` on every page. Both verifiers are strictly cursor-paginated so reducing `batchSize` bounds per-invocation database document reads (max 500 rows/page); note that `batchSize` does **not** reduce argument array size, which is subject to Convex's **8,192-element array argument limit** (already bounded by Step 2's 8,192-entry cap on `subjectMappings`; if ever verifying more than 8,192 changed subjects independently, split `oldSubjects` into chunks of at most 8,192 subjects and iterate every `sandboxPayouts` page once per chunk until all chunks report `pageRemainingOldSubjectPayouts === 0` on every page).
   ```bash
   # All cutovers: paginate users until isDone === true; verify pageRemainingOldIssuerUsers === 0 on every page
   npx convex run --prod migrations:verifyIssuerReconciliationComplete '{"fromIssuer":"https://<old>.clerk.accounts.dev","toIssuer":"https://<new>.clerk.accounts.dev","batchSize":200,"cursor":null}'

   # Subject-changing cutovers only (when at least one subject changed): paginate sandboxPayouts until isDone === true; verify pageRemainingOldSubjectPayouts === 0 on every page
   npx convex run --prod migrations:verifySandboxPayoutReconciliationComplete '{"oldSubjects":["user_old_1"],"batchSize":200,"cursor":null}'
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
     - **Fix forward:** resolve the deployment error, finish any remaining live migration pages (`reconcileIssuerIdentities` and, for `mapped_subjects`, `reconcileSandboxPayoutSubjects` with `pageUnmappedPayoutSubjects === []`), complete Step 4 paginated verification (`verifyIssuerReconciliationComplete` across every `users` page and, when any subject changed, `verifySandboxPayoutReconciliationComplete` across every `sandboxPayouts` page for every changed source subject), deploy the target issuer and matching dashboard Clerk keys, **for subject-changing cutovers update the privileged payout producer's recipient mappings and verify they point to the target subjects (including when the failure occurred before Step 5)**, verify signed-in profile/payout continuity through the User Dashboard, and only then remove `CONVEX_WRITE_FREEZE` and resume producer writes; OR
     - **Abort cleanly while frozen:** run `migrations:reconcileIssuerIdentities` in reverse (`fromIssuer: new`, `toIssuer: old`, using inverted `subjectMappings` for `mapped_subjects`) and, for subject-changing cutovers, run `migrations:reconcileSandboxPayoutSubjects` with inverted `subjectMappings` across every page confirming `pageUnmappedPayoutSubjects === []` on every page (or restore from `backup-pre-issuer-cutover.zip`); iterate `migrations:verifyIssuerReconciliationComplete` (`fromIssuer: new`, `toIssuer: old`) across every `users` page confirming `pageRemainingOldIssuerUsers === 0` on every page; **only when at least one subject changed**, also iterate `migrations:verifySandboxPayoutReconciliationComplete` across every `sandboxPayouts` page passing every changed new-issuer subject (excluding self-mappings) in `oldSubjects` and confirming `pageRemainingOldSubjectPayouts === 0` on every page (for subject-preserving aborts, skip the payout scan); restore `CLERK_JWT_ISSUER_DOMAIN` to the old issuer and run `npx convex deploy`; **if `apps/user-dashboard` Clerk keys (`NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`) were already switched, restore the old dashboard Clerk keys and redeploy the User Dashboard**; **if privileged payout producer subject mappings were updated, restore and verify the producer's active recipient mappings back to the old subjects**; verify real signed-in authentication, `users:getProfile`, onboarding access, and `payments:listUserSandboxPayouts` through the restored User Dashboard; and **only after every check passes**, remove `CONVEX_WRITE_FREEZE` and resume producer writes.
   - **Post-Cutover Rollback & New-Window Account Recovery:** Before rolling back after traffic has resumed under the new issuer, drain all privileged payout producers, pause Clerk onboarding writes, re-enable `CONVEX_WRITE_FREEZE=true`, and **inventory every distinct active subject across BOTH live `users` and `sandboxPayouts` tables** (comparing current live `users`, `sandboxPayouts`, and new-issuer Clerk user/metadata exports against `backup-pre-issuer-cutover.zip` and pre-cutover Clerk exports). This inventory MUST include **both** accounts newly created during the new-issuer window **and** pre-existing Clerk accounts that had neither a Convex `users` row nor a `sandboxPayouts` row at the forward snapshot and received their first profile or payout during the new-issuer window (so they were absent from the original forward `subjectMappings`):
     - **Risk without mappings (`mode: "same_subject"`):** Running an unmapped reverse pass rewrites non-conflicting new-window profiles to `<oldIssuer>|<newSubject>`, even though no matching account exists in the old Clerk instance, leaving those users **unable to authenticate** to reach their moved profiles, onboarding state, or payout history.
     - **Behavior with mappings (`mode: "mapped_subjects"`):** Any live `users` or `sandboxPayouts` subject absent from the inverted `subjectMappings` (including newly created accounts AND pre-existing Clerk accounts with newly created Convex state) is skipped (`skippedUnmappedUsers` / `pageUnmappedPayoutSubjects`) and remains bound to the new issuer (inaccessible after switching `CLERK_JWT_ISSUER_DOMAIN` back).
     - **Mandatory Pre-Rollback Requirements:** Before completing rollback, operators MUST complete ALL of the following while `CONVEX_WRITE_FREEZE=true` remains active:
       1. **Disposition every active unmapped subject in either live table first, then dry-run and execute reverse Convex migrations:** Every live subject in `users` or `sandboxPayouts` that is not already covered by the inverted original `subjectMappings` (both newly created accounts and pre-existing Clerk accounts with newly created Convex profiles or payouts) MUST be dispositioned **before** running reverse migrations and verification:
          - **(a) Counterpart mapping path (keep active under the old issuer):** Link each active subject to its verified counterpart account in the old Clerk instance (reusing its existing old Clerk account if pre-existing, or provisioning a verified counterpart in the old Clerk instance if newly created; for `same_subject`, confirm the identical subject ID exists in the old Clerk instance), add every such subject to the inverted `subjectMappings` for BOTH `reconcileIssuerIdentities` and `reconcileSandboxPayoutSubjects` (when using `mapped_subjects`, confirming total `subjectMappings.length <= 8,192` and stopping before live writes if exceeded), and copy their Clerk `publicMetadata` in Step 2 below; OR
          - **(b) Archive-and-remove retention path (defer for future forward recovery without mapping into the old Clerk instance):** Export each retained account's `users` document, any associated `sandboxPayouts` documents, and its new-issuer Clerk user/metadata record into a durable offline retention archive. Then, **before running reverse migrations or verification**, **selectively delete ONLY those exact archived `users` and `sandboxPayouts` document IDs** from the live Convex deployment while `CONVEX_WRITE_FREEZE=true`. **Do not restore `backup-pre-issuer-cutover.zip` as a per-account archive mechanism**, because replacing the live tables discards new-window `users` and `sandboxPayouts` rows for path-(a) and returning accounts selected to remain active. **Do not leave retained rows in the live Convex tables**, as leaving them in place causes non-empty `skippedUnmappedUsers` / `pageUnmappedPayoutSubjects` and non-zero `pageRemainingOldIssuerUsers` (or under `same_subject`, rebinds them onto non-existent old-issuer accounts). **Prevent blank-profile recreation after unfreezing:** for any path-(b) account that still has a pre-existing account in the old Clerk instance, persistently ban the old Clerk user while `CONVEX_WRITE_FREEZE=true` is active (do not use a temporary Clerk lock that expires automatically), omit the account from active privileged payout producer recipients until forward recovery completes, and keep `CONVEX_WRITE_FREEZE=true` enabled until at least the configured old-issuer `convex` JWT template lifetime plus clock-skew allowance has elapsed after banning (because Convex validates previously issued JWTs statelessly without checking Clerk session revocation) before removing `CONVEX_WRITE_FREEZE` in Step 4; otherwise choose path (a) to preserve its active profile under the old issuer.
          - **Dry-run then execute reverse Convex migrations after dispositioning:** First dry-run (`dryRun: true`) `migrations:reconcileIssuerIdentities` in reverse (`fromIssuer: new`, `toIssuer: old`) across every `users` page and (for subject-changing rollbacks) `migrations:reconcileSandboxPayoutSubjects` with the complete inverted `subjectMappings` across every `sandboxPayouts` page, confirming `skippedUnmappedUsers === []`, `pageUnmappedPayoutSubjects === []`, and zero conflicts on every page before writing. Then re-run with `dryRun: false` across every `users` page (and every `sandboxPayouts` page for subject-changing rollbacks), confirming the same zero-unmapped and zero-conflict invariants on every page. (Because any archived path-(b) rows were selectively deleted by document ID from the live tables, both `skippedUnmappedUsers === []` and `pageUnmappedPayoutSubjects === []` pass without mapping retained accounts through the reverse migration and without disturbing path-(a) or returning workers' live rows.)
       2. **Clerk metadata reconciliation for ALL active reverted accounts (mapped new-window AND returning):** Copy and verify all new-window Clerk `publicMetadata` changes (`onboardingComplete`, selected zones, worker preferences) back into the old Clerk instance for **both** path-(a) newly provisioned accounts **and** pre-existing returning workers who completed or updated onboarding during the new-issuer window (because the User Dashboard's route gate evaluates Clerk claims/metadata, not only the Convex profile).
       3. **Verify all reverted users (& changed-subject payouts when applicable), then restore Convex, User Dashboard Clerk keys, and privileged producer mappings:**
          - Iterate `migrations:verifyIssuerReconciliationComplete` (`fromIssuer: new`, `toIssuer: old`) across **every `users` page**, confirming `pageRemainingOldIssuerUsers === 0` on every page.
          - **Only for subject-changing rollbacks** (when at least one subject changed, `fromSubject !== toSubject`): ALSO iterate `migrations:verifySandboxPayoutReconciliationComplete` across **every `sandboxPayouts` page**, passing **every changed new-issuer subject** (excluding self-mappings; and if path (b) removed accounts with payouts, optionally including those archived subjects as well, chunking `oldSubjects` into slices of at most 8,192 subjects and iterating every `sandboxPayouts` page per chunk if over 8,192) in `oldSubjects`, and confirm `pageRemainingOldSubjectPayouts === 0` on every page (do not treat user-only verification or a single signed-in account check as proof that all payouts were reconciled).
          - **For subject-preserving rollbacks** (no subjects changed): do **not** require a payout scan across unchanged subjects; retain the `verifyIssuerReconciliationComplete` user check across every page (and if path (b) archived and selectively deleted new-window `sandboxPayouts` rows, run `verifySandboxPayoutReconciliationComplete` with only those archived subjects, chunked at `<= 8,192` if needed, to confirm zero archived payout rows remain).
          - Restore `CLERK_JWT_ISSUER_DOMAIN` to the old issuer and run `npx convex deploy`, **restore the old Clerk keys (`NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`) on `apps/user-dashboard` and redeploy the User Dashboard**, and **restore and verify the privileged payout producer's active recipient subject mappings back to the old subjects** (preventing post-rollback fresh credits from being written to obsolete new-issuer subjects).
       4. **Verify end-to-end before unfreezing:** Verify real signed-in authentication, dashboard access (including returning workers whose onboarding completed during the new-issuer window), `users:getProfile`, and `payments:listUserSandboxPayouts` through the restored User Dashboard before removing `CONVEX_WRITE_FREEZE` and resuming producer writes.

## Rollback & Forward Recovery Policy
- Because v1.0 writes `users.workerToken` and optional `zones.tier` (and deletes legacy KYC storage files), rolling back directly to the pre-v1.0 schema will fail validation unless you keep a compatible rollback schema accepting optional `workerToken` and `zones.tier`.
- Preferred operational path after Stage 3 is **forward recovery** (fixing forward while retaining the tightened UIDAI-compliant schema).

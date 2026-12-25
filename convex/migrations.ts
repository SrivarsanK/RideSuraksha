import { internalMutation, internalQuery } from "./_generated/server";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import {
  classifySandboxPayoutSubject,
  normalizeClerkIssuerDomain,
  normalizeOldSubjects,
  planUserIssuerReconciliation,
  validateSubjectMappings,
} from "./issuer";

const LEGACY_USER_FIELDS = [
  "aadhar",
  "partnerId",
  "mobile",
  "upiId",
  "pancardStorageId",
  "selfieStorageId",
] as const;

const LEGACY_STORAGE_FIELDS = ["pancardStorageId", "selfieStorageId"] as const;

/**
 * Cursor-paginated pre-deploy cleanup migration for existing Convex deployments.
 *
 * See `docs/CONVEX-STAGED-MIGRATION.md` for the exact two-stage deployment sequence
 * (Stage 1: deploy compatible schema + this migration; Stage 2: paginate until `isDone === true`
 * and `verifyLegacyCleanupComplete` returns `remainingLegacyUsers === 0`; Stage 3: push tightened schema).
 *
 * Storage deletion policy:
 * Each `pancardStorageId` / `selfieStorageId` is verified against `_storage` (`ctx.db.system.get`).
 * If the file exists, `ctx.storage.delete` is awaited; if deletion fails unexpectedly, we retain
 * the user's storage reference intact and skip patching that user (`failedUserIds`) so no storage
 * object reference is ever discarded without verified deletion.
 */
export const stripLegacyUserFields = internalMutation({
  args: {
    batchSize: v.optional(v.number()),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args) => {
    const limit = Math.min(Math.max(args.batchSize ?? 100, 1), 500);
    const page = await ctx.db.query("users").paginate({
      numItems: limit,
      cursor: args.cursor ?? null,
    });

    let cleaned = 0;
    let filesDeleted = 0;
    const failedUserIds: string[] = [];

    for (const user of page.page) {
      const record = user as Record<string, unknown>;
      const patch: Record<string, undefined> = {};
      let dirty = false;
      let storageDeleteFailed = false;

      for (const field of LEGACY_STORAGE_FIELDS) {
        const storageVal = record[field];
        if (typeof storageVal === "string" && storageVal.length > 0) {
          const storageId = storageVal as Id<"_storage">;
          const meta = await ctx.db.system.get(storageId);
          if (meta !== null) {
            try {
              await ctx.storage.delete(storageId);
              filesDeleted += 1;
            } catch {
              // Retain the reference and skip patching this user so the file can be retried safely.
              storageDeleteFailed = true;
              break;
            }
          }
          patch[field] = undefined;
          dirty = true;
        } else if (field in record && storageVal !== undefined) {
          patch[field] = undefined;
          dirty = true;
        }
      }

      if (storageDeleteFailed) {
        failedUserIds.push(String(user._id));
        continue;
      }

      for (const field of LEGACY_USER_FIELDS) {
        if (
          field !== "pancardStorageId" &&
          field !== "selfieStorageId" &&
          field in record &&
          record[field] !== undefined
        ) {
          patch[field] = undefined;
          dirty = true;
        }
      }

      if (dirty) {
        await ctx.db.patch(user._id, patch as never);
        cleaned += 1;
      }
    }

    return {
      inspected: page.page.length,
      cleaned,
      filesDeleted,
      failedUserIds,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

/**
 * Verifies full-table completion of `stripLegacyUserFields` before tightening the Convex schema.
 */
export const verifyLegacyCleanupComplete = internalQuery({
  args: {
    batchSize: v.optional(v.number()),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args) => {
    const limit = Math.min(Math.max(args.batchSize ?? 200, 1), 500);
    const page = await ctx.db.query("users").paginate({
      numItems: limit,
      cursor: args.cursor ?? null,
    });

    let remainingLegacyUsers = 0;
    for (const user of page.page) {
      const record = user as Record<string, unknown>;
      if (LEGACY_USER_FIELDS.some((field) => field in record && record[field] !== undefined)) {
        remainingLegacyUsers += 1;
      }
    }

    return {
      inspected: page.page.length,
      remainingLegacyUsers,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

/**
 * Cursor-paginated backfill for `zones.tier` on pre-existing zone documents.
 */
export const backfillZoneTiers = internalMutation({
  args: {
    defaultTier: v.optional(v.string()),
    batchSize: v.optional(v.number()),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args) => {
    const fallbackTier = args.defaultTier ?? "ORANGE";
    const limit = Math.min(Math.max(args.batchSize ?? 100, 1), 500);
    const page = await ctx.db.query("zones").paginate({
      numItems: limit,
      cursor: args.cursor ?? null,
    });

    let updated = 0;
    for (const zone of page.page) {
      if (!zone.tier) {
        await ctx.db.patch(zone._id, { tier: fallbackTier });
        updated += 1;
      }
    }
    return {
      inspected: page.page.length,
      updated,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

/**
 * Operator-controlled, cursor-paginated reconciliation for switching a stateful
 * Convex deployment from one Clerk issuer domain to another without orphaning
 * existing user profiles and onboarding state.
 *
 * - Pass `mode: "same_subject"` when Clerk `sub` IDs (`user_*`) are preserved across
 *   the issuer switch (e.g. Clerk dev -> prod custom domain promotion).
 * - Pass `mode: "mapped_subjects"` with an explicit disjoint `subjectMappings` array
 *   on EVERY dry-run and live page when Clerk subjects change across tenants, and also
 *   run `migrations:reconcileSandboxPayoutSubjects` with the same `subjectMappings` so
 *   all `sandboxPayouts` rows (including those without a `users` row) are rebound.
 * - Note on client-local storage: browser receipts (`RideSuraksha_filed_claims_<clerkUserId>`)
 *   are intentionally scoped per Clerk subject in browser `localStorage` and are never
 *   auto-adopted across different subjects. See `docs/CONVEX-STAGED-MIGRATION.md`.
 */
export const reconcileIssuerIdentities = internalMutation({
  args: {
    fromIssuer: v.string(),
    toIssuer: v.string(),
    mode: v.union(v.literal("same_subject"), v.literal("mapped_subjects")),
    dryRun: v.optional(v.boolean()),
    batchSize: v.optional(v.number()),
    cursor: v.optional(v.union(v.string(), v.null())),
    subjectMappings: v.optional(
      v.array(
        v.object({
          fromSubject: v.string(),
          toSubject: v.string(),
        }),
      ),
    ),
  },
  handler: async (ctx, args) => {
    const normalizedFromIssuer = normalizeClerkIssuerDomain(
      args.fromIssuer,
      "fromIssuer",
    );
    const normalizedToIssuer = normalizeClerkIssuerDomain(
      args.toIssuer,
      "toIssuer",
    );
    if (normalizedFromIssuer === normalizedToIssuer) {
      throw new Error("fromIssuer and toIssuer must be different Clerk issuers");
    }

    let subjectMap: Map<string, string> | undefined;
    if (args.mode === "mapped_subjects") {
      if (!args.subjectMappings || args.subjectMappings.length === 0) {
        throw new Error(
          "subjectMappings must be non-empty when mode is 'mapped_subjects'",
        );
      }
      subjectMap = validateSubjectMappings(args.subjectMappings);
    } else if (args.subjectMappings && args.subjectMappings.length > 0) {
      throw new Error(
        "subjectMappings must be omitted when mode is 'same_subject'",
      );
    }

    const dryRun = args.dryRun ?? false;
    const limit = Math.min(Math.max(args.batchSize ?? 100, 1), 200);
    const page = await ctx.db.query("users").paginate({
      numItems: limit,
      cursor: args.cursor ?? null,
    });

    let pageReconciledUsers = 0;
    const conflictingUserIds: string[] = [];
    const skippedMismatchedClerkId: string[] = [];
    const skippedUnmappedUsers: string[] = [];
    const claimedTargets = new Set<string>();
    const claimedSubjects = new Set<string>();
    const now = Date.now();

    for (const user of page.page) {
      const plan = planUserIssuerReconciliation({
        tokenIdentifier: user.tokenIdentifier,
        clerkId: user.clerkId,
        normalizedFromIssuer,
        normalizedToIssuer,
        subjectMap,
      });

      if (plan.action === "ignore") {
        continue;
      }
      if (plan.action === "skip_mismatched_clerk_id") {
        skippedMismatchedClerkId.push(String(user._id));
        continue;
      }
      if (plan.action === "skip_unmapped_subject") {
        skippedUnmappedUsers.push(String(user._id));
        continue;
      }

      const { nextTokenIdentifier, oldSubject, newSubject } = plan;

      if (
        claimedTargets.has(nextTokenIdentifier) ||
        (newSubject !== oldSubject && claimedSubjects.has(newSubject))
      ) {
        conflictingUserIds.push(String(user._id));
        continue;
      }

      const existingTarget = await ctx.db
        .query("users")
        .withIndex("by_tokenIdentifier", (q) =>
          q.eq("tokenIdentifier", nextTokenIdentifier),
        )
        .first();
      if (existingTarget !== null && existingTarget._id !== user._id) {
        conflictingUserIds.push(String(user._id));
        continue;
      }

      if (newSubject !== oldSubject) {
        const existingSubjectOwner = await ctx.db
          .query("users")
          .withIndex("by_clerkId", (q) => q.eq("clerkId", newSubject))
          .first();
        if (
          existingSubjectOwner !== null &&
          existingSubjectOwner._id !== user._id
        ) {
          conflictingUserIds.push(String(user._id));
          continue;
        }
      }

      if (!dryRun) {
        await ctx.db.patch(user._id, {
          tokenIdentifier: nextTokenIdentifier,
          clerkId: newSubject,
          updatedAt: now,
        });
      }

      claimedTargets.add(nextTokenIdentifier);
      claimedSubjects.add(newSubject);
      pageReconciledUsers += 1;
    }

    return {
      dryRun,
      mode: args.mode,
      fromIssuer: normalizedFromIssuer,
      toIssuer: normalizedToIssuer,
      pageInspectedUsers: page.page.length,
      pageReconciledUsers,
      conflictingUserIds,
      skippedMismatchedClerkId,
      skippedUnmappedUsers,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

/**
 * Operator-controlled, cursor-paginated migration over `sandboxPayouts` for
 * subject-changing Clerk cutovers (`mode: "mapped_subjects"`). Scanning `sandboxPayouts`
 * directly guarantees payouts are rebound even for mapped subjects that do not have
 * a `users` profile row, while keeping per-page writes strictly bounded.
 *
 * Drain and confirm all in-flight privileged payout producer writes before running
 * this migration under `CONVEX_WRITE_FREEZE=true` so pre-cutover retries do not collide
 * with `payments:recordSandboxPayout`'s strict `userId` idempotency check.
 */
export const reconcileSandboxPayoutSubjects = internalMutation({
  args: {
    subjectMappings: v.array(
      v.object({
        fromSubject: v.string(),
        toSubject: v.string(),
      }),
    ),
    dryRun: v.optional(v.boolean()),
    batchSize: v.optional(v.number()),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args) => {
    if (args.subjectMappings.length === 0) {
      throw new Error("subjectMappings must be non-empty");
    }
    const subjectMap = validateSubjectMappings(args.subjectMappings);
    const targetSubjects = new Set(subjectMap.values());
    const dryRun = args.dryRun ?? false;
    const limit = Math.min(Math.max(args.batchSize ?? 100, 1), 200);
    const page = await ctx.db.query("sandboxPayouts").paginate({
      numItems: limit,
      cursor: args.cursor ?? null,
    });

    let pageReconciledPayouts = 0;
    const unmappedSubjects = new Set<string>();
    const now = Date.now();
    for (const payout of page.page) {
      const decision = classifySandboxPayoutSubject(
        payout.userId,
        subjectMap,
        targetSubjects,
      );
      if (decision.action === "rebind") {
        if (!dryRun) {
          await ctx.db.patch(payout._id, {
            userId: decision.toSubject,
            updatedAt: now,
          });
        }
        pageReconciledPayouts += 1;
      } else if (decision.action === "unmapped") {
        unmappedSubjects.add(decision.userId);
      }
    }

    return {
      dryRun,
      pageInspectedPayouts: page.page.length,
      pageReconciledPayouts,
      pageUnmappedPayoutSubjects: Array.from(unmappedSubjects),
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

/**
 * Page-scoped, bounded verifier for `reconcileIssuerIdentities` over `users`.
 *
 * IMPORTANT: `pageInspectedUsers`, `pageRemainingOldIssuerUsers`, and `pageTargetIssuerUsers`
 * cover ONLY the current `users` page (`page.page`, bounded by `batchSize`, max 500).
 * Operators must iterate every page using `continueCursor` until `isDone === true` and
 * confirm `pageRemainingOldIssuerUsers === 0` on every page.
 *
 * For subject-changing cutovers or rollbacks (where at least one subject changed), also
 * paginate `verifySandboxPayoutReconciliationComplete` across `sandboxPayouts`.
 */
export const verifyIssuerReconciliationComplete = internalQuery({
  args: {
    fromIssuer: v.string(),
    toIssuer: v.string(),
    batchSize: v.optional(v.number()),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args) => {
    const normalizedFromIssuer = normalizeClerkIssuerDomain(
      args.fromIssuer,
      "fromIssuer",
    );
    const normalizedToIssuer = normalizeClerkIssuerDomain(
      args.toIssuer,
      "toIssuer",
    );
    if (normalizedFromIssuer === normalizedToIssuer) {
      throw new Error("fromIssuer and toIssuer must be different Clerk issuers");
    }

    const fromPrefix = `${normalizedFromIssuer}|`;
    const toPrefix = `${normalizedToIssuer}|`;
    const requested = args.batchSize;
    const limit =
      typeof requested === "number" && Number.isFinite(requested)
        ? Math.min(Math.max(Math.trunc(requested), 1), 500)
        : 200;
    const page = await ctx.db.query("users").paginate({
      numItems: limit,
      cursor: args.cursor ?? null,
    });

    let pageRemainingOldIssuerUsers = 0;
    let pageTargetIssuerUsers = 0;
    for (const user of page.page) {
      if (user.tokenIdentifier.startsWith(fromPrefix)) {
        pageRemainingOldIssuerUsers += 1;
      } else if (user.tokenIdentifier.startsWith(toPrefix)) {
        pageTargetIssuerUsers += 1;
      }
    }

    return {
      pageInspectedUsers: page.page.length,
      pageRemainingOldIssuerUsers,
      pageTargetIssuerUsers,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

/**
 * Cursor-paginated, strictly page-bounded verifier for `reconcileSandboxPayoutSubjects`
 * over `sandboxPayouts`.
 *
 * Reads at most `batchSize` (max 500) `sandboxPayouts` rows per invocation so verification
 * stays bounded by page size regardless of how many subjects changed, avoiding Convex
 * single-transaction read limits. Pass every changed source subject (`fromSubject !== toSubject`,
 * excluding self-mappings) in `oldSubjects` and iterate using `continueCursor` until
 * `isDone === true`, confirming `pageRemainingOldSubjectPayouts === 0` on every page.
 */
export const verifySandboxPayoutReconciliationComplete = internalQuery({
  args: {
    oldSubjects: v.array(v.string()),
    batchSize: v.optional(v.number()),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args) => {
    const oldSubjectSet = normalizeOldSubjects(args.oldSubjects);
    const requested = args.batchSize;
    const limit =
      typeof requested === "number" && Number.isFinite(requested)
        ? Math.min(Math.max(Math.trunc(requested), 1), 500)
        : 200;
    const page = await ctx.db.query("sandboxPayouts").paginate({
      numItems: limit,
      cursor: args.cursor ?? null,
    });

    let pageRemainingOldSubjectPayouts = 0;
    const remainingSubjects = new Set<string>();
    for (const payout of page.page) {
      if (oldSubjectSet.has(payout.userId)) {
        pageRemainingOldSubjectPayouts += 1;
        remainingSubjects.add(payout.userId);
      }
    }

    return {
      pageInspectedPayouts: page.page.length,
      pageRemainingOldSubjectPayouts,
      pageRemainingOldSubjects: Array.from(remainingSubjects),
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

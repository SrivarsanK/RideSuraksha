import { internalMutation, internalQuery } from "./_generated/server";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import {
  normalizeClerkIssuerDomain,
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
 * existing user profiles, onboarding state, or sandbox payout history.
 *
 * Run with `dryRun: true` first to inventory affected users and detect conflicts
 * before mutating production records. See `docs/CONVEX-STAGED-MIGRATION.md`.
 */
export const reconcileIssuerIdentities = internalMutation({
  args: {
    fromIssuer: v.string(),
    toIssuer: v.string(),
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

    const subjectMap =
      args.subjectMappings !== undefined
        ? validateSubjectMappings(args.subjectMappings)
        : undefined;

    const dryRun = args.dryRun ?? false;
    const limit = Math.min(Math.max(args.batchSize ?? 100, 1), 200);
    const page = await ctx.db.query("users").paginate({
      numItems: limit,
      cursor: args.cursor ?? null,
    });

    let reconciledUsers = 0;
    let reconciledPayouts = 0;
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

      const payoutsToRebind =
        newSubject !== oldSubject
          ? await ctx.db
              .query("sandboxPayouts")
              .withIndex("by_userId", (q) => q.eq("userId", oldSubject))
              .collect()
          : [];

      if (!dryRun) {
        await ctx.db.patch(user._id, {
          tokenIdentifier: nextTokenIdentifier,
          clerkId: newSubject,
          updatedAt: now,
        });
        for (const payout of payoutsToRebind) {
          await ctx.db.patch(payout._id, {
            userId: newSubject,
            updatedAt: now,
          });
        }
      }

      claimedTargets.add(nextTokenIdentifier);
      claimedSubjects.add(newSubject);
      reconciledUsers += 1;
      reconciledPayouts += payoutsToRebind.length;
    }

    return {
      dryRun,
      fromIssuer: normalizedFromIssuer,
      toIssuer: normalizedToIssuer,
      inspected: page.page.length,
      reconciledUsers,
      reconciledPayouts,
      conflictingUserIds,
      skippedMismatchedClerkId,
      skippedUnmappedUsers,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

/**
 * Verifies full-table completion of `reconcileIssuerIdentities` before or after
 * switching `CLERK_JWT_ISSUER_DOMAIN` on a stateful Convex deployment.
 */
export const verifyIssuerReconciliationComplete = internalQuery({
  args: {
    fromIssuer: v.string(),
    toIssuer: v.string(),
    batchSize: v.optional(v.number()),
    cursor: v.optional(v.union(v.string(), v.null())),
    oldSubjects: v.optional(v.array(v.string())),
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
    const limit = Math.min(Math.max(args.batchSize ?? 200, 1), 500);
    const page = await ctx.db.query("users").paginate({
      numItems: limit,
      cursor: args.cursor ?? null,
    });

    let remainingOldIssuerUsers = 0;
    let targetIssuerUsers = 0;
    for (const user of page.page) {
      if (user.tokenIdentifier.startsWith(fromPrefix)) {
        remainingOldIssuerUsers += 1;
      } else if (user.tokenIdentifier.startsWith(toPrefix)) {
        targetIssuerUsers += 1;
      }
    }

    let remainingOldSubjectPayouts = 0;
    if (args.oldSubjects && args.oldSubjects.length > 0) {
      for (const oldSubject of new Set(args.oldSubjects)) {
        const trimmed = oldSubject.trim();
        if (!trimmed) continue;
        const leftover = await ctx.db
          .query("sandboxPayouts")
          .withIndex("by_userId", (q) => q.eq("userId", trimmed))
          .collect();
        remainingOldSubjectPayouts += leftover.length;
      }
    }

    return {
      inspected: page.page.length,
      remainingOldIssuerUsers,
      targetIssuerUsers,
      remainingOldSubjectPayouts,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

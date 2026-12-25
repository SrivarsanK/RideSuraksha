import { internalMutation, internalQuery } from "./_generated/server";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";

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

import { internalMutation } from "./_generated/server";
import { v } from "convex/values";

const LEGACY_USER_FIELDS = [
  "aadhar",
  "partnerId",
  "mobile",
  "upiId",
  "pancardStorageId",
  "selfieStorageId",
] as const;

/**
 * Staged pre-deploy migration for existing Convex deployments:
 * Removes deprecated raw-KYC/legacy onboarding fields from existing `users` documents
 * and deletes orphaned legacy storage files before pushing the tightened schema.
 *
 * Run via: `npx convex run migrations:stripLegacyUserFields`
 */
export const stripLegacyUserFields = internalMutation({
  args: {
    batchSize: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const limit = Math.min(Math.max(args.batchSize ?? 100, 1), 500);
    const users = await ctx.db.query("users").take(limit);
    let cleaned = 0;
    let filesDeleted = 0;

    for (const user of users) {
      const record = user as Record<string, unknown>;
      const patch: Record<string, undefined> = {};
      let dirty = false;

      for (const field of LEGACY_USER_FIELDS) {
        if (field in record && record[field] !== undefined) {
          if (
            (field === "pancardStorageId" || field === "selfieStorageId") &&
            typeof record[field] === "string"
          ) {
            try {
              await ctx.storage.delete(record[field] as never);
              filesDeleted += 1;
            } catch {
              // Ignore already-deleted storage objects
            }
          }
          patch[field] = undefined;
          dirty = true;
        }
      }

      if (dirty) {
        await ctx.db.patch(user._id, patch as never);
        cleaned += 1;
      }
    }

    return { inspected: users.length, cleaned, filesDeleted };
  },
});

/**
 * Backfills `tier` on pre-existing `zones` documents that predate the Red/Orange/Green taxonomy.
 */
export const backfillZoneTiers = internalMutation({
  args: {
    defaultTier: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const fallbackTier = args.defaultTier ?? "ORANGE";
    const zones = await ctx.db.query("zones").collect();
    let updated = 0;
    for (const zone of zones) {
      if (!zone.tier) {
        await ctx.db.patch(zone._id, { tier: fallbackTier });
        updated += 1;
      }
    }
    return { inspected: zones.length, updated };
  },
});

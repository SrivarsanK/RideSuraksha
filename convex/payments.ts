import { v } from "convex/values";
import { internalMutation, query } from "./_generated/server";
import { assertConvexWritesEnabled } from "./issuer";

export const getSandboxPayout = query({
  args: { idempotencyKey: v.string() },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;

    const record = await ctx.db
      .query("sandboxPayouts")
      .withIndex("by_idempotencyKey", (q) =>
        q.eq("idempotencyKey", args.idempotencyKey)
      )
      .unique();

    if (!record || record.userId !== identity.subject) return null;
    return record;
  },
});

export const listUserSandboxPayouts = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return [];

    return await ctx.db
      .query("sandboxPayouts")
      .withIndex("by_userId", (q) => q.eq("userId", identity.subject))
      .order("desc")
      .collect();
  },
});

/**
 * Privileged internal mutation: simulated sandbox credits may only be written by
 * the designated Oracle / insurer authority (never directly by arbitrary signed-in workers).
 * Enforces full business identity on idempotent replays.
 */
export const recordSandboxPayout = internalMutation({
  args: {
    userId: v.string(),
    amountInr: v.number(),
    idempotencyKey: v.string(),
    zoneId: v.string(),
    triggerType: v.string(),
  },
  handler: async (ctx, args) => {
    assertConvexWritesEnabled();
    const existing = await ctx.db
      .query("sandboxPayouts")
      .withIndex("by_idempotencyKey", (q) =>
        q.eq("idempotencyKey", args.idempotencyKey)
      )
      .unique();

    if (existing) {
      if (
        existing.userId !== args.userId ||
        existing.amountInr !== args.amountInr ||
        existing.zoneId !== args.zoneId ||
        existing.triggerType !== args.triggerType
      ) {
        throw new Error(
          "Idempotency key is already bound to a different sandbox payout payload"
        );
      }
      return existing._id;
    }

    const now = Date.now();
    return await ctx.db.insert("sandboxPayouts", {
      userId: args.userId,
      amountInr: args.amountInr,
      status: "SIMULATED_CREDITED",
      idempotencyKey: args.idempotencyKey,
      zoneId: args.zoneId,
      triggerType: args.triggerType,
      createdAt: now,
      updatedAt: now,
    });
  },
});

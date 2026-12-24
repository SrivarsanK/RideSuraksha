import { v } from "convex/values";
import { mutation, query } from "./_generated/server";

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

export const recordSandboxPayout = mutation({
  args: {
    amountInr: v.number(),
    idempotencyKey: v.string(),
    zoneId: v.string(),
    triggerType: v.string(),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Not authenticated");

    const existing = await ctx.db
      .query("sandboxPayouts")
      .withIndex("by_idempotencyKey", (q) =>
        q.eq("idempotencyKey", args.idempotencyKey)
      )
      .unique();

    if (existing) {
      if (existing.userId !== identity.subject) {
        throw new Error("Idempotency key belongs to another account");
      }
      return existing._id;
    }

    const now = Date.now();
    return await ctx.db.insert("sandboxPayouts", {
      userId: identity.subject,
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

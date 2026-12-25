import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import { assertConvexWritesEnabled } from "./issuer";

export const getMe = query({
  args: {},
  handler: async (ctx) => {
    return await ctx.auth.getUserIdentity();
  },
});

export const getProfile = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;

    return await ctx.db
      .query("users")
      .withIndex("by_tokenIdentifier", (q) =>
        q.eq("tokenIdentifier", identity.tokenIdentifier)
      )
      .unique();
  },
});

export const storeUser = mutation({
  args: {},
  handler: async (ctx) => {
    assertConvexWritesEnabled();
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      throw new Error("Not authenticated");
    }

    const existing = await ctx.db
      .query("users")
      .withIndex("by_tokenIdentifier", (q) =>
        q.eq("tokenIdentifier", identity.tokenIdentifier)
      )
      .unique();

    if (existing !== null) {
      await ctx.db.patch(existing._id, {
        name: identity.name,
        email: identity.email,
        phone: identity.phoneNumber,
        pictureUrl: identity.pictureUrl,
        updatedAt: Date.now(),
      });
      return existing._id;
    }

    return await ctx.db.insert("users", {
      tokenIdentifier: identity.tokenIdentifier,
      clerkId: identity.subject,
      name: identity.name,
      email: identity.email,
      phone: identity.phoneNumber,
      pictureUrl: identity.pictureUrl,
      onboardingComplete: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  },
});

export const completeOnboarding = mutation({
  args: {
    partner: v.string(),
    workerToken: v.string(),
    contactChannel: v.optional(v.string()),
    permissions: v.object({
      location: v.boolean(),
      notification: v.boolean(),
    }),
    zones: v.array(v.string()),
    sandboxPayoutHandle: v.optional(v.string()),
    policy: v.optional(
      v.object({
        zonesCovered: v.optional(v.number()),
        days: v.optional(v.number()),
        premium: v.optional(v.number()),
        planName: v.optional(v.string()),
        sandboxMode: v.optional(v.boolean()),
      })
    ),
    language: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    assertConvexWritesEnabled();
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Not authenticated");

    const user = await ctx.db
      .query("users")
      .withIndex("by_tokenIdentifier", (q) =>
        q.eq("tokenIdentifier", identity.tokenIdentifier)
      )
      .unique();

    if (!user) throw new Error("User not found");

    await ctx.db.patch(user._id, {
      partner: args.partner,
      workerToken: args.workerToken,
      contactChannel: args.contactChannel,
      permissions: args.permissions,
      zones: args.zones,
      sandboxPayoutHandle: args.sandboxPayoutHandle,
      policy: args.policy,
      language: args.language,
      onboardingComplete: true,
      updatedAt: Date.now(),
    });

    return user._id;
  },
});

export const updateProfile = mutation({
  args: {
    contactChannel: v.optional(v.string()),
    sandboxPayoutHandle: v.optional(v.string()),
    language: v.optional(v.string()),
    permissions: v.optional(
      v.object({
        location: v.boolean(),
        notification: v.boolean(),
      })
    ),
  },
  handler: async (ctx, args) => {
    assertConvexWritesEnabled();
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Not authenticated");

    const user = await ctx.db
      .query("users")
      .withIndex("by_tokenIdentifier", (q) =>
        q.eq("tokenIdentifier", identity.tokenIdentifier)
      )
      .unique();

    if (!user) throw new Error("User not found");

    const updates: Record<string, unknown> = { updatedAt: Date.now() };
    if (args.contactChannel !== undefined) updates.contactChannel = args.contactChannel;
    if (args.sandboxPayoutHandle !== undefined) updates.sandboxPayoutHandle = args.sandboxPayoutHandle;
    if (args.language !== undefined) updates.language = args.language;
    if (args.permissions !== undefined) updates.permissions = args.permissions;

    await ctx.db.patch(user._id, updates);
    return user._id;
  },
});

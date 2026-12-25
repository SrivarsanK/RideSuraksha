import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  users: defineTable({
    // Auth identity
    tokenIdentifier: v.string(),
    clerkId: v.optional(v.string()),

    // Profile (from Clerk)
    name: v.optional(v.string()),
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
    pictureUrl: v.optional(v.string()),

    // Onboarding — Partner & Tokenized Worker Identity (UIDAI-compliant: zero raw Aadhaar/PAN/biometrics)
    partner: v.optional(v.string()), // swiggy, zomato, uber, rapido, zepto, porter
    workerToken: v.optional(v.string()),

    // Onboarding — Alert Preferences
    contactChannel: v.optional(v.string()),
    permissions: v.optional(
      v.object({
        location: v.boolean(),
        notification: v.boolean(),
      })
    ),

    // Onboarding — Coverage Zones (62 Chennai zones)
    zones: v.optional(v.array(v.string())),
    policy: v.optional(
      v.object({
        zonesCovered: v.optional(v.number()),
        days: v.optional(v.number()),
        premium: v.optional(v.number()),
        planName: v.optional(v.string()),
        sandboxMode: v.optional(v.boolean()),
      })
    ),

    // Sandbox Payout Handle (IRDAI Regulatory Sandbox simulation only)
    sandboxPayoutHandle: v.optional(v.string()),

    // Status
    onboardingComplete: v.optional(v.boolean()),
    language: v.optional(v.string()), // "en" | "ta"

    // Timestamps
    createdAt: v.optional(v.number()),
    updatedAt: v.optional(v.number()),
  })
    .index("by_tokenIdentifier", ["tokenIdentifier"])
    .index("by_clerkId", ["clerkId"])
    .index("by_partner", ["partner"])
    .index("by_workerToken", ["workerToken"])
    .index("by_email", ["email"]),

  sandboxPayouts: defineTable({
    userId: v.string(),
    amountInr: v.number(),
    status: v.string(), // SIMULATED_PENDING, SIMULATED_CREDITED, REJECTED
    idempotencyKey: v.string(),
    zoneId: v.string(),
    triggerType: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_idempotencyKey", ["idempotencyKey"])
    .index("by_userId", ["userId"]),

  triggers: defineTable({
    type: v.string(), // RAINFALL, AQI, HEAT_INDEX, FLOOD, CIVIL_DISRUPTION
    zoneId: v.string(),
    status: v.string(), // WATCH, TRIGGERED, NORMAL
    currentValue: v.number(),
    threshold: v.number(),
    timestamp: v.number(),
    workersAffected: v.optional(v.number()),
    payout: v.optional(v.number()),
    isSimulated: v.optional(v.boolean()),
  })
    .index("by_type", ["type"])
    .index("by_zoneId", ["zoneId"])
    .index("by_timestamp", ["timestamp"]),

  zones: defineTable({
    slug: v.string(),
    name: v.string(),
    // Optional during staged migration so pre-existing zone documents validate before backfill.
    tier: v.optional(v.string()), // RED, ORANGE, GREEN
    geometry: v.any(),
    activeTriggers: v.array(v.string()),
  }).index("by_slug", ["slug"]),
});

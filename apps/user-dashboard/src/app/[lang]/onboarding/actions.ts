"use server";

import { auth, clerkClient } from "@clerk/nextjs/server";

const ORACLE_API_URL = (
  process.env.ORACLE_API_URL ||
  process.env.NEXT_PUBLIC_ORACLE_API_URL ||
  ""
).replace(/\/$/, "");

export async function completeOnboarding(onboardingData?: {
  zones: string[];
  partner: string;
  workerToken?: string;
}): Promise<{ success?: boolean; error?: string; code?: "ZONE_PAUSED" | "ORACLE_UNAVAILABLE" | "INVALID_INPUT" }> {
  const { userId } = await auth();

  if (!userId) {
    return { error: "No user found", code: "INVALID_INPUT" };
  }

  const requestedZones = onboardingData?.zones || [];
  if (requestedZones.length === 0 || requestedZones.length > 3) {
    return {
      error: "Select between 1 and 3 Chennai corridors before completing enrollment.",
      code: "INVALID_INPUT",
    };
  }

  // Fail closed whenever an Oracle API URL is configured so an acknowledged corridor pause
  // can never be bypassed during Oracle timeouts or upstream errors.
  if (ORACLE_API_URL) {
    try {
      const resp = await fetch(`${ORACLE_API_URL}/api/v1/zones`, {
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      });
      if (!resp.ok) {
        return {
          error: `Oracle corridor verification failed (HTTP ${resp.status}). Enrollment cannot proceed until corridor pause status is verified.`,
          code: "ORACLE_UNAVAILABLE",
        };
      }
      const data = (await resp.json()) as {
        zones?: Array<{ id: string; name: string; issuances_paused?: boolean }>;
      };
      if (!Array.isArray(data?.zones)) {
        return {
          error: "Oracle returned an invalid corridor status response. Please retry shortly.",
          code: "ORACLE_UNAVAILABLE",
        };
      }
      const pausedById = new Map(
        data.zones
          .filter((z) => z.issuances_paused)
          .map((z) => [z.id, z.name])
      );
      const blocked = requestedZones.filter((zId) => pausedById.has(zId));
      if (blocked.length > 0) {
        const labels = blocked.map((id) => `${pausedById.get(id) ?? id} (${id})`).join(", ");
        return {
          error: `Enrollment paused by Oracle circuit breaker for corridor(s): ${labels}. Edit your selected zones to continue.`,
          code: "ZONE_PAUSED",
        };
      }
    } catch {
      return {
        error: "Unable to reach the RideSuraksha Oracle to verify corridor pause status. Enrollment is blocked until verification succeeds.",
        code: "ORACLE_UNAVAILABLE",
      };
    }
  }

  try {
    const client = await clerkClient();
    await client.users.updateUser(userId, {
      publicMetadata: {
        onboardingComplete: true,
        selectedZones: requestedZones,
        partner: onboardingData?.partner || "",
        workerToken: onboardingData?.workerToken || "",
      },
    });
    return { success: true };
  } catch {
    return { error: "Error updating user metadata" };
  }
}

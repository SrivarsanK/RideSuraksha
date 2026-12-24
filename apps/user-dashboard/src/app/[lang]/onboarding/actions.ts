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
}) {
  const { userId } = await auth();

  if (!userId) {
    return { error: "No user found" };
  }

  const requestedZones = onboardingData?.zones || [];
  if (requestedZones.length === 0 || requestedZones.length > 3) {
    return { error: "Select between 1 and 3 Chennai corridors before completing enrollment." };
  }

  // Enforce Oracle corridor pause circuit breakers when an Oracle API URL is configured.
  if (ORACLE_API_URL) {
    try {
      const resp = await fetch(`${ORACLE_API_URL}/api/v1/zones`, {
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          zones?: Array<{ id: string; name: string; issuances_paused?: boolean }>;
        };
        const pausedById = new Map(
          (data.zones || [])
            .filter((z) => z.issuances_paused)
            .map((z) => [z.id, z.name])
        );
        const blocked = requestedZones.filter((zId) => pausedById.has(zId));
        if (blocked.length > 0) {
          const labels = blocked.map((id) => `${pausedById.get(id) ?? id} (${id})`).join(", ");
          return {
            error: `Enrollment paused by Oracle circuit breaker for corridor(s): ${labels}. Remove paused zones to continue.`,
          };
        }
      }
    } catch {
      // Allow sandbox onboarding when Oracle is offline in standalone preview deployments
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

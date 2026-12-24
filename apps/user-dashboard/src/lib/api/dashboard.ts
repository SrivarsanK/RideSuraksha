import { TriggerService, TriggerEvent, type FiledSandboxClaim } from "../api";
import { DashboardSummary, UserPolicy, ClaimHistoryItem } from "../types/dashboard";

const ORACLE_API_URL = (
  process.env.NEXT_PUBLIC_ORACLE_API_URL || "http://localhost:8080"
).replace(/\/$/, "");

export function mapTriggerTypeToUi(
  triggerType: TriggerEvent["triggerType"]
): ClaimHistoryItem["type"] {
  switch (triggerType) {
    case "HEAT_INDEX":
      return "HEAT_INDEX";
    case "AQI":
      return "AQI";
    case "FLOOD":
      return "FLOOD";
    case "CIVIL_DISRUPTION":
      return "CIVIL";
    default:
      return "RAINFALL";
  }
}

export function mapTriggerEventsToClaims(events: TriggerEvent[]): ClaimHistoryItem[] {
  return events.map((e, idx) => ({
    id: e.id || `EVT-${idx}`,
    title:
      e.triggerType === "RAINFALL"
        ? "Heavy Rainfall"
        : e.triggerType === "AQI"
          ? "Air Quality Index"
          : e.triggerType === "HEAT_INDEX"
            ? "Heat Index"
            : e.triggerType === "FLOOD"
              ? "Urban Flood Alert"
              : "Civil Disruption",
    type: mapTriggerTypeToUi(e.triggerType),
    amount: e.metadata?.payoutAmount || 0,
    timestamp: typeof e.timestamp === "string" ? e.timestamp : e.timestamp.toISOString(),
    status: e.status === "ACTIVE" ? "PAID" : "EXPIRED",
    zone: e.metadata?.zoneName || e.zoneId,
    verificationSource: e.dataSource,
  }));
}

export function selectEligibleLatestTrigger(
  remoteEvents: TriggerEvent[],
  filedClaims: FiledSandboxClaim[]
): ClaimHistoryItem | null {
  const claimedTriggerIds = new Set(
    filedClaims
      .map((c) => c.sourceTriggerId)
      .filter((id): id is string => typeof id === "string" && id.length > 0)
  );
  const mappedRemote = mapTriggerEventsToClaims(remoteEvents);
  const eligible = mappedRemote.find(
    (item) => item.status === "PAID" && !claimedTriggerIds.has(item.id)
  );
  if (!eligible) return null;
  return {
    ...eligible,
    status: "PENDING_APP",
  };
}

export class DashboardAPI {
  static async getSummary(): Promise<DashboardSummary> {
    try {
      const remoteTriggers = await TriggerService.getTriggers(8);
      const filedClaims = TriggerService.getFiledSandboxClaims();

      const localClaimItems: ClaimHistoryItem[] = filedClaims.map((c) => ({
        id: c.id,
        title: c.title || "Sandbox Claim Evaluation",
        type: mapTriggerTypeToUi(c.type),
        amount: c.amount,
        timestamp: c.timestamp,
        status:
          c.fraudOutcome === "APPROVED"
            ? "PROCESSING"
            : c.fraudOutcome === "REJECTED"
              ? "FAILED"
              : "PROCESSING",
        zone: c.zone,
        verificationSource: `sandbox-local (${c.fraudOutcome})`,
      }));

      const remoteHistory = mapTriggerEventsToClaims(remoteTriggers);
      const latestTrigger = selectEligibleLatestTrigger(remoteTriggers, filedClaims);

      return {
        policy: this.getSandboxPolicy(),
        recentClaims: [...localClaimItems, ...remoteHistory].slice(0, 12),
        stats: {
          revenueProtected: filedClaims.reduce((sum, c) => sum + (Number(c.amount) || 0), 0),
          coverageZones: 62,
          contractTrust: 100,
          nodeUptime: 99.9,
        },
        latestTrigger,
      };
    } catch {
      return this.getFallbackSummary();
    }
  }

  private static getSandboxPolicy(): UserPolicy {
    let storedEstimate = 25;
    if (typeof window !== "undefined") {
      try {
        const p = localStorage.getItem("RideSuraksha_premiumAmount");
        if (p && Number.isFinite(Number(p))) storedEstimate = Number(p);
      } catch {
        // ignore storage restrictions
      }
    }

    let upiId = "rider.sandbox@upi";
    if (typeof window !== "undefined") {
      try {
        upiId =
          localStorage.getItem("RideSuraksha_upi") ||
          localStorage.getItem("RideSuraksha_pending_upi") ||
          upiId;
      } catch {
        // ignore storage restrictions
      }
    }

    return {
      plan: "RideSuraksha Sandbox",
      tier: "IRDAI Sandbox",
      status: "Active",
      zone: "Chennai (62 Corridors)",
      expiryDate: new Date(Date.now() + 86400000 * 7).toISOString(),
      premiumAmount: storedEstimate,
      totalPremiumPaid: 0,
      upiId,
      partner: "swiggy",
      autoDeduct: false,
    };
  }

  static async applyForClaim(claimData: {
    claimId?: string;
    sourceTriggerId?: string;
    amount: number;
    zone: string;
    reason: string;
    triggerType?: TriggerEvent["triggerType"];
  }): Promise<{
    success: boolean;
    message: string;
    simulated: boolean;
    fraudOutcome: string;
    recordId: string;
  }> {
    let fraudOutcome = "NOT_EVALUATED";
    try {
      const res = await fetch(`${ORACLE_API_URL}/api/v1/fraud/evaluate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          gyroscope_variance: 0.42,
          ip_to_gps_distance_km: 12.0,
          html5_accuracy_meters: 35.0,
          device_claim_count_24h: 1,
        }),
        signal: AbortSignal.timeout(4000),
      });
      const evalData = await res.json();
      const validOutcomes = new Set(["APPROVED", "MANUAL_AUDIT", "REJECTED"]);
      if (typeof evalData?.outcome === "string" && validOutcomes.has(evalData.outcome)) {
        fraudOutcome = evalData.outcome;
      }
    } catch {
      fraudOutcome = "NOT_EVALUATED";
    }

    const recordId = claimData.claimId || `SBX-${Date.now().toString(36).toUpperCase()}`;
    const newClaim: FiledSandboxClaim = {
      id: recordId,
      sourceTriggerId: claimData.sourceTriggerId,
      title: "Sandbox Parametric Claim",
      type: claimData.triggerType || "RAINFALL",
      amount: claimData.amount,
      timestamp: new Date().toISOString(),
      zone: claimData.zone,
      fraudOutcome,
      reason: claimData.reason,
    };

    let persistedId = recordId;
    let persistedOutcome = fraudOutcome;

    if (typeof window !== "undefined") {
      try {
        const existingRaw = localStorage.getItem("RideSuraksha_filed_claims");
        const existing: FiledSandboxClaim[] = existingRaw ? JSON.parse(existingRaw) : [];
        const duplicateIdx = existing.findIndex(
          (item) =>
            item.id === recordId ||
            (claimData.sourceTriggerId && item.sourceTriggerId === claimData.sourceTriggerId)
        );
        if (duplicateIdx === -1) {
          existing.unshift(newClaim);
          localStorage.setItem("RideSuraksha_filed_claims", JSON.stringify(existing.slice(0, 25)));
        } else {
          const duplicate = existing[duplicateIdx];
          persistedId = duplicate.id;
          if (duplicate.fraudOutcome === "NOT_EVALUATED" && fraudOutcome !== "NOT_EVALUATED") {
            existing[duplicateIdx] = { ...duplicate, fraudOutcome };
            localStorage.setItem("RideSuraksha_filed_claims", JSON.stringify(existing));
            persistedOutcome = fraudOutcome;
          } else {
            persistedOutcome = duplicate.fraudOutcome;
          }
        }
      } catch {
        return {
          success: false,
          message: "Unable to persist local sandbox record in browser storage.",
          simulated: true,
          fraudOutcome,
          recordId,
        };
      }
    }

    const message =
      persistedOutcome === "NOT_EVALUATED"
        ? "Sandbox claim recorded locally. Oracle fraud evaluation unavailable. No real money disbursed."
        : `Sandbox claim evaluated (${persistedOutcome}) and recorded locally. No real money disbursed.`;

    return {
      success: true,
      message,
      simulated: true,
      fraudOutcome: persistedOutcome,
      recordId: persistedId,
    };
  }

  private static getFallbackSummary(): DashboardSummary {
    return {
      policy: this.getSandboxPolicy(),
      recentClaims: [],
      stats: {
        revenueProtected: 0,
        coverageZones: 62,
        contractTrust: 100,
        nodeUptime: 100,
      },
      latestTrigger: null,
    };
  }
}

import { TriggerService, TriggerEvent } from "../api";
import { DashboardSummary, UserPolicy, ClaimHistoryItem } from "../types/dashboard";

const ORACLE_API_URL = (
  process.env.NEXT_PUBLIC_ORACLE_API_URL || "http://localhost:8080"
).replace(/\/$/, "");

export class DashboardAPI {
  static async getSummary(): Promise<DashboardSummary> {
    try {
      const triggers = await TriggerService.getTriggers(8);
      const filedClaimsRaw =
        typeof window !== "undefined" ? localStorage.getItem("RideSuraksha_filed_claims") : null;
      const filedClaims = filedClaimsRaw ? JSON.parse(filedClaimsRaw) : [];
      const history = this.mapTriggerEventsToClaims(triggers);
      const activeEvent = history.find((item) => item.status === "PAID") ?? null;

      return {
        policy: this.getSandboxPolicy(),
        recentClaims: history,
        stats: {
          revenueProtected: filedClaims.length * 500,
          coverageZones: 62,
          contractTrust: 100,
          nodeUptime: 99.9,
        },
        latestTrigger: activeEvent
          ? {
              ...activeEvent,
              status: "PENDING_APP",
            }
          : null,
      };
    } catch {
      return this.getFallbackSummary();
    }
  }

  private static mapTriggerEventsToClaims(events: TriggerEvent[]): ClaimHistoryItem[] {
    return events.map((e, idx) => ({
      id: e.id || `EVT-${idx}`,
      title:
        e.triggerType === "RAINFALL"
          ? "Heavy Rainfall"
          : e.triggerType === "AQI"
            ? "Air Quality Index"
            : e.triggerType === "HEAT_INDEX"
              ? "Heat Index"
              : "Environmental Telemetry",
      type: e.triggerType === "HEAT_INDEX" ? "HEAT_INDEX" : e.triggerType === "AQI" ? "AQI" : "RAINFALL",
      amount: e.metadata?.payoutAmount || 0,
      timestamp: typeof e.timestamp === "string" ? e.timestamp : e.timestamp.toISOString(),
      status: e.status === "ACTIVE" ? "PAID" : "EXPIRED",
      zone: e.metadata?.zoneName || e.zoneId,
      verificationSource: e.dataSource,
    }));
  }

  private static getSandboxPolicy(): UserPolicy {
    let storedEstimate = 25;
    if (typeof window !== "undefined") {
      const p = localStorage.getItem("RideSuraksha_premiumAmount");
      if (p && Number.isFinite(Number(p))) storedEstimate = Number(p);
    }

    return {
      plan: "RideSuraksha Sandbox",
      tier: "IRDAI Sandbox",
      status: "Active",
      zone: "Chennai (62 Corridors)",
      expiryDate: new Date(Date.now() + 86400000 * 7).toISOString(),
      premiumAmount: storedEstimate,
      totalPremiumPaid: 0,
      upiId:
        typeof window !== "undefined"
          ? localStorage.getItem("RideSuraksha_upi") ||
            localStorage.getItem("RideSuraksha_pending_upi") ||
            "rider.sandbox@upi"
          : "rider.sandbox@upi",
      partner: "swiggy",
      autoDeduct: false,
    };
  }

  static async applyForClaim(claimData: {
    amount: number;
    zone: string;
    reason: string;
  }): Promise<{ success: boolean; message: string; simulated: boolean }> {
    let fraudOutcome = "APPROVED";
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
      if (res.ok) {
        const evalData = await res.json();
        fraudOutcome = evalData.outcome || "APPROVED";
      }
    } catch {
      // keep deterministic local sandbox flow
    }

    const newClaim = {
      id: `SBX-${Math.floor(Math.random() * 90000 + 10000)}`,
      title: "Sandbox Parametric Claim",
      type: "RAINFALL" as const,
      amount: claimData.amount,
      timestamp: new Date().toISOString(),
      zone: claimData.zone,
      fraudOutcome,
    };

    if (typeof window !== "undefined") {
      const existingRaw = localStorage.getItem("RideSuraksha_filed_claims");
      const existing = existingRaw ? JSON.parse(existingRaw) : [];
      existing.unshift(newClaim);
      localStorage.setItem("RideSuraksha_filed_claims", JSON.stringify(existing.slice(0, 25)));
    }

    return {
      success: true,
      message: `Sandbox claim evaluated (${fraudOutcome}). No real money disbursed.`,
      simulated: true,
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

import { CHENNAI_ZONES } from '@/data/chennaiZones';

export interface TriggerEvent {
  id?: string;
  triggerType: 'RAINFALL' | 'AQI' | 'HEAT_INDEX' | 'FLOOD' | 'CIVIL_DISRUPTION';
  zoneId: string;
  timestamp: string | Date;
  dataSource: string;
  thresholdValue: number;
  actualValue: number;
  status: 'ACTIVE' | 'RESOLVED';
  metadata?: {
    payoutAmount?: number;
    weatherDescription?: string;
    simulation?: boolean;
    zoneName?: string;
  };
}

export interface FiledSandboxClaim {
  id: string;
  sourceTriggerId?: string;
  title: string;
  type: TriggerEvent['triggerType'];
  zone: string;
  timestamp: string;
  amount: number;
  fraudOutcome: string;
}

function normalizeUserScope(userId?: string | null): string {
  const trimmed = typeof userId === 'string' ? userId.trim() : '';
  return trimmed.length > 0 ? trimmed : 'anonymous';
}

export function getWorkerClaimsStorageKey(userId?: string | null): string {
  return `RideSuraksha_filed_claims_${normalizeUserScope(userId)}`;
}

export function getPendingClaimStorageKey(claimId: string, userId?: string | null): string {
  return `RideSuraksha_pending_claim_${normalizeUserScope(userId)}_${claimId}`;
}

export function getWorkerUpiStorageKey(userId?: string | null): string {
  return `RideSuraksha_upi_${normalizeUserScope(userId)}`;
}

export function getWorkerPendingUpiStorageKey(userId?: string | null): string {
  return `RideSuraksha_pending_upi_${normalizeUserScope(userId)}`;
}

export function getWorkerPremiumStorageKey(userId?: string | null): string {
  return `RideSuraksha_premiumAmount_${normalizeUserScope(userId)}`;
}

export interface MonitoredZoneItem {
  id: string;
  name: string;
  city: string;
  region: string;
  tier: 'RED' | 'ORANGE' | 'GREEN';
  currentRisk: 'High' | 'Medium' | 'Low';
  issuancesPaused?: boolean;
}

const ORACLE_API_URL = (
  process.env.NEXT_PUBLIC_ORACLE_API_URL || 'http://localhost:8080'
).replace(/\/$/, '');

function parseOpenMeteoHourMs(raw?: string): number | null {
  if (!raw) return null;
  const match = raw.trim().match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!match) return null;
  const [, y, m, d, h] = match;
  return Date.UTC(Number(y), Number(m) - 1, Number(d), Number(h), 0, 0);
}

export class TriggerService {
  /**
   * Returns remote Oracle (or direct Open-Meteo fallback) parametric trigger events only.
   * Locally filed sandbox claims stay separated in `getFiledSandboxClaims()` so filed claims
   * never overwrite or take priority over remote weather alerts.
   */
  static async getTriggers(limit = 10): Promise<TriggerEvent[]> {
    try {
      const response = await fetch(`${ORACLE_API_URL}/api/v1/triggers?limit=${limit}`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error(`Oracle HTTP ${response.status}`);
      const data = await response.json();
      const remoteEvents: TriggerEvent[] = (data.events || []).map(
        (evt: {
          id: string;
          trigger_type: TriggerEvent['triggerType'];
          zone_id: string;
          zone_name: string;
          timestamp: string;
          data_source: string;
          threshold_value: number;
          actual_value: number;
          status: string;
          payout_per_worker_inr: number;
          is_simulated: boolean;
        }) => ({
          id: evt.id,
          triggerType: evt.trigger_type,
          zoneId: evt.zone_id,
          timestamp: evt.timestamp,
          dataSource: evt.data_source,
          thresholdValue: evt.threshold_value,
          actualValue: evt.actual_value,
          status: evt.status === 'TRIGGERED' ? 'ACTIVE' : 'RESOLVED',
          metadata: {
            payoutAmount: evt.payout_per_worker_inr,
            simulation: evt.is_simulated,
            zoneName: evt.zone_name,
          },
        })
      );
      return remoteEvents.slice(0, limit);
    } catch {
      const liveFallback = await this.fetchOpenMeteoFallbackEvent();
      return liveFallback.slice(0, limit);
    }
  }

  static getFiledSandboxClaims(userId?: string | null): FiledSandboxClaim[] {
    if (typeof window === 'undefined') return [];
    try {
      const filedRaw = localStorage.getItem(getWorkerClaimsStorageKey(userId));
      if (!filedRaw) return [];
      const parsed = JSON.parse(filedRaw);
      return Array.isArray(parsed) ? (parsed as FiledSandboxClaim[]) : [];
    } catch {
      return [];
    }
  }

  static getFiledSandboxClaimById(
    claimId: string,
    userId?: string | null
  ): FiledSandboxClaim | undefined {
    return this.getFiledSandboxClaims(userId).find((item) => item.id === claimId);
  }

  /**
   * Detects obsolete pre-v1.0 origin-wide local simulation records (`RideSuraksha_filed_claims`).
   * These unowned records are intentionally NOT auto-assigned to the signed-in Clerk subject on
   * shared browsers; callers may surface a cutover notice and let the user clear the legacy key.
   */
  static hasLegacyOriginClaims(): boolean {
    if (typeof window === 'undefined') return false;
    try {
      const legacyRaw = localStorage.getItem('RideSuraksha_filed_claims');
      if (!legacyRaw) return false;
      const parsed = JSON.parse(legacyRaw);
      return Array.isArray(parsed) && parsed.length > 0;
    } catch {
      return false;
    }
  }

  static clearLegacyOriginClaims(): boolean {
    if (typeof window === 'undefined') return false;
    try {
      localStorage.removeItem('RideSuraksha_filed_claims');
      return localStorage.getItem('RideSuraksha_filed_claims') === null;
    } catch {
      return false;
    }
  }

  static async getZones(): Promise<MonitoredZoneItem[]> {
    try {
      const response = await fetch(`${ORACLE_API_URL}/api/v1/zones`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error(`Oracle HTTP ${response.status}`);
      const data = await response.json();
      return (data.zones || []).map(
        (z: {
          id: string;
          name: string;
          city: string;
          region: string;
          tier: 'RED' | 'ORANGE' | 'GREEN';
          issuances_paused?: boolean;
        }) => ({
          id: z.id,
          name: z.name,
          city: z.city,
          region: z.region,
          tier: z.tier,
          currentRisk: z.tier === 'RED' ? 'High' : z.tier === 'ORANGE' ? 'Medium' : 'Low',
          issuancesPaused: Boolean(z.issuances_paused),
        })
      );
    } catch {
      return CHENNAI_ZONES.map((z) => ({
        id: z.id,
        name: z.name,
        city: 'Chennai',
        region: z.region,
        tier: z.tier,
        currentRisk: z.tier === 'RED' ? 'High' : z.tier === 'ORANGE' ? 'Medium' : 'Low',
        issuancesPaused: false,
      }));
    }
  }

  private static async fetchOpenMeteoFallbackEvent(): Promise<TriggerEvent[]> {
    try {
      const res = await fetch(
        'https://api.open-meteo.com/v1/forecast?latitude=12.9813&longitude=80.2209&current=apparent_temperature,precipitation,rain&hourly=precipitation&past_hours=4&forecast_hours=3&timezone=Asia%2FKolkata',
        { signal: AbortSignal.timeout(4000) }
      );
      if (!res.ok) return [];
      const data = await res.json();
      const rainNow = Math.max(0, Number(data?.current?.rain ?? data?.current?.precipitation ?? 0));
      const feelsLike = Number(data?.current?.apparent_temperature ?? 34);

      // Aggregate recent 3-hour trailing precipitation window by timestamp before evaluating > 50mm.
      let rain3h = rainNow;
      const times: string[] = Array.isArray(data?.hourly?.time) ? data.hourly.time : [];
      const precips: Array<number | null> = Array.isArray(data?.hourly?.precipitation)
        ? data.hourly.precipitation
        : [];
      if (times.length > 0) {
        const anchorMs =
          parseOpenMeteoHourMs(data?.current?.time) ??
          parseOpenMeteoHourMs(times[Math.min(4, times.length - 1)]);
        if (anchorMs !== null) {
          const start3h = anchorMs - 2 * 3600 * 1000;
          let sum3h = 0;
          for (let i = 0; i < times.length; i++) {
            const ts = parseOpenMeteoHourMs(times[i]);
            const p = precips[i];
            if (ts !== null && ts >= start3h && ts <= anchorMs && typeof p === 'number' && Number.isFinite(p) && p > 0) {
              sum3h += p;
            }
          }
          rain3h = Math.round(Math.max(sum3h, rainNow) * 100) / 100;
        }
      }

      // Derive a stable occurrence-specific bucket from the Open-Meteo current observation hour
      // (YYYYMMDD-W{0..7}, 3h windows) so repeated polls of one storm deduplicate cleanly while
      // later disruptions receive a distinct occurrence ID.
      const obsRaw = typeof data?.current?.time === 'string' ? data.current.time : new Date().toISOString();
      const obsMatch = obsRaw.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2})/);
      const occurrenceBucket = obsMatch
        ? `${obsMatch[1]}${obsMatch[2]}${obsMatch[3]}-W${Math.floor(Number(obsMatch[4]) / 3)}`
        : new Date().toISOString().slice(0, 10);

      const events: TriggerEvent[] = [
        {
          id: `open-meteo-velachery-rain-${occurrenceBucket}`,
          triggerType: 'RAINFALL',
          zoneId: 'CH-ORG-01',
          timestamp: new Date().toISOString(),
          dataSource: 'open-meteo-direct',
          thresholdValue: 50,
          actualValue: rain3h,
          status: rain3h > 50 ? 'ACTIVE' : 'RESOLVED',
          metadata: {
            payoutAmount: rain3h > 50 ? 800 : 0,
            weatherDescription: `Live Chennai Velachery 3h rainfall: ${rain3h} mm`,
            zoneName: 'Velachery',
          },
        },
        {
          id: `open-meteo-velachery-heat-${occurrenceBucket}`,
          triggerType: 'HEAT_INDEX',
          zoneId: 'CH-ORG-01',
          timestamp: new Date().toISOString(),
          dataSource: 'open-meteo-direct',
          thresholdValue: 45,
          actualValue: feelsLike,
          status: feelsLike > 45 ? 'ACTIVE' : 'RESOLVED',
          metadata: {
            payoutAmount: feelsLike > 45 ? 500 : 0,
            weatherDescription: `Live Chennai Velachery feels-like: ${feelsLike}°C`,
            zoneName: 'Velachery',
          },
        },
      ];
      return events;
    } catch {
      return [];
    }
  }
}

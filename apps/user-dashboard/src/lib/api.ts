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

export interface MonitoredZoneItem {
  id: string;
  name: string;
  city: string;
  region: string;
  tier: 'RED' | 'ORANGE' | 'GREEN';
  currentRisk: 'High' | 'Medium' | 'Low';
}

const ORACLE_API_URL = (
  process.env.NEXT_PUBLIC_ORACLE_API_URL || 'http://localhost:8080'
).replace(/\/$/, '');

export class TriggerService {
  static async getTriggers(limit = 10): Promise<TriggerEvent[]> {
    let localEvents: TriggerEvent[] = [];
    if (typeof window !== 'undefined') {
      try {
        const filedRaw = localStorage.getItem('RideSuraksha_filed_claims');
        if (filedRaw) {
          const filed = JSON.parse(filedRaw) as Array<{
            id: string;
            type: TriggerEvent['triggerType'];
            zone: string;
            timestamp: string;
            amount: number;
          }>;
          localEvents = filed.map((c) => ({
            id: c.id,
            triggerType: c.type,
            zoneId: c.zone,
            timestamp: c.timestamp,
            dataSource: 'irdai-sandbox-local',
            thresholdValue: 0,
            actualValue: 0,
            status: 'ACTIVE',
            metadata: { payoutAmount: c.amount, simulation: true },
          }));
        }
      } catch {
        // ignore invalid local storage
      }
    }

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
      return [...localEvents, ...remoteEvents].slice(0, limit);
    } catch {
      const liveFallback = await this.fetchOpenMeteoFallbackEvent();
      return [...localEvents, ...liveFallback].slice(0, limit);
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
        (z: { id: string; name: string; city: string; region: string; tier: 'RED' | 'ORANGE' | 'GREEN' }) => ({
          id: z.id,
          name: z.name,
          city: z.city,
          region: z.region,
          tier: z.tier,
          currentRisk: z.tier === 'RED' ? 'High' : z.tier === 'ORANGE' ? 'Medium' : 'Low',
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
      }));
    }
  }

  private static async fetchOpenMeteoFallbackEvent(): Promise<TriggerEvent[]> {
    try {
      const res = await fetch(
        'https://api.open-meteo.com/v1/forecast?latitude=12.9813&longitude=80.2209&current=apparent_temperature,precipitation,rain&timezone=Asia%2FKolkata',
        { signal: AbortSignal.timeout(4000) }
      );
      if (!res.ok) return [];
      const data = await res.json();
      const rain = Number(data?.current?.rain ?? data?.current?.precipitation ?? 0);
      const feelsLike = Number(data?.current?.apparent_temperature ?? 34);
      const events: TriggerEvent[] = [
        {
          id: 'open-meteo-velachery-rain',
          triggerType: 'RAINFALL',
          zoneId: 'CH-ORG-01',
          timestamp: new Date().toISOString(),
          dataSource: 'open-meteo-direct',
          thresholdValue: 50,
          actualValue: rain,
          status: rain > 50 ? 'ACTIVE' : 'RESOLVED',
          metadata: {
            payoutAmount: rain > 50 ? 800 : 0,
            weatherDescription: `Live Chennai Velachery rainfall: ${rain} mm`,
            zoneName: 'Velachery',
          },
        },
        {
          id: 'open-meteo-velachery-heat',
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

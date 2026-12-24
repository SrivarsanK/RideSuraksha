import { CHENNAI_ZONES } from '@/data/chennaiZones';

export interface LiveZoneTelemetry {
  id: string;
  name: string;
  region: string;
  city: string;
  tier: 'RED' | 'ORANGE' | 'GREEN';
  lat: number;
  lng: number;
  issuances_paused: boolean;
  sandbox_active_policies: number;
  sandbox_reserve_lakhs: number;
  sandbox_liability_lakhs: number;
  weather: {
    temperature_c: number;
    apparent_temp_c: number;
    humidity_percent: number;
    rainfall_1h_mm: number;
    rainfall_3h_mm: number;
    rainfall_24h_forecast_mm: number;
    peak_72h_apparent_temp_c: number;
    us_aqi: number;
    pm2_5: number;
    weather_code: number;
    data_source: string;
    observed_at: string;
  };
}

interface OpenMeteoCurrentWeather {
  current?: {
    temperature_2m?: number;
    apparent_temperature?: number;
    relative_humidity_2m?: number;
    precipitation?: number;
    rain?: number;
    weather_code?: number;
  };
  hourly?: {
    precipitation?: Array<number | null>;
    apparent_temperature?: Array<number | null>;
  };
}

interface OpenMeteoCurrentAqi {
  current?: {
    us_aqi?: number;
    european_aqi?: number;
    pm2_5?: number;
  };
}

function sumPositive(values: Array<number | null> | undefined, limit: number): number {
  if (!values) return 0;
  let total = 0;
  for (let i = 0; i < Math.min(limit, values.length); i++) {
    const val = values[i];
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      total += val;
    }
  }
  return Math.round(total * 100) / 100;
}

function maxFinite(values: Array<number | null> | undefined, limit: number, fallback: number): number {
  if (!values) return fallback;
  let peak = fallback;
  for (let i = 0; i < Math.min(limit, values.length); i++) {
    const val = values[i];
    if (typeof val === 'number' && Number.isFinite(val) && val > peak) {
      peak = val;
    }
  }
  return Math.round(peak * 100) / 100;
}

/**
 * Keyless live Open-Meteo fallback so the 62-zone Chennai risk map works
 * directly in preview/sandbox deployments even if the Rust oracle URL is unset.
 */
export async function fetchOpenMeteoDirectZones(): Promise<{
  oracle_source: string;
  zones: LiveZoneTelemetry[];
}> {
  const observedAt = new Date().toISOString();
  const results: LiveZoneTelemetry[] = [];

  for (let start = 0; start < CHENNAI_ZONES.length; start += 31) {
    const chunk = CHENNAI_ZONES.slice(start, start + 31);
    const lats = chunk.map((z) => z.lat.toFixed(4)).join(',');
    const lngs = chunk.map((z) => z.lng.toFixed(4)).join(',');

    const weatherUrl =
      `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lngs}` +
      `&current=temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,rain,weather_code` +
      `&hourly=precipitation,apparent_temperature&forecast_days=3&timezone=Asia%2FKolkata`;
    const aqiUrl =
      `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lats}&longitude=${lngs}` +
      `&current=us_aqi,european_aqi,pm2_5&timezone=Asia%2FKolkata`;

    const [weatherRes, aqiRes] = await Promise.all([
      fetch(weatherUrl, { signal: AbortSignal.timeout(8000) }),
      fetch(aqiUrl, { signal: AbortSignal.timeout(8000) }).catch(() => null),
    ]);

    if (!weatherRes.ok) {
      throw new Error(`Open-Meteo weather HTTP ${weatherRes.status}`);
    }

    const weatherRaw: OpenMeteoCurrentWeather | OpenMeteoCurrentWeather[] = await weatherRes.json();
    const weatherList = Array.isArray(weatherRaw) ? weatherRaw : [weatherRaw];

    let aqiList: OpenMeteoCurrentAqi[] = [];
    if (aqiRes && aqiRes.ok) {
      const aqiRaw: OpenMeteoCurrentAqi | OpenMeteoCurrentAqi[] = await aqiRes.json();
      aqiList = Array.isArray(aqiRaw) ? aqiRaw : [aqiRaw];
    }

    chunk.forEach((zone, idx) => {
      const w = weatherList[idx];
      const a = aqiList[idx];
      const temp = w?.current?.temperature_2m ?? 31.5;
      const apparent = w?.current?.apparent_temperature ?? temp + 3;
      const rain1h = w?.current?.rain ?? w?.current?.precipitation ?? 0;

      results.push({
        id: zone.id,
        name: zone.name,
        region: zone.region,
        city: zone.city,
        tier: zone.tier,
        lat: zone.lat,
        lng: zone.lng,
        issuances_paused: false,
        sandbox_active_policies: zone.sandboxPolicies,
        sandbox_reserve_lakhs: zone.sandboxReserveLakhs,
        sandbox_liability_lakhs: zone.sandboxLiabilityLakhs,
        weather: {
          temperature_c: Math.round(temp * 100) / 100,
          apparent_temp_c: Math.round(apparent * 100) / 100,
          humidity_percent: Math.round((w?.current?.relative_humidity_2m ?? 72) * 100) / 100,
          rainfall_1h_mm: Math.round(rain1h * 100) / 100,
          rainfall_3h_mm: Math.max(rain1h, sumPositive(w?.hourly?.precipitation, 3)),
          rainfall_24h_forecast_mm: Math.max(rain1h, sumPositive(w?.hourly?.precipitation, 24)),
          peak_72h_apparent_temp_c: maxFinite(w?.hourly?.apparent_temperature, 72, apparent),
          us_aqi: Math.round((a?.current?.us_aqi ?? a?.current?.european_aqi ?? 75) * 100) / 100,
          pm2_5: Math.round((a?.current?.pm2_5 ?? 22) * 100) / 100,
          weather_code: w?.current?.weather_code ?? 2,
          data_source: 'open-meteo-direct-fallback',
          observed_at: observedAt,
        },
      });
    });
  }

  return {
    oracle_source: 'open-meteo-direct-fallback',
    zones: results,
  };
}

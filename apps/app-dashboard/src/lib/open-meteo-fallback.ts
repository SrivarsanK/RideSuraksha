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
    us_aqi: number | null;
    pm2_5: number | null;
    aqi_source: string;
    aqi_observed_at?: string | null;
    weather_code: number;
    data_source: string;
    observed_at: string;
  };
}

interface OpenMeteoCurrentWeather {
  current?: {
    time?: string;
    temperature_2m?: number;
    apparent_temperature?: number;
    relative_humidity_2m?: number;
    precipitation?: number;
    rain?: number;
    weather_code?: number;
  };
  hourly?: {
    time?: string[];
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

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function parseOpenMeteoHourMs(raw?: string): number | null {
  if (!raw) return null;
  const match = raw.trim().match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!match) return null;
  const [, y, m, d, h] = match;
  return Date.UTC(Number(y), Number(m) - 1, Number(d), Number(h), 0, 0);
}

function aggregateHourlyWindows(
  weather: OpenMeteoCurrentWeather | undefined,
  rainNow: number,
  apparentNow: number
): {
  rainfall1h: number;
  rainfall3h: number;
  rainfall24h: number;
  peak72hHeat: number;
} {
  const times = weather?.hourly?.time ?? [];
  const precips = weather?.hourly?.precipitation ?? [];
  const heats = weather?.hourly?.apparent_temperature ?? [];

  if (times.length === 0) {
    return {
      rainfall1h: round2(rainNow),
      rainfall3h: round2(rainNow),
      rainfall24h: round2(rainNow),
      peak72hHeat: round2(apparentNow),
    };
  }

  const anchorMs =
    parseOpenMeteoHourMs(weather?.current?.time) ??
    parseOpenMeteoHourMs(times[Math.min(6, times.length - 1)]) ??
    Date.now();
  const hourMs = 3600 * 1000;
  const start3h = anchorMs - 2 * hourMs;
  const end24h = anchorMs + 24 * hourMs;
  const end72h = anchorMs + 72 * hourMs;

  let recent1h: number | null = null;
  let sum3h = 0;
  let sum24h = 0;
  let maxHeat = apparentNow;

  for (let i = 0; i < times.length; i++) {
    const ts = parseOpenMeteoHourMs(times[i]);
    if (ts === null) continue;

    const p = precips[i];
    if (typeof p === 'number' && Number.isFinite(p) && p >= 0) {
      if (ts === anchorMs) recent1h = p;
      if (ts >= start3h && ts <= anchorMs) sum3h += p;
      if (ts >= anchorMs && ts < end24h) sum24h += p;
    }

    const h = heats[i];
    if (ts >= anchorMs && ts < end72h && typeof h === 'number' && Number.isFinite(h) && h > maxHeat) {
      maxHeat = h;
    }
  }

  const resolved1h = recent1h ?? rainNow;
  return {
    rainfall1h: round2(resolved1h),
    rainfall3h: round2(Math.max(sum3h, resolved1h)),
    rainfall24h: round2(sum24h),
    peak72hHeat: round2(maxHeat),
  };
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
      `&hourly=precipitation,apparent_temperature&past_hours=6&forecast_hours=72&timezone=Asia%2FKolkata`;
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
      const rainNow = Math.max(0, w?.current?.rain ?? w?.current?.precipitation ?? 0);
      const windows = aggregateHourlyWindows(w, rainNow, apparent);

      const rawAqi = a?.current?.us_aqi ?? a?.current?.european_aqi;
      const usAqi = typeof rawAqi === 'number' && Number.isFinite(rawAqi) && rawAqi >= 0 ? round2(rawAqi) : null;
      const rawPm25 = a?.current?.pm2_5;
      const pm25 = typeof rawPm25 === 'number' && Number.isFinite(rawPm25) && rawPm25 >= 0 ? round2(rawPm25) : null;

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
          temperature_c: round2(temp),
          apparent_temp_c: round2(apparent),
          humidity_percent: round2(w?.current?.relative_humidity_2m ?? 72),
          rainfall_1h_mm: windows.rainfall1h,
          rainfall_3h_mm: windows.rainfall3h,
          rainfall_24h_forecast_mm: windows.rainfall24h,
          peak_72h_apparent_temp_c: windows.peak72hHeat,
          us_aqi: usAqi,
          pm2_5: pm25,
          aqi_source: usAqi !== null ? 'open-meteo-direct-fallback' : 'unavailable',
          aqi_observed_at: usAqi !== null ? observedAt : null,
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

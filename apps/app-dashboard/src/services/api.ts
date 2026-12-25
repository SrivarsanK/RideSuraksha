import {
  GlobalReserveHealth,
  TriggerEvent,
  FraudAlert,
  ZoneForecast,
  LossRatioDataPoint,
} from '@/types';
import {
  fetchOpenMeteoDirectZones,
  type LiveZoneTelemetry,
} from '@/lib/open-meteo-fallback';

export const ORACLE_API_URL = (
  process.env.NEXT_PUBLIC_ORACLE_API_URL || 'http://localhost:8080'
).replace(/\/$/, '');

export interface OracleHealthResponse {
  status: string;
  service: string;
  version: string;
  uptime_secs: number;
  zones_loaded: number;
  oracle_source: string;
  last_poll_at: string | null;
  sandbox_mode: boolean;
  auth_configured: boolean;
  disclaimer: string;
}

export interface OracleZonesResponse {
  total: number;
  tier_counts: { red: number; orange: number; green: number };
  oracle_source: string;
  last_poll_at: string | null;
  sandbox_mode: boolean;
  zones: LiveZoneTelemetry[];
}

export interface OracleTriggersResponse {
  oracle_source: string;
  last_poll_at: string | null;
  sandbox_mode: boolean;
  events: Array<{
    id: string;
    trigger_type: string;
    name: string;
    zone_id: string;
    zone_name: string;
    city: string;
    status: 'NORMAL' | 'WATCH' | 'TRIGGERED';
    threshold_label: string;
    threshold_value: number;
    actual_value: number;
    unit: string;
    progress_percent: number;
    payout_per_worker_inr: number;
    affected_workers: number;
    estimated_payout_lakhs: number;
    data_source: string;
    is_simulated: boolean;
    timestamp: string;
  }>;
  summary_gauges: TriggerEvent[];
}

export interface PricingQuotePayload {
  zone_ids: string[];
  coverage_days: number;
  rainfall_7d_mm: number;
  aqi_level: number;
  cyclone_in_forecast: boolean;
  is_monsoon_season: boolean;
}

export interface PricingQuoteResult {
  formula_version: string;
  sandbox_only: boolean;
  resolved_zones: string[];
  risk_tier: 'RED' | 'ORANGE' | 'GREEN';
  base_premium_inr: number;
  duration_multiplier: number;
  weather_loading_factor: number;
  final_premium_inr: number;
  max_event_payout_inr: number;
  expected_loss_ratio_percent: number;
  disclaimer: string;
}

export interface FraudTelemetryPayload {
  gyroscope_variance: number;
  ip_to_gps_distance_km: number;
  html5_accuracy_meters: number;
  device_claim_count_24h: number;
}

export interface FraudEvaluationResult {
  http_status: number;
  outcome: 'APPROVED' | 'MANUAL_AUDIT' | 'REJECTED';
  rule_code?: string;
  reason: string;
  fraud_score: number;
  computed_ip_gps_distance_km: number;
}

async function fetchOracle<T>(
  endpoint: string,
  options?: RequestInit,
  bearerToken?: string
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (bearerToken && bearerToken.trim().length > 0) {
    headers.Authorization = `Bearer ${bearerToken.trim()}`;
  }

  const response = await fetch(`${ORACLE_API_URL}${endpoint}`, {
    ...options,
    headers: {
      ...headers,
      ...(options?.headers as Record<string, string> | undefined),
    },
    signal: options?.signal ?? AbortSignal.timeout(6000),
  });

  if (!response.ok) {
    let message = `Oracle HTTP ${response.status}`;
    try {
      const errBody = await response.json();
      if (errBody?.message) message = errBody.message;
    } catch {
      // ignore non-JSON body
    }
    throw new Error(message);
  }

  return response.json() as Promise<T>;
}

export const getOracleHealth = () => fetchOracle<OracleHealthResponse>('/health');

export async function getChennaiZonesLive(): Promise<OracleZonesResponse> {
  try {
    return await fetchOracle<OracleZonesResponse>('/api/v1/zones');
  } catch {
    const direct = await fetchOpenMeteoDirectZones();
    return {
      total: direct.zones.length,
      tier_counts: {
        red: direct.zones.filter((z) => z.tier === 'RED').length,
        orange: direct.zones.filter((z) => z.tier === 'ORANGE').length,
        green: direct.zones.filter((z) => z.tier === 'GREEN').length,
      },
      oracle_source: direct.oracle_source,
      last_poll_at: new Date().toISOString(),
      sandbox_mode: true,
      zones: direct.zones,
    };
  }
}

export const getGlobalReserves = () =>
  fetchOracle<GlobalReserveHealth>('/api/v1/reserves/global');

export const getTriggersEnvelope = (limit = 50) =>
  fetchOracle<OracleTriggersResponse>(`/api/v1/triggers?limit=${limit}`);

export async function getActiveTriggers(): Promise<TriggerEvent[]> {
  const envelope = await getTriggersEnvelope(50);
  return envelope.summary_gauges;
}

export const get72HrForecast = () =>
  fetchOracle<ZoneForecast[]>('/api/v1/forecast/72hr');

export const getLossRatio = () =>
  fetchOracle<LossRatioDataPoint[]>('/api/v1/analytics/loss-ratio');

export const getPricingQuote = (payload: PricingQuotePayload) =>
  fetchOracle<PricingQuoteResult>('/api/v1/pricing/quote', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

export async function evaluateFraudRules(
  payload: FraudTelemetryPayload
): Promise<FraudEvaluationResult> {
  const response = await fetch(`${ORACLE_API_URL}/api/v1/fraud/evaluate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(6000),
  });
  const data = (await response.json()) as Partial<FraudEvaluationResult> & {
    error?: string;
    message?: string;
  };
  const validOutcomes = new Set(['APPROVED', 'MANUAL_AUDIT', 'REJECTED']);
  if (
    typeof data?.http_status !== 'number' ||
    typeof data?.outcome !== 'string' ||
    !validOutcomes.has(data.outcome) ||
    typeof data?.reason !== 'string' ||
    typeof data?.fraud_score !== 'number' ||
    typeof data?.computed_ip_gps_distance_km !== 'number'
  ) {
    throw new Error(data?.message || `Oracle HTTP ${response.status}`);
  }
  return data as FraudEvaluationResult;
}

// Authenticated insurer/admin mutations (Clerk RS256 Bearer JWT required by Rust oracle)
export const getFlaggedClaims = (bearerToken: string) => {
  if (!bearerToken || bearerToken.trim().length === 0) {
    return Promise.reject(new Error('Insurer Clerk Bearer JWT required to read /api/v1/fraud/queue'));
  }
  return fetchOracle<FraudAlert[]>('/api/v1/fraud/queue', undefined, bearerToken);
};

export const resolveFlaggedClaim = (
  id: string,
  decision: 'APPROVED' | 'REJECTED' | 'INVESTIGATING',
  bearerToken: string
) =>
  fetchOracle<{ claim_id: string; status: string }>(
    `/api/v1/fraud/${encodeURIComponent(id)}/resolve`,
    {
      method: 'PATCH',
      body: JSON.stringify({ decision }),
    },
    bearerToken
  );

export const triggerSandboxSimulation = (
  payload: { zone_id: string; trigger_type: string; magnitude: number },
  bearerToken: string
) =>
  fetchOracle<{ sandbox_mode: boolean; actor_id: string; event: OracleTriggersResponse['events'][number] }>(
    '/api/v1/simulation/trigger',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    bearerToken
  );

export const triggerManualOraclePoll = (bearerToken: string) =>
  fetchOracle<{ zones_updated: number; triggered_events: number; timestamp: string }>(
    '/api/v1/oracle/poll',
    { method: 'POST' },
    bearerToken
  );

export const pauseZone = (zoneId: string, bearerToken: string) =>
  fetchOracle<{ zone_id: string; issuances_paused: boolean }>(
    `/api/v1/zones/${encodeURIComponent(zoneId)}/pause`,
    { method: 'PATCH' },
    bearerToken
  );

export const resumeZone = (zoneId: string, bearerToken: string) =>
  fetchOracle<{ zone_id: string; issuances_paused: boolean }>(
    `/api/v1/zones/${encodeURIComponent(zoneId)}/resume`,
    { method: 'PATCH' },
    bearerToken
  );

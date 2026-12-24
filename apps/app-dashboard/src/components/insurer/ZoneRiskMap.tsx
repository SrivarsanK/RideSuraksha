'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { MapPin, Globe, ShieldCheck, RefreshCcw } from 'lucide-react';
import { cn } from '@/lib/utils';
import { getChennaiZonesLive } from '@/services/api';
import type { LiveZoneTelemetry } from '@/lib/open-meteo-fallback';
import { CHENNAI_ZONES, type ZoneTier } from '@/data/chennaiZones';
import { useDashboardStore } from '@/store/dashboardStore';

const LeafletMapInner = dynamic(() => import('./LeafletMapInner'), {
  ssr: false,
  loading: () => (
    <div className="w-full h-[620px] glass rounded-3xl flex flex-col items-center justify-center border border-white/5">
      <div className="flex flex-col items-center gap-4 text-muted-foreground">
        <div className="size-16 rounded-2xl bg-white/5 flex items-center justify-center border border-white/10">
          <Globe className="size-8 text-secondary animate-spin" />
        </div>
        <p className="text-xs font-black uppercase tracking-[0.2em]">
          Loading 62 Chennai Parametric Zones...
        </p>
      </div>
    </div>
  ),
});

function buildOfflineZones(): LiveZoneTelemetry[] {
  const now = new Date().toISOString();
  return CHENNAI_ZONES.map((z) => ({
    id: z.id,
    name: z.name,
    region: z.region,
    city: z.city,
    tier: z.tier,
    lat: z.lat,
    lng: z.lng,
    issuances_paused: false,
    sandbox_active_policies: z.sandboxPolicies,
    sandbox_reserve_lakhs: z.sandboxReserveLakhs,
    sandbox_liability_lakhs: z.sandboxLiabilityLakhs,
    weather: {
      temperature_c: 31.5,
      apparent_temp_c: 35.2,
      humidity_percent: 72,
      rainfall_1h_mm: 0,
      rainfall_3h_mm: 0,
      rainfall_24h_forecast_mm: 2,
      peak_72h_apparent_temp_c: 37,
      us_aqi: 78,
      pm2_5: 24,
      aqi_source: 'offline-baseline',
      aqi_observed_at: null,
      weather_code: 2,
      data_source: 'offline-baseline',
      observed_at: now,
    },
  }));
}

export function ZoneRiskMap({ className }: { className?: string }) {
  const [zones, setZones] = useState<LiveZoneTelemetry[]>(() => buildOfflineZones());
  const [oracleSource, setOracleSource] = useState<string>('offline-baseline');
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [tierFilter, setTierFilter] = useState<'ALL' | ZoneTier>('ALL');
  const [refreshing, setRefreshing] = useState(false);
  const refreshVersion = useDashboardStore((s) => s.refreshVersion);
  const reconcilePausedZones = useDashboardStore((s) => s.reconcilePausedZones);
  const requestGenRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestGenRef.current += 1;
    };
  }, []);

  const runZonesFetch = useCallback(async () => {
    const gen = ++requestGenRef.current;
    try {
      const resp = await getChennaiZonesLive();
      if (!mountedRef.current || gen !== requestGenRef.current) return;
      if (resp.zones.length > 0) {
        setZones(resp.zones);
        setOracleSource(resp.oracle_source);
        setRefreshError(null);
        if (resp.oracle_source !== 'open-meteo-direct-fallback') {
          reconcilePausedZones(
            resp.zones.filter((z) => z.issuances_paused).map((z) => z.id)
          );
        }
      }
    } catch {
      if (!mountedRef.current || gen !== requestGenRef.current) return;
      setRefreshError('Live telemetry refresh failed; retaining last loaded snapshot');
    } finally {
      if (mountedRef.current && gen === requestGenRef.current) {
        setRefreshing(false);
      }
    }
  }, [reconcilePausedZones]);

  const handleManualRefresh = () => {
    setRefreshing(true);
    void runZonesFetch();
  };

  useEffect(() => {
    const gen = ++requestGenRef.current;
    getChennaiZonesLive()
      .then((resp) => {
        if (!mountedRef.current || gen !== requestGenRef.current) return;
        if (resp.zones.length > 0) {
          setZones(resp.zones);
          setOracleSource(resp.oracle_source);
          setRefreshError(null);
          if (resp.oracle_source !== 'open-meteo-direct-fallback') {
            reconcilePausedZones(
              resp.zones.filter((z) => z.issuances_paused).map((z) => z.id)
            );
          }
        }
      })
      .catch(() => {
        if (!mountedRef.current || gen !== requestGenRef.current) return;
        setRefreshError('Live telemetry refresh failed; retaining last loaded snapshot');
      });
  }, [reconcilePausedZones, refreshVersion]);

  const counts = {
    ALL: zones.length,
    RED: zones.filter((z) => z.tier === 'RED').length,
    ORANGE: zones.filter((z) => z.tier === 'ORANGE').length,
    GREEN: zones.filter((z) => z.tier === 'GREEN').length,
  };

  return (
    <div
      className={cn(
        'glass-strong card-glow rounded-3xl border border-white/5 p-6 md:p-8 relative overflow-hidden flex flex-col',
        className
      )}
    >
      <header className="flex flex-col lg:flex-row items-start lg:items-center justify-between mb-6 relative z-10 gap-4 shrink-0">
        <div className="flex items-center gap-4">
          <div className="size-12 rounded-xl bg-primary/10 flex items-center justify-center shadow-lg neon-primary">
            <MapPin className="size-6 text-primary" />
          </div>
          <div>
            <h3 className="text-2xl font-display font-black text-white uppercase tracking-tight leading-none">
              Chennai 62-Zone Risk Map
            </h3>
            <p className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest mt-1.5 opacity-60">
              Live Open-Meteo Weather + US AQI Telemetry
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(['ALL', 'RED', 'ORANGE', 'GREEN'] as const).map((tier) => (
            <button
              key={tier}
              type="button"
              onClick={() => setTierFilter(tier)}
              className={cn(
                'px-3 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-widest border transition-all',
                tierFilter === tier
                  ? 'bg-primary text-white border-primary'
                  : 'bg-white/[0.03] text-white/60 border-white/10 hover:text-white'
              )}
            >
              {tier} ({counts[tier]})
            </button>
          ))}
          <button
            type="button"
            onClick={handleManualRefresh}
            disabled={refreshing}
            className="px-3 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-widest border border-white/10 bg-white/[0.04] text-secondary hover:bg-secondary/10 flex items-center gap-1.5"
          >
            <RefreshCcw className={cn('size-3', refreshing && 'animate-spin')} />
            Refresh
          </button>
        </div>
      </header>

      <div className="rounded-2xl overflow-hidden border border-white/5 shadow-2xl relative flex-1 min-h-[620px]">
        <LeafletMapInner zones={zones} tierFilter={tierFilter} />
      </div>

      <footer className="mt-4 flex flex-wrap items-center justify-between gap-4 shrink-0">
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-[10px] font-bold text-muted-foreground/60 uppercase tracking-widest flex items-center gap-2">
            <Globe className="size-3 text-secondary" />
            Telemetry Source: <span className="text-white">{oracleSource}</span>
          </p>
          {refreshError && (
            <span className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-300">
              {refreshError}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 text-[10px] font-black uppercase tracking-widest text-secondary">
          <ShieldCheck className="size-3.5" />
          IRDAI Sandbox Read-Only View
        </div>
      </footer>
    </div>
  );
}

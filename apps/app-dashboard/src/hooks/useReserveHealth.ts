'use client';

import { useEffect, useRef, useState } from 'react';
import { useDashboardStore } from '@/store/dashboardStore';
import { getGlobalReserves } from '@/services/api';

const USE_MOCK = process.env.NEXT_PUBLIC_USE_MOCK === 'true';

export function useReserveHealth() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const setReserveHealth = useDashboardStore((s) => s.setReserveHealth);
  const reconcilePausedZones = useDashboardStore((s) => s.reconcilePausedZones);
  const refreshVersion = useDashboardStore((s) => s.refreshVersion);
  const hasLiveDataRef = useRef(false);

  useEffect(() => {
    let active = true;
    async function fetchData() {
      try {
        if (USE_MOCK) {
          await new Promise((r) => setTimeout(r, 400));
          const { mockReserveHealth } = await import('@/data/mock/reserves');
          if (!active) return;
          setReserveHealth(mockReserveHealth);
          setError(null);
        } else {
          const pauseGenAtStart = useDashboardStore.getState().pauseGen;
          const data = await getGlobalReserves();
          if (!active) return;
          hasLiveDataRef.current = true;
          setReserveHealth(data);
          // Reconcile cached pause flags from the authoritative Oracle snapshot
          // only if no newer zone:status event arrived after this GET started.
          const pausedIds = data.cities.flatMap((city) =>
            city.zones.filter((z) => z.issuancesPaused).map((z) => z.id)
          );
          reconcilePausedZones(pausedIds, pauseGenAtStart);
          setError(null);
        }
      } catch {
        if (!active) return;
        if (hasLiveDataRef.current) {
          setError('Refresh failed; retaining last live snapshot');
          return;
        }
        const { mockReserveHealth } = await import('@/data/mock/reserves');
        if (!active) return;
        setReserveHealth(mockReserveHealth);
        setError('Using fallback data');
      } finally {
        if (active) setLoading(false);
      }
    }
    fetchData();
    return () => {
      active = false;
    };
  }, [setReserveHealth, reconcilePausedZones, refreshVersion]);

  return { loading, error };
}

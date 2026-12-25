'use client';

import { useEffect, useRef, useState } from 'react';
import { useDashboardStore } from '@/store/dashboardStore';
import { get72HrForecast } from '@/services/api';
import { ZoneForecast } from '@/types';

const USE_MOCK = process.env.NEXT_PUBLIC_USE_MOCK === 'true';

export function useForecasts() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [forecasts, setLocalForecasts] = useState<ZoneForecast[]>([]);
  const setForecasts = useDashboardStore((s) => s.setForecasts);
  const refreshVersion = useDashboardStore((s) => s.refreshVersion);
  const hasLiveDataRef = useRef(false);

  useEffect(() => {
    let active = true;
    async function fetchData() {
      try {
        if (USE_MOCK) {
          await new Promise((r) => setTimeout(r, 400));
          const { mockForecasts } = await import('@/data/mock/forecasts');
          if (!active) return;
          setLocalForecasts(mockForecasts);
          setForecasts(mockForecasts);
          setError(null);
        } else {
          const data = await get72HrForecast();
          if (!active) return;
          hasLiveDataRef.current = true;
          setLocalForecasts(data);
          setForecasts(data);
          setError(null);
        }
      } catch {
        if (!active) return;
        if (hasLiveDataRef.current) {
          setError('Refresh failed; retaining last live forecast');
          return;
        }
        const { mockForecasts } = await import('@/data/mock/forecasts');
        if (!active) return;
        setLocalForecasts(mockForecasts);
        setForecasts(mockForecasts);
        setError('Using fallback data');
      } finally {
        if (active) setLoading(false);
      }
    }
    fetchData();
    return () => {
      active = false;
    };
  }, [setForecasts, refreshVersion]);

  return { forecasts, loading, error };
}

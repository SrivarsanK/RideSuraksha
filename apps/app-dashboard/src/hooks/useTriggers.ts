'use client';

import { useEffect, useState } from 'react';
import { useDashboardStore } from '@/store/dashboardStore';
import { getActiveTriggers } from '@/services/api';
import { TriggerEvent } from '@/types';

const USE_MOCK = process.env.NEXT_PUBLIC_USE_MOCK === 'true';

export function useTriggers() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [triggers, setTriggers] = useState<TriggerEvent[]>([]);
  const setActiveTriggers = useDashboardStore((s) => s.setActiveTriggers);
  const refreshVersion = useDashboardStore((s) => s.refreshVersion);

  useEffect(() => {
    let active = true;
    async function fetchData() {
      try {
        if (USE_MOCK) {
          await new Promise((r) => setTimeout(r, 400));
          const { mockTriggers } = await import('@/data/mock/triggers');
          if (!active) return;
          setTriggers(mockTriggers);
          setActiveTriggers(mockTriggers);
          setError(null);
        } else {
          const data = await getActiveTriggers();
          if (!active) return;
          setTriggers(data);
          setActiveTriggers(data);
          setError(null);
        }
      } catch {
        const { mockTriggers } = await import('@/data/mock/triggers');
        if (!active) return;
        setTriggers(mockTriggers);
        setActiveTriggers(mockTriggers);
        setError('Using fallback data');
      } finally {
        if (active) setLoading(false);
      }
    }
    fetchData();
    return () => {
      active = false;
    };
  }, [setActiveTriggers, refreshVersion]);

  return { triggers, loading, error };
}

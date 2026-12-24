'use client';

import { useEffect, useState } from 'react';
import { useDashboardStore } from '@/store/dashboardStore';
import { getFlaggedClaims } from '@/services/api';
import { FraudAlert } from '@/types';

const USE_MOCK = process.env.NEXT_PUBLIC_USE_MOCK === 'true';

export function useFraudAlerts() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [authRequired, setAuthRequired] = useState(false);
  const [alerts, setAlerts] = useState<FraudAlert[]>([]);
  const setFraudAlerts = useDashboardStore((s) => s.setFraudAlerts);
  const insurerBearerToken = useDashboardStore((s) => s.insurerBearerToken);
  const refreshVersion = useDashboardStore((s) => s.refreshVersion);
  const fraudRefreshTick = useDashboardStore((s) => s.fraudRefreshTick);
  const fraudMutationGen = useDashboardStore((s) => s.fraudMutationGen);

  useEffect(() => {
    let active = true;
    const mutationGenAtStart = useDashboardStore.getState().fraudMutationGen;

    async function fetchData() {
      setLoading(true);
      try {
        if (USE_MOCK) {
          await new Promise((r) => setTimeout(r, 400));
          const { mockFraudAlerts } = await import('@/data/mock/fraud');
          if (!active) return;
          setAuthRequired(false);
          setError(null);
          setAlerts(mockFraudAlerts);
          setFraudAlerts(mockFraudAlerts);
          return;
        }

        const token = insurerBearerToken.trim();
        if (!token) {
          if (!active) return;
          setAuthRequired(true);
          setError(null);
          setAlerts([]);
          setFraudAlerts([]);
          return;
        }

        const data = await getFlaggedClaims(token);
        // Discard stale pre-mutation queue reads if a resolution committed while this GET was in flight.
        if (!active || useDashboardStore.getState().fraudMutationGen !== mutationGenAtStart) {
          return;
        }
        const activeItems = data.filter(
          (item) => item.status === 'PENDING_REVIEW' || item.status === 'INVESTIGATING'
        );
        setAuthRequired(false);
        setError(null);
        setAlerts(activeItems);
        setFraudAlerts(activeItems);
      } catch (err) {
        if (!active || useDashboardStore.getState().fraudMutationGen !== mutationGenAtStart) {
          return;
        }
        const msg =
          err instanceof Error ? err.message : 'Unable to authenticate with Rust Oracle fraud queue';
        setAuthRequired(false);
        setError(msg);
        setAlerts([]);
        setFraudAlerts([]);
      } finally {
        if (active && useDashboardStore.getState().fraudMutationGen === mutationGenAtStart) {
          setLoading(false);
        }
      }
    }
    fetchData();
    return () => {
      active = false;
    };
  }, [setFraudAlerts, insurerBearerToken, refreshVersion, fraudRefreshTick, fraudMutationGen]);

  return { alerts, loading, error, authRequired };
}

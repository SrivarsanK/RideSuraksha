'use client';

import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { ORACLE_API_URL } from '@/services/api';
import { useDashboardStore } from '@/store/dashboardStore';

type OracleStreamContextType = {
  isConnected: boolean;
  lastEventAt: string | null;
};

const OracleStreamContext = createContext<OracleStreamContextType>({
  isConnected: false,
  lastEventAt: null,
});

export const useOracleStream = () => useContext(OracleStreamContext);

const REFRESH_COALESCE_MS = 250;

export const SocketProvider = ({ children }: { children: React.ReactNode }) => {
  const [isConnected, setIsConnected] = useState(false);
  const [lastEventAt, setLastEventAt] = useState<string | null>(null);
  const hasConnectedOnceRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof EventSource === 'undefined') {
      return;
    }

    let coalesceTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleCoalescedRefresh = () => {
      if (coalesceTimer !== null) return;
      coalesceTimer = setTimeout(() => {
        coalesceTimer = null;
        useDashboardStore.getState().bumpRefreshVersion();
      }, REFRESH_COALESCE_MS);
    };

    const source = new EventSource(`${ORACLE_API_URL}/api/v1/stream`);

    source.addEventListener('oracle:connected', () => {
      setIsConnected(true);
      setLastEventAt(new Date().toISOString());
      if (hasConnectedOnceRef.current) {
        scheduleCoalescedRefresh();
      } else {
        hasConnectedOnceRef.current = true;
      }
    });

    source.addEventListener('oracle:poll', () => {
      setIsConnected(true);
      setLastEventAt(new Date().toISOString());
      scheduleCoalescedRefresh();
    });

    source.addEventListener('zone:status', (evt) => {
      setLastEventAt(new Date().toISOString());
      try {
        const parsed = JSON.parse((evt as MessageEvent).data);
        const eventData = parsed?.data;
        if (eventData?.zone_id && typeof eventData.issuances_paused === 'boolean') {
          useDashboardStore
            .getState()
            .setZonePaused(eventData.zone_id, eventData.issuances_paused);
        }
      } catch {
        // ignore malformed SSE frame
      }
      scheduleCoalescedRefresh();
    });

    source.addEventListener('trigger:fired', (evt) => {
      setLastEventAt(new Date().toISOString());
      // Coalesce burst trigger events + subsequent oracle:poll into one snapshot refresh,
      // while preserving refreshes for standalone simulated trigger events.
      scheduleCoalescedRefresh();
      try {
        const parsed = JSON.parse((evt as MessageEvent).data);
        const eventData = parsed?.data;
        if (eventData?.zone_name) {
          import('sonner').then(({ toast }) => {
            const label = eventData.is_simulated ? 'SANDBOX TRIGGER' : 'LIVE ORACLE TRIGGER';
            toast.warning(`${label}: ${eventData.name}`, {
              description: `${eventData.zone_name} (${eventData.actual_value} ${eventData.unit})`,
              duration: 8000,
            });
          });
        }
      } catch {
        // ignore malformed SSE frame
      }
    });

    source.onerror = () => {
      setIsConnected(false);
    };

    return () => {
      if (coalesceTimer !== null) {
        clearTimeout(coalesceTimer);
      }
      source.close();
      setIsConnected(false);
    };
  }, []);

  return (
    <OracleStreamContext.Provider value={{ isConnected, lastEventAt }}>
      {children}
    </OracleStreamContext.Provider>
  );
};

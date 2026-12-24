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

export const SocketProvider = ({ children }: { children: React.ReactNode }) => {
  const [isConnected, setIsConnected] = useState(false);
  const [lastEventAt, setLastEventAt] = useState<string | null>(null);
  const hasConnectedOnceRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof EventSource === 'undefined') {
      return;
    }

    const source = new EventSource(`${ORACLE_API_URL}/api/v1/stream`);

    source.addEventListener('oracle:connected', () => {
      setIsConnected(true);
      setLastEventAt(new Date().toISOString());
      // On SSE reconnect, invalidate cached REST snapshots so panels re-sync.
      if (hasConnectedOnceRef.current) {
        useDashboardStore.getState().bumpRefreshVersion();
      } else {
        hasConnectedOnceRef.current = true;
      }
    });

    source.addEventListener('oracle:poll', () => {
      setIsConnected(true);
      setLastEventAt(new Date().toISOString());
      useDashboardStore.getState().bumpRefreshVersion();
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
      useDashboardStore.getState().bumpRefreshVersion();
    });

    source.addEventListener('trigger:fired', (evt) => {
      setLastEventAt(new Date().toISOString());
      // Invalidate REST snapshots instead of pushing raw trigger events into gauge state.
      useDashboardStore.getState().bumpRefreshVersion();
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

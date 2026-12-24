'use client';

import { useEffect } from 'react';
import { useDashboardStore } from '@/store/dashboardStore';
import { useOracleStream } from '@/components/providers/socket-provider';

export function useSocket() {
  const { isConnected } = useOracleStream();
  const setSocketConnected = useDashboardStore((s) => s.setSocketConnected);

  useEffect(() => {
    setSocketConnected(isConnected);
  }, [isConnected, setSocketConnected]);
}

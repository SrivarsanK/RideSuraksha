'use client';

import { useEffect, useState } from 'react';
import { getLossRatio } from '@/services/api';
import { LossRatioDataPoint } from '@/types';

const USE_MOCK = process.env.NEXT_PUBLIC_USE_MOCK === 'true';

export function useLossRatio() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<LossRatioDataPoint[]>([]);

  useEffect(() => {
    async function fetchData() {
      try {
        if (USE_MOCK) {
          const { mockLossRatioData } = await import('@/data/mock/lossRatio');
          setData(mockLossRatioData);
        } else {
          const result = await getLossRatio();
          setData(result);
        }
      } catch {
        const { mockLossRatioData } = await import('@/data/mock/lossRatio');
        setData(mockLossRatioData);
        setError('Using local fallback series');
      } finally {
        setLoading(false);
      }
    }
    fetchData();
  }, []);

  return { data, loading, error };
}

import { describe, expect, it } from 'vitest';
import {
  CHENNAI_ZONES,
  createAnonymizedWorkerToken,
  estimateSandboxPremium,
} from '@/data/chennaiZones';
import {
  mapTriggerEventsToClaims,
  selectEligibleLatestTrigger,
} from '@/lib/api/dashboard';
import enDict from '@/app/[lang]/dictionaries/en.json';
import taDict from '@/app/[lang]/dictionaries/ta.json';

function collectKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  return Object.entries(obj).flatMap(([key, value]) => {
    const next = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return collectKeys(value as Record<string, unknown>, next);
    }
    return [next];
  });
}

describe('Bilingual EN/TA companion integrity', () => {
  it('maintains 100% key parity between en.json and ta.json with zero Aadhaar KYC keys', () => {
    const enKeys = collectKeys(enDict).sort();
    const taKeys = collectKeys(taDict).sort();
    expect(enKeys).toEqual(taKeys);
    expect(enKeys.some((k) => k.toLowerCase().includes('aadhaar'))).toBe(false);
    expect(enKeys.some((k) => k.toLowerCase().includes('pancard'))).toBe(false);
  });

  it('tracks all 62 Chennai zones and matches Rust actuarial pricing parity', () => {
    expect(CHENNAI_ZONES).toHaveLength(62);
    expect(estimateSandboxPremium(['CH-GRN-01'], 1)).toBe(5);
    expect(estimateSandboxPremium(['CH-RED-01', 'CH-RED-02', 'CH-ORG-01'], 3)).toBe(50);
    // Exact Rust parity check: CH-RED-01 (15) + CH-ORG-01 (10) = 25, 2d (1.25x), rain7d=10 (1.01x) -> 31.56
    expect(
      estimateSandboxPremium(['CH-RED-01', 'CH-ORG-01'], 2, {
        rainfall7dMm: 10,
        aqiLevel: 90,
        cycloneInForecast: false,
        isMonsoonSeason: false,
      })
    ).toBe(31.56);
  });

  it('preserves FLOOD and CIVIL trigger types and excludes already-claimed triggers from latestTrigger', () => {
    const remoteEvents = [
      {
        id: 'TRG-FLOOD-1',
        triggerType: 'FLOOD' as const,
        zoneId: 'CH-RED-01',
        timestamp: '2026-12-25T10:00:00Z',
        dataSource: 'open-meteo-live',
        thresholdValue: 65,
        actualValue: 80,
        status: 'ACTIVE' as const,
        metadata: { payoutAmount: 800, zoneName: 'Sholinganallur' },
      },
      {
        id: 'TRG-CIVIL-2',
        triggerType: 'CIVIL_DISRUPTION' as const,
        zoneId: 'CH-ORG-01',
        timestamp: '2026-12-25T10:05:00Z',
        dataSource: 'irdai-sandbox-simulation',
        thresholdValue: 1,
        actualValue: 1.5,
        status: 'ACTIVE' as const,
        metadata: { payoutAmount: 700, zoneName: 'Velachery' },
      },
    ];

    const mapped = mapTriggerEventsToClaims(remoteEvents);
    expect(mapped[0].type).toBe('FLOOD');
    expect(mapped[1].type).toBe('CIVIL');

    // Once TRG-FLOOD-1 is claimed locally, latestTrigger advances to TRG-CIVIL-2
    const nextTrigger = selectEligibleLatestTrigger(remoteEvents, [
      {
        id: 'SBX-1',
        sourceTriggerId: 'TRG-FLOOD-1',
        title: 'Sandbox Claim',
        type: 'FLOOD',
        zone: 'CH-RED-01',
        timestamp: '2026-12-25T10:10:00Z',
        amount: 800,
        fraudOutcome: 'APPROVED',
      },
    ]);
    expect(nextTrigger?.id).toBe('TRG-CIVIL-2');
    expect(nextTrigger?.status).toBe('PENDING_APP');
  });

  it('creates deterministic anonymized worker tokens without leaking raw identifiers', () => {
    const tokenA = createAnonymizedWorkerToken('swiggy', 'SWG-99881');
    const tokenB = createAnonymizedWorkerToken('swiggy', 'swg-99881');
    expect(tokenA).toBe(tokenB);
    expect(tokenA).toMatch(/^wkr_swi_[0-9a-f]{8}$/);
    expect(tokenA).not.toContain('99881');
  });
});

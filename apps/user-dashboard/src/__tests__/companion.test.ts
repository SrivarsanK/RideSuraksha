import { describe, expect, it } from 'vitest';
import {
  CHENNAI_ZONES,
  createAnonymizedWorkerToken,
  estimateSandboxPremium,
} from '@/data/chennaiZones';
import {
  getPendingClaimStorageKey,
  getWorkerClaimsStorageKey,
  getWorkerPendingUpiStorageKey,
  getWorkerPremiumStorageKey,
  getWorkerUpiStorageKey,
} from '@/lib/api';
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
    expect(enKeys).toContain('history.eventRainfall');
    expect(enKeys).toContain('history.statusOracleActive');
    expect(enKeys).toContain('history.statusSandboxApproved');
    expect(enKeys).toContain('history.legacyCutoverTitle');
    expect(enKeys).toContain('claims.auditRecoveredTitle');
    expect(enKeys).toContain('claims.auditMissingSessionTitle');
  });

  it('scopes browser sandbox ledger and pending handoff keys per signed-in worker', () => {
    expect(getWorkerClaimsStorageKey('user_alpha')).toBe('RideSuraksha_filed_claims_user_alpha');
    expect(getWorkerClaimsStorageKey('user_beta')).toBe('RideSuraksha_filed_claims_user_beta');
    expect(getWorkerClaimsStorageKey('user_alpha')).not.toBe(
      getWorkerClaimsStorageKey('user_beta')
    );
    expect(getPendingClaimStorageKey('SBX-1', 'user_alpha')).toBe(
      'RideSuraksha_pending_claim_user_alpha_SBX-1'
    );
    expect(getPendingClaimStorageKey('SBX-1', null)).toBe(
      'RideSuraksha_pending_claim_anonymous_SBX-1'
    );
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

  it('returns the persisted receipt on duplicate trigger submission without storing free-text reason', async () => {
    const store = new Map<string, string>();
    const prevWindow = globalThis.window;
    const prevLocalStorage = globalThis.localStorage;
    const prevFetch = globalThis.fetch;

    Object.defineProperty(globalThis, 'window', {
      value: {},
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
      configurable: true,
      writable: true,
    });
    globalThis.fetch = (async () =>
      ({
        ok: true,
        json: async () => ({ outcome: 'APPROVED' }),
      }) as Response) as typeof fetch;

    try {
      const { DashboardAPI } = await import('@/lib/api/dashboard');
      const { TriggerService } = await import('@/lib/api');

      const first = await DashboardAPI.applyForClaim({
        claimId: 'SBX-ORIG',
        sourceTriggerId: 'TRG-99',
        title: 'Heavy Rainfall',
        amount: 800,
        zone: 'CH-RED-01',
        triggerType: 'RAINFALL',
        userId: 'user_worker_1',
      });
      expect(first.success).toBe(true);
      expect(first.replayedExisting).toBe(false);
      expect(first.persistedClaim.id).toBe('SBX-ORIG');
      expect(first.persistedClaim.amount).toBe(800);
      expect('reason' in first.persistedClaim).toBe(false);

      // Different user on same browser cannot see worker_1's receipt
      expect(TriggerService.getFiledSandboxClaimById('SBX-ORIG', 'user_worker_2')).toBeUndefined();
      expect(TriggerService.getFiledSandboxClaimById('SBX-ORIG', 'user_worker_1')?.amount).toBe(800);

      // Re-submitting same sourceTriggerId with different amount replays the original receipt
      const replay = await DashboardAPI.applyForClaim({
        claimId: 'SBX-SECOND',
        sourceTriggerId: 'TRG-99',
        title: 'Different Title',
        amount: 500,
        zone: 'CH-ORG-01',
        triggerType: 'RAINFALL',
        userId: 'user_worker_1',
      });
      expect(replay.success).toBe(true);
      expect(replay.replayedExisting).toBe(true);
      expect(replay.recordId).toBe('SBX-ORIG');
      expect(replay.persistedClaim.amount).toBe(800);
      expect(replay.persistedClaim.zone).toBe('CH-RED-01');
      // Legacy origin-wide browser key is detected and cleared without auto-assigning to worker_2
      store.set('RideSuraksha_filed_claims', JSON.stringify([{ id: 'OLD-1' }]));
      expect(TriggerService.hasLegacyOriginClaims()).toBe(true);
      expect(TriggerService.getFiledSandboxClaims('user_worker_2')).toHaveLength(0);
      expect(TriggerService.clearLegacyOriginClaims()).toBe(true);
      expect(TriggerService.hasLegacyOriginClaims()).toBe(false);
      // Worker-scoped receipts for worker_1 remain intact after legacy cleanup
      expect(TriggerService.getFiledSandboxClaimById('SBX-ORIG', 'user_worker_1')?.amount).toBe(800);

      // Failed deletion reports false rather than silently claiming success
      store.set('RideSuraksha_filed_claims', JSON.stringify([{ id: 'OLD-2' }]));
      const origRemove = globalThis.localStorage.removeItem;
      globalThis.localStorage.removeItem = () => {
        throw new Error('Quota / blocked storage');
      };
      expect(TriggerService.clearLegacyOriginClaims()).toBe(false);
      expect(TriggerService.hasLegacyOriginClaims()).toBe(true);
      globalThis.localStorage.removeItem = origRemove;
      // Worker-scoped payout handle prefers newer pending choice and never adopts unowned legacy keys
      store.set('RideSuraksha_upi', 'legacy.other@upi');
      store.set(getWorkerUpiStorageKey('user_worker_1'), 'finalized.w1@upi');
      store.set(getWorkerPendingUpiStorageKey('user_worker_1'), 'pending.new.w1@upi');
      store.set(getWorkerPremiumStorageKey('user_worker_1'), '35');
      const summaryW1 = await DashboardAPI.getSummary('user_worker_1');
      expect(summaryW1.policy.upiId).toBe('pending.new.w1@upi');
      expect(summaryW1.policy.premiumAmount).toBe(35);

      // Different user does not inherit worker_1's or legacy origin-wide handle
      const summaryW2 = await DashboardAPI.getSummary('user_worker_2');
      expect(summaryW2.policy.upiId).toBe('rider.sandbox@upi');
    } finally {
      Object.defineProperty(globalThis, 'window', {
        value: prevWindow,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, 'localStorage', {
        value: prevLocalStorage,
        configurable: true,
        writable: true,
      });
      globalThis.fetch = prevFetch;
    }
  });
});

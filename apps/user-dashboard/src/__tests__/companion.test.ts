import { describe, expect, it } from 'vitest';
import {
  CHENNAI_ZONES,
  createAnonymizedWorkerToken,
  estimateSandboxPremium,
} from '@/data/chennaiZones';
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

  it('tracks all 62 Chennai zones and computes deterministic capped sandbox estimates', () => {
    expect(CHENNAI_ZONES).toHaveLength(62);
    expect(estimateSandboxPremium(['CH-GRN-01'], 1)).toBe(5);
    expect(estimateSandboxPremium(['CH-RED-01', 'CH-RED-02', 'CH-ORG-01'], 3)).toBe(50);
  });

  it('creates deterministic anonymized worker tokens without leaking raw identifiers', () => {
    const tokenA = createAnonymizedWorkerToken('swiggy', 'SWG-99881');
    const tokenB = createAnonymizedWorkerToken('swiggy', 'swg-99881');
    expect(tokenA).toBe(tokenB);
    expect(tokenA).toMatch(/^wkr_swi_[0-9a-f]{8}$/);
    expect(tokenA).not.toContain('99881');
  });
});

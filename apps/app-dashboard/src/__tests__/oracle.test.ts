import { describe, expect, it } from 'vitest';
import { CHENNAI_ZONES } from '@/data/chennaiZones';
import { ZONE_GEO_DATA } from '@/data/zones';
import {
  getCoverageRatioStatus,
  getLossRatioStatus,
  RAINFALL_THRESHOLD_3HR,
  AQI_THRESHOLD,
} from '@/constants/thresholds';

describe('Chennai 62-zone canonical risk taxonomy', () => {
  it('contains exactly 62 unique Chennai zones across Red/Orange/Green tiers', () => {
    expect(CHENNAI_ZONES).toHaveLength(62);
    expect(ZONE_GEO_DATA).toHaveLength(62);

    const red = CHENNAI_ZONES.filter((z) => z.tier === 'RED');
    const orange = CHENNAI_ZONES.filter((z) => z.tier === 'ORANGE');
    const green = CHENNAI_ZONES.filter((z) => z.tier === 'GREEN');

    expect(red).toHaveLength(18);
    expect(orange).toHaveLength(28);
    expect(green).toHaveLength(16);

    const uniqueIds = new Set(CHENNAI_ZONES.map((z) => z.id));
    expect(uniqueIds.size).toBe(62);
  });

  it('keeps all coordinates inside Chennai metropolitan bounds', () => {
    for (const zone of CHENNAI_ZONES) {
      expect(zone.lat).toBeGreaterThanOrEqual(12.8);
      expect(zone.lat).toBeLessThanOrEqual(13.3);
      expect(zone.lng).toBeGreaterThanOrEqual(80.0);
      expect(zone.lng).toBeLessThanOrEqual(80.35);
    }
  });
});

describe('Parametric threshold helpers', () => {
  it('classifies coverage and loss ratios deterministically', () => {
    expect(getCoverageRatioStatus(1.25)).toBe('GREEN');
    expect(getCoverageRatioStatus(1.05)).toBe('AMBER');
    expect(getCoverageRatioStatus(0.75)).toBe('RED');

    expect(getLossRatioStatus(58)).toBe('GREEN');
    expect(getLossRatioStatus(74)).toBe('AMBER');
    expect(getLossRatioStatus(92)).toBe('RED');

    expect(RAINFALL_THRESHOLD_3HR).toBe(35);
    expect(AQI_THRESHOLD).toBe(300);
  });
});

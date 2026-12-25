import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertConvexWritesEnabled,
  buildClerkTokenIdentifier,
  classifySandboxPayoutSubject,
  normalizeClerkIssuerDomain,
  normalizeOldSubjects,
  planUserIssuerReconciliation,
  validateSubjectMappings,
} from '../../convex/issuer';

const ORIGINAL_ISSUER = process.env.CLERK_JWT_ISSUER_DOMAIN;
const ORIGINAL_FREEZE = process.env.CONVEX_WRITE_FREEZE;

afterEach(() => {
  if (ORIGINAL_ISSUER === undefined) {
    delete process.env.CLERK_JWT_ISSUER_DOMAIN;
  } else {
    process.env.CLERK_JWT_ISSUER_DOMAIN = ORIGINAL_ISSUER;
  }
  if (ORIGINAL_FREEZE === undefined) {
    delete process.env.CONVEX_WRITE_FREEZE;
  } else {
    process.env.CONVEX_WRITE_FREEZE = ORIGINAL_FREEZE;
  }
  vi.resetModules();
});

async function loadAuthConfig(issuer?: string) {
  vi.resetModules();
  if (issuer === undefined) {
    delete process.env.CLERK_JWT_ISSUER_DOMAIN;
  } else {
    process.env.CLERK_JWT_ISSUER_DOMAIN = issuer;
  }
  const mod = await import('../../convex/auth.config');
  return mod.default;
}

describe('Convex Clerk auth.config.ts and issuer utilities', () => {
  it('normalizes a valid HTTPS Clerk issuer domain and binds applicationID convex', async () => {
    const config = await loadAuthConfig('  https://example-app.clerk.accounts.dev///  ');
    expect(config).toEqual({
      providers: [
        {
          domain: 'https://example-app.clerk.accounts.dev',
          applicationID: 'convex',
        },
      ],
    });
  });

  it('preserves non-root issuer paths without trailing slashes', async () => {
    const config = await loadAuthConfig('https://auth.example.com/clerk/');
    expect(config.providers[0].domain).toBe('https://auth.example.com/clerk');
  });

  it('fails closed when CLERK_JWT_ISSUER_DOMAIN is missing or blank', async () => {
    await expect(loadAuthConfig(undefined)).rejects.toThrow(/CLERK_JWT_ISSUER_DOMAIN must be set/);
    await expect(loadAuthConfig('   ')).rejects.toThrow(/CLERK_JWT_ISSUER_DOMAIN must be set/);
  });

  it('rejects malformed, non-HTTPS, credentialed, query, fragment, and bare ?/# issuer URLs', async () => {
    await expect(loadAuthConfig('not-a-url')).rejects.toThrow(/valid HTTPS URL/);
    await expect(loadAuthConfig('http://example-app.clerk.accounts.dev')).rejects.toThrow(
      /clean https:\/\/ issuer URL/
    );
    await expect(
      loadAuthConfig('https://user:pass@example-app.clerk.accounts.dev')
    ).rejects.toThrow(/clean https:\/\/ issuer URL/);
    await expect(
      loadAuthConfig('https://example-app.clerk.accounts.dev?foo=bar')
    ).rejects.toThrow(/clean https:\/\/ issuer URL/);
    await expect(
      loadAuthConfig('https://example-app.clerk.accounts.dev#frag')
    ).rejects.toThrow(/clean https:\/\/ issuer URL/);
    await expect(
      loadAuthConfig('https://example-app.clerk.accounts.dev?')
    ).rejects.toThrow(/clean https:\/\/ issuer URL/);
    await expect(
      loadAuthConfig('https://example-app.clerk.accounts.dev#')
    ).rejects.toThrow(/clean https:\/\/ issuer URL/);
  });

  it('enforces CONVEX_WRITE_FREEZE=true to block client and payout writes during cutover', () => {
    delete process.env.CONVEX_WRITE_FREEZE;
    expect(() => assertConvexWritesEnabled()).not.toThrow();

    process.env.CONVEX_WRITE_FREEZE = 'false';
    expect(() => assertConvexWritesEnabled()).not.toThrow();

    process.env.CONVEX_WRITE_FREEZE = 'true';
    expect(() => assertConvexWritesEnabled()).toThrow(/CONVEX_WRITE_FREEZE=true/);

    process.env.CONVEX_WRITE_FREEZE = '  TRUE  ';
    expect(() => assertConvexWritesEnabled()).toThrow(/CONVEX_WRITE_FREEZE=true/);
  });

  it('plans issuer identity reconciliation safely for subject-preserving and mapped cutovers', () => {
    const fromIssuer = normalizeClerkIssuerDomain('https://old-issuer.clerk.accounts.dev/');
    const toIssuer = normalizeClerkIssuerDomain('https://new-issuer.clerk.accounts.dev/');

    // Same-subject cutover preserves clerkId and rewrites tokenIdentifier issuer prefix
    const preserved = planUserIssuerReconciliation({
      tokenIdentifier: buildClerkTokenIdentifier(fromIssuer, 'user_abc123'),
      clerkId: 'user_abc123',
      normalizedFromIssuer: fromIssuer,
      normalizedToIssuer: toIssuer,
    });
    expect(preserved).toEqual({
      action: 'reconcile',
      oldSubject: 'user_abc123',
      newSubject: 'user_abc123',
      nextTokenIdentifier: 'https://new-issuer.clerk.accounts.dev|user_abc123',
    });

    // Explicit subject mapping rebinds old subject to verified target subject and skips unmapped users
    const mapping = validateSubjectMappings([
      { fromSubject: 'user_old_1', toSubject: 'user_new_1' },
      { fromSubject: 'user_same', toSubject: 'user_same' },
    ]);
    const mapped = planUserIssuerReconciliation({
      tokenIdentifier: 'https://old-issuer.clerk.accounts.dev|user_old_1',
      clerkId: 'user_old_1',
      normalizedFromIssuer: fromIssuer,
      normalizedToIssuer: toIssuer,
      subjectMap: mapping,
    });
    expect(mapped).toEqual({
      action: 'reconcile',
      oldSubject: 'user_old_1',
      newSubject: 'user_new_1',
      nextTokenIdentifier: 'https://new-issuer.clerk.accounts.dev|user_new_1',
    });

    const unmapped = planUserIssuerReconciliation({
      tokenIdentifier: 'https://old-issuer.clerk.accounts.dev|user_unmapped',
      clerkId: 'user_unmapped',
      normalizedFromIssuer: fromIssuer,
      normalizedToIssuer: toIssuer,
      subjectMap: mapping,
    });
    expect(unmapped.action).toBe('skip_unmapped_subject');

    // Mismatched clerkId is skipped fail-closed instead of being rewritten
    const mismatched = planUserIssuerReconciliation({
      tokenIdentifier: 'https://old-issuer.clerk.accounts.dev|user_sub_a',
      clerkId: 'user_sub_b',
      normalizedFromIssuer: fromIssuer,
      normalizedToIssuer: toIssuer,
    });
    expect(mismatched.action).toBe('skip_mismatched_clerk_id');

    // Non-matching issuer rows are ignored
    const otherIssuer = planUserIssuerReconciliation({
      tokenIdentifier: 'https://new-issuer.clerk.accounts.dev|user_already_cutover',
      clerkId: 'user_already_cutover',
      normalizedFromIssuer: fromIssuer,
      normalizedToIssuer: toIssuer,
    });
    expect(otherIssuer.action).toBe('ignore');
  });

  it('rejects duplicate, invalid, or overlapping changed subjectMappings while allowing self-mappings', () => {
    const valid = validateSubjectMappings([
      { fromSubject: 'user_self', toSubject: 'user_self' },
      { fromSubject: 'user_a', toSubject: 'user_x' },
      { fromSubject: 'user_b', toSubject: 'user_y' },
    ]);
    expect(valid.get('user_self')).toBe('user_self');
    expect(valid.get('user_a')).toBe('user_x');

    expect(() =>
      validateSubjectMappings([
        { fromSubject: 'user_a', toSubject: 'user_x' },
        { fromSubject: 'user_a', toSubject: 'user_y' },
      ])
    ).toThrow(/Duplicate fromSubject/);
    expect(() =>
      validateSubjectMappings([
        { fromSubject: 'user_a', toSubject: 'user_x' },
        { fromSubject: 'user_b', toSubject: 'user_x' },
      ])
    ).toThrow(/Duplicate toSubject/);
    expect(() =>
      validateSubjectMappings([
        { fromSubject: 'user_a', toSubject: 'user_b' },
        { fromSubject: 'user_b', toSubject: 'user_c' },
      ])
    ).toThrow(/Overlapping subjectMappings target/);
    expect(() =>
      validateSubjectMappings([{ fromSubject: 'bad|sub', toSubject: 'user_x' }])
    ).toThrow(/non-empty Clerk subjects/);
  });

  it('surfaces unmapped profile-less payout owners instead of silently skipping them', () => {
    const subjectMap = validateSubjectMappings([
      { fromSubject: 'user_old_1', toSubject: 'user_new_1' },
      { fromSubject: 'user_self', toSubject: 'user_self' },
    ]);
    const targetSubjects = new Set(subjectMap.values());

    expect(classifySandboxPayoutSubject('user_old_1', subjectMap, targetSubjects)).toEqual({
      action: 'rebind',
      toSubject: 'user_new_1',
    });
    expect(classifySandboxPayoutSubject('user_new_1', subjectMap, targetSubjects)).toEqual({
      action: 'already_target',
    });
    expect(classifySandboxPayoutSubject('user_self', subjectMap, targetSubjects)).toEqual({
      action: 'already_target',
    });
    expect(
      classifySandboxPayoutSubject('user_payout_only_omitted', subjectMap, targetSubjects)
    ).toEqual({
      action: 'unmapped',
      userId: 'user_payout_only_omitted',
    });
  });

  it('normalizes and validates oldSubjects fail-closed for paginated payout verification', () => {
    const normalized = normalizeOldSubjects(['  user_old_1 ', 'user_old_2', 'user_old_1']);
    expect(Array.from(normalized)).toEqual(['user_old_1', 'user_old_2']);

    expect(() => normalizeOldSubjects([])).toThrow(/at least one changed source Clerk subject/);
    expect(() => normalizeOldSubjects(['user_old_1', '   '])).toThrow(
      /non-empty Clerk subjects without '\|'/
    );
    expect(() => normalizeOldSubjects(['bad|subject'])).toThrow(
      /non-empty Clerk subjects without '\|'/
    );
  });

  it('keeps root convex/ and apps/user-dashboard/convex/ mirrored files identical', () => {
    const appConvexDir = path.resolve(__dirname, '../../convex');
    const rootConvexDir = path.resolve(__dirname, '../../../../convex');
    for (const file of ['issuer.ts', 'auth.config.ts', 'migrations.ts', 'users.ts', 'payments.ts']) {
      expect(fs.readFileSync(path.join(appConvexDir, file), 'utf8')).toBe(
        fs.readFileSync(path.join(rootConvexDir, file), 'utf8')
      );
    }
  });
});

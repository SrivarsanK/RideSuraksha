import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const ORIGINAL_ISSUER = process.env.CLERK_JWT_ISSUER_DOMAIN;

afterEach(() => {
  if (ORIGINAL_ISSUER === undefined) {
    delete process.env.CLERK_JWT_ISSUER_DOMAIN;
  } else {
    process.env.CLERK_JWT_ISSUER_DOMAIN = ORIGINAL_ISSUER;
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

describe('Convex Clerk auth.config.ts', () => {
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

  it('rejects malformed, non-HTTPS, credentialed, query, or fragment issuer URLs', async () => {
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
  });

  it('keeps root convex/auth.config.ts and apps/user-dashboard/convex/auth.config.ts identical', () => {
    const appConfigPath = path.resolve(__dirname, '../../convex/auth.config.ts');
    const rootConfigPath = path.resolve(__dirname, '../../../../convex/auth.config.ts');
    expect(fs.readFileSync(appConfigPath, 'utf8')).toBe(fs.readFileSync(rootConfigPath, 'utf8'));
  });
});

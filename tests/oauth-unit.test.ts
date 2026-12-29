/** Pure checks of the redirect-URI policy and token signing. */
import { beforeAll, describe, expect, it } from 'vitest';
import { applyServerEnv } from './env';
import { isAllowedRedirectUri, redirectMatches, sign, verify } from '@/lib/oauth';

beforeAll(() => applyServerEnv());

describe('redirect URI policy', () => {
  it.each([
    ['https://claude.ai/api/mcp/auth_callback', true],
    ['http://localhost:6274/oauth/callback', true],
    ['http://127.0.0.1:33418/callback', true],
    ['https://evil.example/callback', false],
    ['http://claude.ai/api/mcp/auth_callback', false],
    ['https://claude.ai/api/mcp/auth_callback/../x', false],
    ['http://localhost.evil.example/cb', false],
    ['javascript:alert(1)', false],
  ])('%s -> %s', (uri, allowed) => {
    expect(isAllowedRedirectUri(uri, [])).toBe(allowed);
  });

  it('matches loopback redirects on any port, nothing else', () => {
    expect(redirectMatches('http://localhost:5555/callback', ['http://localhost/callback'])).toBe(true);
    expect(redirectMatches('http://localhost:5555/other', ['http://localhost/callback'])).toBe(false);
    expect(redirectMatches('https://claude.ai/api/mcp/auth_callback', ['https://claude.ai/api/mcp/auth_callback'])).toBe(true);
  });
});

describe('signed tokens', () => {
  const issuer = 'http://localhost:3999';

  it('round-trips and refuses a token of another type', async () => {
    const t = await sign('code', { a: 1 }, issuer, 60);
    expect((await verify('code', t, issuer)).a).toBe(1);
    await expect(verify('access', t, issuer)).rejects.toThrow();
  });

  it('refuses a token signed with another secret', async () => {
    const t = await sign('access', { aud: 'x' }, issuer, 60);
    process.env.AUTH_SECRET = 'another-secret-another-secret-another-secret';
    await expect(verify('access', t, issuer, 'x')).rejects.toThrow();
    applyServerEnv();
  });

  it('refuses tokens after TOKEN_VERSION changes (revocation)', async () => {
    const t = await sign('refresh', {}, issuer, 60);
    process.env.TOKEN_VERSION = '2';
    await expect(verify('refresh', t, issuer)).rejects.toThrow();
    applyServerEnv();
  });
});

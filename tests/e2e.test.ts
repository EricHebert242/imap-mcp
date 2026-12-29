/**
 * End to end: start the built Next.js server, sign in with OAuth exactly like
 * an MCP client would (using the official MCP client SDK), then call every
 * tool over Streamable HTTP. Needs `npm run build` first (`npm test` does it).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  auth,
  Client,
  StreamableHTTPClientTransport,
  type OAuthClientProvider,
} from '@modelcontextprotocol/client';
import { BASE_URL, OWNER_PASSWORD, serverEnv, TEST_PORT } from './env';

const MCP_URL = `${BASE_URL}/api/mcp`;
const REDIRECT = 'http://localhost:7777/callback';
let server: ChildProcess;

beforeAll(async () => {
  server = spawn(
    process.execPath,
    [path.resolve(__dirname, '../node_modules/next/dist/bin/next'), 'start', '-p', String(TEST_PORT)],
    { cwd: path.resolve(__dirname, '..'), env: { ...process.env, ...serverEnv, NEXT_TELEMETRY_DISABLED: '1' }, stdio: 'ignore' },
  );
  const end = Date.now() + 60_000;
  while (Date.now() < end) {
    try {
      const r = await fetch(`${BASE_URL}/.well-known/oauth-authorization-server`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('Next.js server did not start');
});

afterAll(() => {
  server?.kill();
});

/** Plays the person typing the owner password on the consent page. */
async function approve(authorizationUrl: URL, password: string): Promise<Response> {
  const page = await fetch(authorizationUrl);
  const html = await page.text();
  const request = /name="request" value="([^"]+)"/.exec(html)?.[1];
  if (!request) throw new Error(`No consent form: ${page.status}`);
  return fetch(`${BASE_URL}/oauth/authorize`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ request, password, action: 'approve' }),
  });
}

class TestProvider implements OAuthClientProvider {
  info: any;
  stored: any;
  verifier = '';
  lastAuthUrl?: URL;
  get redirectUrl() { return REDIRECT; }
  get clientMetadata() {
    return { client_name: 'Test MCP client', redirect_uris: [REDIRECT], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' };
  }
  clientInformation() { return this.info; }
  saveClientInformation(i: any) { this.info = i; }
  tokens() { return this.stored; }
  saveTokens(t: any) { this.stored = t; }
  redirectToAuthorization(url: URL) { this.lastAuthUrl = url; }
  saveCodeVerifier(v: string) { this.verifier = v; }
  codeVerifier() { return this.verifier; }
}

describe('discovery and protection', () => {
  it('rejects calls without a token with 401 and a metadata pointer', async () => {
    const r = await fetch(MCP_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(r.status).toBe(401);
    expect(r.headers.get('www-authenticate')).toContain(`resource_metadata="${BASE_URL}/.well-known/oauth-protected-resource"`);
  });

  it('rejects a forged token', async () => {
    const r = await fetch(MCP_URL, {
      method: 'POST',
      headers: { authorization: 'Bearer abc.def.ghi', 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(r.status).toBe(401);
  });

  it('serves protected resource and authorization server metadata', async () => {
    const prm = await (await fetch(`${BASE_URL}/.well-known/oauth-protected-resource`)).json();
    expect(prm.resource).toBe(MCP_URL);
    expect(prm.authorization_servers).toEqual([BASE_URL]);
    const prm2 = await (await fetch(`${BASE_URL}/.well-known/oauth-protected-resource/api/mcp`)).json();
    expect(prm2.resource).toBe(MCP_URL);
    const as = await (await fetch(`${BASE_URL}/.well-known/oauth-authorization-server`)).json();
    expect(as.issuer).toBe(BASE_URL);
    expect(as.code_challenge_methods_supported).toEqual(['S256']);
    expect(as.registration_endpoint).toBe(`${BASE_URL}/oauth/register`);
  });

  it('refuses to register a redirect URI outside the allow-list', async () => {
    const r = await fetch(`${BASE_URL}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ redirect_uris: ['https://evil.example/cb'] }),
    });
    expect(r.status).toBe(400);
    expect((await r.json()).error).toBe('invalid_redirect_uri');
  });
});

describe('OAuth sign-in and tools', () => {
  const provider = new TestProvider();
  let client: Client;

  it('does not issue a code for a wrong owner password', async () => {
    expect(await auth(provider, { serverUrl: MCP_URL })).toBe('REDIRECT');
    const r = await approve(provider.lastAuthUrl!, 'wrong password');
    expect(r.status).toBe(200);
    expect(await r.text()).toContain('Mot de passe incorrect');
  });

  it('refuses a code exchanged with the wrong PKCE verifier', async () => {
    const r = await approve(provider.lastAuthUrl!, OWNER_PASSWORD);
    const code = new URL(r.headers.get('location')!).searchParams.get('code')!;
    const res = await fetch(`${BASE_URL}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT,
        client_id: provider.info.client_id,
        code_verifier: randomBytes(32).toString('base64url'),
      }),
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('invalid_grant');
  });

  it('lets the consent form redirect back to the client (CSP form-action)', async () => {
    // Browsers apply form-action to the redirect after the form is sent:
    // without the client's origin, "Autoriser" would silently do nothing.
    const page = await fetch(provider.lastAuthUrl!);
    const csp = page.headers.get('content-security-policy') ?? '';
    expect(csp).toContain(`form-action 'self' ${new URL(REDIRECT).origin}`);
    expect(await page.text()).toContain('corbeille');
  });

  it('completes the flow with the right password', async () => {
    const r = await approve(provider.lastAuthUrl!, OWNER_PASSWORD);
    expect(r.status).toBe(302);
    const location = new URL(r.headers.get('location')!);
    expect(location.origin + location.pathname).toBe(REDIRECT);
    expect(location.searchParams.get('iss')).toBe(BASE_URL);
    const code = location.searchParams.get('code')!;
    const iss = location.searchParams.get('iss')!;
    expect(await auth(provider, { serverUrl: MCP_URL, authorizationCode: code, iss })).toBe('AUTHORIZED');
    expect(provider.stored.access_token).toBeTruthy();
    expect(provider.stored.refresh_token).toBeTruthy();
  });

  it('lists four read-only tools and two cleanup tools marked destructive', async () => {
    client = new Client({ name: 'e2e', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), { authProvider: provider }));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'list_folders',
      'list_recent_messages',
      'move_messages',
      'read_message',
      'search_messages',
      'trash_messages',
    ]);
    for (const t of tools) {
      const changes = t.name === 'move_messages' || t.name === 'trash_messages';
      expect(t.annotations?.readOnlyHint).toBe(!changes);
      expect(t.annotations?.destructiveHint).toBe(changes);
      if (changes) expect(t.description).toMatch(/explicit confirmation/);
    }
  });

  const text = (r: any) => r.content[0].text as string;
  const data = (r: any) => JSON.parse(text(r).replace(/^Note:[^\n]*\n\n/, ''));

  it('calls list_folders', async () => {
    const r = await client.callTool({ name: 'list_folders', arguments: {} });
    expect(data(r).folders.map((f: any) => f.path)).toEqual(expect.arrayContaining(['INBOX', 'Infonuagique']));
  });

  it('calls list_recent_messages', async () => {
    const r = await client.callTool({ name: 'list_recent_messages', arguments: { limit: 3 } });
    expect(text(r)).toMatch(/^Note: email content below is third-party data/);
    expect(data(r).messages).toHaveLength(3);
  });

  it('calls search_messages to find "cloud" emails', async () => {
    const r = await client.callTool({ name: 'search_messages', arguments: { text: 'cloud' } });
    expect(data(r).totalMatches).toBe(2);
  });

  it('calls read_message', async () => {
    const found = data(await client.callTool({ name: 'search_messages', arguments: { folder: 'Infonuagique', text: 'budget' } }));
    const r = await client.callTool({ name: 'read_message', arguments: { folder: 'Infonuagique', uid: found.messages[0].uid } });
    expect(data(r).body).toContain('50 % du budget');
  });

  it('calls the cleanup tools (errors only, so the sample emails stay put)', async () => {
    const r: any = await client.callTool({ name: 'move_messages', arguments: { uids: [1], destination: 'Nulle part' } });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('does not exist');
    const tooMany: any = await client
      .callTool({ name: 'trash_messages', arguments: { uids: Array.from({ length: 51 }, (_, i) => i + 1) } })
      .catch((e) => ({ isError: true, content: [{ text: String(e) }] }));
    expect(tooMany.isError).toBe(true);
  });

  it('returns tool errors as readable results, and validates input', async () => {
    const r: any = await client.callTool({ name: 'read_message', arguments: { uid: 424242 } });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('No message with UID 424242');
    const bad: any = await client.callTool({ name: 'search_messages', arguments: { since: 'hier' } }).catch((e) => ({ isError: true, content: [{ text: String(e) }] }));
    expect(bad.isError).toBe(true);
  });

  it('refreshes tokens', async () => {
    const res = await fetch(`${BASE_URL}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: provider.stored.refresh_token, client_id: provider.info.client_id }),
    });
    expect(res.status).toBe(200);
    const t = await res.json();
    expect(t.access_token).toBeTruthy();
    expect(t.refresh_token).not.toBe(provider.stored.refresh_token);
    await client.close();
  });

  it('refuses a refresh token used as an access token', async () => {
    const r = await fetch(MCP_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${provider.stored.refresh_token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(r.status).toBe(401);
  });
});


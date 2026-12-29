/**
 * A tiny, single-user OAuth 2.1 authorization server, built into the same
 * deployment as the MCP server.
 *
 * Why: Claude custom connectors sign in with OAuth (MCP authorization spec).
 * There is exactly one legitimate user here (the mailbox owner), so instead of
 * accounts we have ONE owner password, typed on a consent page.
 *
 * Stateless by design (no database, fits Vercel functions): client ids,
 * authorization codes and tokens are all JWTs signed with AUTH_SECRET
 * (HMAC-SHA256). Their "typ" claim keeps them from being used for one another.
 *
 * Flow (what Claude does when you add the connector):
 *  1. Claude calls /api/mcp without a token -> 401 + pointer to metadata.
 *  2. Claude reads /.well-known/oauth-protected-resource, then
 *     /.well-known/oauth-authorization-server.
 *  3. Claude registers itself at /oauth/register (Dynamic Client Registration).
 *  4. Your browser opens /oauth/authorize: you type OWNER_PASSWORD and approve.
 *  5. Claude swaps the code at /oauth/token (with PKCE) for an access token
 *     and a refresh token, then calls /api/mcp with "Authorization: Bearer ...".
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { jwtVerify, SignJWT, type JWTPayload } from 'jose';
import { authConfig, MAIL_SCOPE } from './config';

export type TokenType = 'client' | 'authreq' | 'code' | 'access' | 'refresh';

export const CLAUDE_CALLBACKS = new Set([
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
]);

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

export class OAuthError extends Error {
  constructor(
    public code: string,
    public description: string,
    public status = 400,
  ) {
    super(description);
  }
}

export function sha256base64url(input: string): string {
  return createHash('sha256').update(input).digest('base64url');
}

/** Compare two secrets in constant time (hashing first equalises lengths). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

/**
 * Which redirect URIs may receive an authorization code:
 * Claude's hosted callback, loopback addresses (Claude Code, MCP Inspector),
 * and anything listed in EXTRA_REDIRECT_URIS.
 */
export function isAllowedRedirectUri(uri: string, extra: string[] = authConfig().extraRedirectUris): boolean {
  if (CLAUDE_CALLBACKS.has(uri) || extra.includes(uri)) return true;
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  return url.protocol === 'http:' && LOOPBACK.has(url.hostname) && !url.username && !url.password && !url.hash;
}

/**
 * Does a redirect_uri sent at authorize time match one registered by the client?
 * Exact match, except loopback where the port may differ (RFC 8252 §7.3).
 */
export function redirectMatches(requested: string, registered: string[]): boolean {
  if (registered.includes(requested)) return true;
  let req: URL;
  try {
    req = new URL(requested);
  } catch {
    return false;
  }
  if (req.protocol !== 'http:' || !LOOPBACK.has(req.hostname)) return false;
  return registered.some((r) => {
    try {
      const reg = new URL(r);
      return reg.protocol === 'http:' && reg.hostname === req.hostname && reg.pathname === req.pathname && reg.search === req.search;
    } catch {
      return false;
    }
  });
}

export async function sign(
  typ: TokenType,
  claims: JWTPayload,
  issuer: string,
  ttlSeconds?: number,
): Promise<string> {
  const cfg = authConfig();
  let jwt = new SignJWT({ ...claims, typ, ver: cfg.tokenVersion })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(issuer)
    .setIssuedAt()
    .setJti(crypto.randomUUID());
  if (ttlSeconds) jwt = jwt.setExpirationTime(`${ttlSeconds}s`);
  return jwt.sign(cfg.secret);
}

export async function verify(
  typ: TokenType,
  token: string,
  issuer: string,
  audience?: string,
): Promise<JWTPayload & Record<string, unknown>> {
  const cfg = authConfig();
  try {
    const { payload } = await jwtVerify(token, cfg.secret, {
      issuer,
      audience,
      algorithms: ['HS256'],
    });
    if (payload.typ !== typ) throw new Error('wrong token type');
    if (payload.ver !== cfg.tokenVersion) throw new Error('revoked');
    return payload as JWTPayload & Record<string, unknown>;
  } catch {
    throw new OAuthError(typ === 'client' ? 'invalid_client' : 'invalid_grant', `Invalid or expired ${typ}`);
  }
}

export interface ClientInfo {
  clientId: string;
  redirectUris: string[];
  clientName: string;
}

/** Decode a client_id (itself a signed JWT made at registration). */
export async function loadClient(clientId: string | null | undefined, issuer: string): Promise<ClientInfo> {
  if (!clientId) throw new OAuthError('invalid_client', 'Missing client_id');
  const p = await verify('client', clientId, issuer);
  return {
    clientId,
    redirectUris: (p.redirect_uris as string[]) ?? [],
    clientName: String(p.client_name ?? 'MCP client'),
  };
}

export function authorizationServerMetadata(issuer: string) {
  return {
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [MAIL_SCOPE],
    authorization_response_iss_parameter_supported: true,
  };
}

export async function issueTokens(opts: { issuer: string; resource: string; cid: string }) {
  const cfg = authConfig();
  const access = await sign(
    'access',
    { sub: 'owner', aud: opts.resource, scope: MAIL_SCOPE, cid: opts.cid },
    opts.issuer,
    cfg.accessTokenTtl,
  );
  const refresh = await sign(
    'refresh',
    { sub: 'owner', resource: opts.resource, scope: MAIL_SCOPE, cid: opts.cid },
    opts.issuer,
    cfg.refreshTokenTtl,
  );
  return {
    access_token: access,
    token_type: 'Bearer',
    expires_in: cfg.accessTokenTtl,
    refresh_token: refresh,
    scope: MAIL_SCOPE,
  };
}

export function oauthErrorResponse(err: unknown): Response {
  const e =
    err instanceof OAuthError ? err : new OAuthError('server_error', 'Unexpected error', 500);
  return Response.json(
    { error: e.code, error_description: e.description },
    { status: e.status, headers: { 'Cache-Control': 'no-store' } },
  );
}

/** Read a request body sent as form-urlencoded (the OAuth standard) or JSON. */
export async function readParams(req: Request): Promise<URLSearchParams> {
  const type = req.headers.get('content-type') ?? '';
  if (type.includes('application/json')) {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(body)) if (typeof v === 'string') params.set(k, v);
    return params;
  }
  return new URLSearchParams(await req.text());
}

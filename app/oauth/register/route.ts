/**
 * Dynamic Client Registration (RFC 7591). Claude calls this once when you add
 * the connector. Registration alone grants nothing: getting a token still
 * needs the owner password on the consent page.
 */
import { publicBaseUrl } from '@/lib/config';
import { isAllowedRedirectUri, OAuthError, oauthErrorResponse, sign } from '@/lib/oauth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const issuer = publicBaseUrl(req);
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) throw new OAuthError('invalid_client_metadata', 'Body must be JSON');

    const redirectUris = body.redirect_uris;
    if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > 10) {
      throw new OAuthError('invalid_redirect_uri', 'redirect_uris must be a non-empty array');
    }
    for (const uri of redirectUris) {
      if (typeof uri !== 'string' || !isAllowedRedirectUri(uri)) {
        throw new OAuthError('invalid_redirect_uri', `Redirect URI not allowed: ${String(uri).slice(0, 200)}`);
      }
    }
    const clientName = typeof body.client_name === 'string' ? body.client_name.slice(0, 100) : 'MCP client';

    // The client_id is a signed JWT that carries the registration itself,
    // so nothing has to be stored.
    const clientId = await sign('client', { redirect_uris: redirectUris, client_name: clientName }, issuer);

    return Response.json(
      {
        client_id: clientId,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: clientName,
        redirect_uris: redirectUris,
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      },
      { status: 201, headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (err) {
    return oauthErrorResponse(err);
  }
}

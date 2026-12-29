/**
 * Token endpoint: swaps an authorization code (with its PKCE verifier) or a
 * refresh token for a new access token + refresh token.
 */
import { publicBaseUrl, resourceUrl } from '@/lib/config';
import {
  issueTokens,
  loadClient,
  OAuthError,
  oauthErrorResponse,
  readParams,
  sha256base64url,
  verify,
} from '@/lib/oauth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const issuer = publicBaseUrl(req);
    const resource = resourceUrl(req);
    const p = await readParams(req);
    const grantType = p.get('grant_type');

    const requestedResource = p.get('resource');
    if (requestedResource && requestedResource.replace(/\/+$/, '') !== resource) {
      throw new OAuthError('invalid_target', 'Unknown resource');
    }

    if (grantType === 'authorization_code') {
      const client = await loadClient(p.get('client_id'), issuer);
      const cid = sha256base64url(client.clientId);
      const code = await verify('code', p.get('code') ?? '', issuer);

      if (code.cid !== cid) throw new OAuthError('invalid_grant', 'Code was issued to another client');
      if (code.redirect_uri !== p.get('redirect_uri')) throw new OAuthError('invalid_grant', 'redirect_uri mismatch');
      const verifier = p.get('code_verifier') ?? '';
      if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier) || sha256base64url(verifier) !== code.code_challenge) {
        throw new OAuthError('invalid_grant', 'PKCE verification failed');
      }
      return Response.json(await issueTokens({ issuer, resource, cid }), {
        headers: { 'Cache-Control': 'no-store', Pragma: 'no-cache' },
      });
    }

    if (grantType === 'refresh_token') {
      const refresh = await verify('refresh', p.get('refresh_token') ?? '', issuer);
      if (refresh.resource !== resource) throw new OAuthError('invalid_grant', 'Refresh token is for another resource');
      const clientId = p.get('client_id');
      if (clientId) {
        const client = await loadClient(clientId, issuer);
        if (sha256base64url(client.clientId) !== refresh.cid) {
          throw new OAuthError('invalid_grant', 'Refresh token was issued to another client');
        }
      }
      // Rotation: a new refresh token comes back with every refresh.
      return Response.json(await issueTokens({ issuer, resource, cid: String(refresh.cid) }), {
        headers: { 'Cache-Control': 'no-store', Pragma: 'no-cache' },
      });
    }

    throw new OAuthError('unsupported_grant_type', 'Only authorization_code and refresh_token are supported');
  } catch (err) {
    return oauthErrorResponse(err);
  }
}

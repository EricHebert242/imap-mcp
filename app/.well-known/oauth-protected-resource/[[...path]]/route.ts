/**
 * RFC 9728 protected resource metadata: tells Claude which authorization
 * server issues tokens for /api/mcp. Served both at
 * /.well-known/oauth-protected-resource and at
 * /.well-known/oauth-protected-resource/api/mcp (the path-suffixed form some
 * clients try first).
 */
import { generateProtectedResourceMetadata, metadataCorsOptionsRequestHandler } from 'mcp-handler';
import { MAIL_SCOPE, publicBaseUrl, resourceUrl } from '@/lib/config';

export const dynamic = 'force-dynamic';

export function GET(req: Request) {
  const metadata = generateProtectedResourceMetadata({
    authServerUrls: [publicBaseUrl(req)],
    resourceUrl: resourceUrl(req),
    additionalMetadata: { scopes_supported: [MAIL_SCOPE], resource_name: 'IMAP mailbox (read-only)' },
  });
  return Response.json(metadata, { headers: { 'Access-Control-Allow-Origin': '*' } });
}

export const OPTIONS = metadataCorsOptionsRequestHandler();

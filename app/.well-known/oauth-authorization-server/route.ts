/** RFC 8414 authorization server metadata: where Claude finds the OAuth endpoints. */
import { metadataCorsOptionsRequestHandler } from 'mcp-handler';
import { publicBaseUrl } from '@/lib/config';
import { authorizationServerMetadata } from '@/lib/oauth';

export const dynamic = 'force-dynamic';

export function GET(req: Request) {
  return Response.json(authorizationServerMetadata(publicBaseUrl(req)), {
    headers: { 'Access-Control-Allow-Origin': '*' },
  });
}

export const OPTIONS = metadataCorsOptionsRequestHandler();

/**
 * Authorization endpoint + consent page.
 *
 * GET  shows a small page: which app asks, where the code will be sent, and a
 *      field for OWNER_PASSWORD.
 * POST checks the password and redirects back to the client with a
 *      short-lived authorization code (bound to the client's PKCE challenge).
 */
import { authConfig, MAIL_SCOPE, publicBaseUrl, resourceUrl } from '@/lib/config';
import { loadClient, redirectMatches, safeEqual, sha256base64url, sign, verify } from '@/lib/oauth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const AUTHREQ_TTL = 10 * 60; // the consent page stays valid 10 minutes
const CODE_TTL = 120; // codes live 2 minutes

// Browsers also apply form-action to the redirect that follows a form
// submission, so the consent form must allow the client's origin: otherwise
// the 302 to claude.ai after "Autoriser" is silently blocked.
function pageHeaders(redirectOrigin?: string): Record<string, string> {
  const formAction = redirectOrigin ? `'self' ${redirectOrigin}` : "'self'";
  return {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}; frame-ancestors 'none'`,
    'Referrer-Policy': 'no-referrer',
  };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function page(body: string, status = 200, redirectOrigin?: string): Response {
  const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Autoriser l'accès à la boîte courriel</title>
<style>
body{font-family:system-ui,sans-serif;max-width:28rem;margin:3rem auto;padding:0 1rem;line-height:1.5;color:#222}
.box{border:1px solid #ddd;border-radius:12px;padding:1.25rem}
.host{font-family:ui-monospace,monospace;background:#f4f4f4;padding:.1rem .35rem;border-radius:4px}
.err{color:#b00020}
input[type=password]{width:100%;padding:.6rem;font-size:1rem;margin:.5rem 0 1rem;box-sizing:border-box}
button{padding:.6rem 1rem;font-size:1rem;border-radius:8px;border:1px solid #888;background:#fff;cursor:pointer}
button.primary{background:#222;color:#fff;border-color:#222}
</style></head><body><div class="box">${body}</div></body></html>`;
  return new Response(html, { status, headers: pageHeaders(redirectOrigin) });
}

function redirectWith(redirectUri: string, params: Record<string, string | undefined>): Response {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
  return new Response(null, { status: 302, headers: { Location: url.toString(), 'Cache-Control': 'no-store' } });
}

interface AuthRequest {
  client_id: string;
  client_name: string;
  redirect_uri: string;
  code_challenge: string;
  state?: string;
}

function consentForm(authReq: AuthRequest, requestToken: string, error?: string): Response {
  const redirect = new URL(authReq.redirect_uri);
  const redirectHost = redirect.host;
  return page(
    `<h1 style="font-size:1.25rem;margin-top:0">Autoriser l'accès à ta boîte courriel?</h1>
<p><strong>${escapeHtml(authReq.client_name)}</strong> demande à lire tes courriels et à les déplacer, vers un autre dossier ou vers la corbeille. Rien n'est supprimé définitivement.</p>
<p>Le code d'accès sera envoyé à <span class="host">${escapeHtml(redirectHost)}</span>.
N'approuve que si c'est bien toi qui viens d'ajouter ce connecteur dans Claude.</p>
${error ? `<p class="err">${escapeHtml(error)}</p>` : ''}
<form method="post" action="/oauth/authorize">
<input type="hidden" name="request" value="${escapeHtml(requestToken)}">
<label for="pw">Mot de passe du propriétaire</label>
<input id="pw" name="password" type="password" autocomplete="current-password" autofocus>
<button class="primary" type="submit" name="action" value="approve">Autoriser</button>
<button type="submit" name="action" value="deny">Refuser</button>
</form>`,
    200,
    redirect.origin,
  );
}

export async function GET(req: Request) {
  const issuer = publicBaseUrl(req);
  const q = new URL(req.url).searchParams;

  // 1. Client and redirect URI: if either is wrong we must NOT redirect.
  let client;
  try {
    client = await loadClient(q.get('client_id'), issuer);
  } catch {
    return page('<p class="err">Application inconnue (client_id invalide). Réessaie depuis Claude.</p>', 400);
  }
  const redirectUri = q.get('redirect_uri') ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : '');
  if (!redirectUri || !redirectMatches(redirectUri, client.redirectUris)) {
    return page('<p class="err">Adresse de retour (redirect_uri) non autorisée.</p>', 400);
  }

  // 2. Other problems are reported back to the client, as OAuth requires.
  const state = q.get('state') ?? undefined;
  const fail = (error: string, description: string) =>
    redirectWith(redirectUri, { error, error_description: description, state, iss: issuer });

  if (q.get('response_type') !== 'code') return fail('unsupported_response_type', 'Only response_type=code');
  const challenge = q.get('code_challenge');
  if (!challenge || q.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
    return fail('invalid_request', 'PKCE with S256 is required');
  }
  const resource = q.get('resource');
  if (resource && resource.replace(/\/+$/, '') !== resourceUrl(req)) return fail('invalid_target', 'Unknown resource');

  const authReq: AuthRequest = {
    client_id: client.clientId,
    client_name: client.clientName,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    state,
  };
  // The form carries the whole request, signed, so it can't be altered.
  const requestToken = await sign('authreq', { ...authReq }, issuer, AUTHREQ_TTL);
  return consentForm(authReq, requestToken);
}

export async function POST(req: Request) {
  const issuer = publicBaseUrl(req);
  const form = new URLSearchParams(await req.text());

  let authReq: AuthRequest;
  try {
    authReq = (await verify('authreq', form.get('request') ?? '', issuer)) as unknown as AuthRequest;
  } catch {
    return page("<p class=\"err\">Cette demande a expiré. Recommence l'ajout du connecteur dans Claude.</p>", 400);
  }

  if (form.get('action') !== 'approve') {
    return redirectWith(authReq.redirect_uri, {
      error: 'access_denied',
      error_description: 'The owner denied access',
      state: authReq.state,
      iss: issuer,
    });
  }

  if (!safeEqual(form.get('password') ?? '', authConfig().ownerPassword)) {
    // Slow down password guessing a little. See the guide for rate limiting.
    await new Promise((r) => setTimeout(r, 1500));
    return consentForm(authReq, form.get('request') ?? '', 'Mot de passe incorrect.');
  }

  const code = await sign(
    'code',
    {
      cid: sha256base64url(authReq.client_id),
      redirect_uri: authReq.redirect_uri,
      code_challenge: authReq.code_challenge,
      scope: MAIL_SCOPE,
    },
    issuer,
    CODE_TTL,
  );
  return redirectWith(authReq.redirect_uri, { code, state: authReq.state, iss: issuer });
}


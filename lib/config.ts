/**
 * Configuration read from environment variables.
 *
 * Secrets (IMAP password, owner password, signing secret) only ever come from
 * the environment (Vercel "Environment Variables" in production, .env.local in
 * development). They are never hard-coded and never logged.
 */
import { getPublicOrigin } from 'mcp-handler';

/**
 * The one OAuth scope this server knows: read the mailbox and move emails
 * (cleanup). The name stays `mail.read` so tokens already issued keep working.
 */
export const MAIL_SCOPE = 'mail.read';

/** Path of the MCP endpoint, relative to the site's origin. */
export const MCP_PATH = '/api/mcp';

function required(name: string): string {
  const value = process.env[name];
  if (!value || value.trim() === '') {
    // Only the variable's NAME goes into the error, never a value.
    throw new Error(`Missing required environment variable ${name}`);
  }
  return value;
}

export interface ImapConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

export function imapConfig(): ImapConfig {
  const host = required('IMAP_HOST');
  const port = Number(process.env.IMAP_PORT ?? '993');
  const secure = (process.env.IMAP_SECURE ?? 'true').toLowerCase() !== 'false';
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error('IMAP_PORT must be a valid port number');
  }
  // Without TLS from the start, the password would cross the network in clear
  // unless the server offers STARTTLS. We only allow that against a local test
  // server, never a real one.
  if (!secure && !LOOPBACK_HOSTS.has(host)) {
    throw new Error('IMAP_SECURE=false is only allowed for a local test server');
  }
  return { host, port, secure, user: required('IMAP_USER'), pass: required('IMAP_PASSWORD') };
}

export interface AuthConfig {
  /** Secret used to sign client ids, codes and tokens (HMAC-SHA256). */
  secret: Uint8Array;
  /** Password the owner types on the consent page to approve a connection. */
  ownerPassword: string;
  /** Bump this to revoke every token already issued. */
  tokenVersion: string;
  accessTokenTtl: number;
  refreshTokenTtl: number;
  /** Extra redirect URIs to allow, besides Claude's callback and loopback. */
  extraRedirectUris: string[];
}

export function authConfig(): AuthConfig {
  const secret = required('AUTH_SECRET');
  if (secret.length < 32) throw new Error('AUTH_SECRET must be at least 32 characters');
  const ownerPassword = required('OWNER_PASSWORD');
  if (ownerPassword.length < 12) throw new Error('OWNER_PASSWORD must be at least 12 characters');
  return {
    secret: new TextEncoder().encode(secret),
    ownerPassword,
    tokenVersion: process.env.TOKEN_VERSION ?? '1',
    accessTokenTtl: Number(process.env.ACCESS_TOKEN_TTL_SECONDS ?? 3600),
    refreshTokenTtl: Number(process.env.REFRESH_TOKEN_TTL_SECONDS ?? 30 * 24 * 3600),
    extraRedirectUris: (process.env.EXTRA_REDIRECT_URIS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  };
}

/**
 * Public origin of the deployment, e.g. https://mon-mcp.vercel.app.
 * Set PUBLIC_BASE_URL in production so the OAuth issuer and the resource URL
 * never depend on request headers.
 */
export function publicBaseUrl(req: Request): string {
  const fromEnv = process.env.PUBLIC_BASE_URL;
  return (fromEnv && fromEnv.trim() !== '' ? fromEnv : getPublicOrigin(req)).replace(/\/+$/, '');
}

/** The exact URL users paste in Claude, and the OAuth "resource"/audience. */
export function resourceUrl(req: Request): string {
  return `${publicBaseUrl(req)}${MCP_PATH}`;
}

/** Test settings. Everything points at a local fake mail server (GreenMail). */
export const IMAP = { host: '127.0.0.1', port: 3143, user: 'eric', pass: 'testpass' };

export const OWNER_PASSWORD = 'correct horse battery staple';
export const TEST_PORT = 3999;
export const BASE_URL = `http://localhost:${TEST_PORT}`;

export const serverEnv: Record<string, string> = {
  IMAP_HOST: IMAP.host,
  IMAP_PORT: String(IMAP.port),
  IMAP_SECURE: 'false',
  IMAP_USER: IMAP.user,
  IMAP_PASSWORD: IMAP.pass,
  AUTH_SECRET: 'test-secret-test-secret-test-secret-0123456789',
  OWNER_PASSWORD,
  PUBLIC_BASE_URL: BASE_URL,
  TOKEN_VERSION: '1',
};

export function applyServerEnv() {
  Object.assign(process.env, serverEnv);
}

/**
 * Starts GreenMail (fake IMAP server) if it isn't already running, then loads
 * the sample emails. Only ever talks to 127.0.0.1.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { ImapFlow } from 'imapflow';
import { IMAP } from './env';
import { fixtures } from './fixtures';

function portOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
  });
}

async function waitForPort(port: number, ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await portOpen(port)) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Nothing listening on port ${port}`);
}

export default async function setup() {
  let greenmail: ChildProcess | undefined;
  if (!(await portOpen(IMAP.port))) {
    const jar = path.resolve(__dirname, '../.greenmail/greenmail-standalone-2.1.19.jar');
    if (!existsSync(jar)) {
      throw new Error('GreenMail is not running. Start it with `npm run greenmail` (needs Java) or Docker, see README.fr.md.');
    }
    greenmail = spawn(
      'java',
      [
        '-Dgreenmail.setup.test.imap',
        '-Dgreenmail.setup.test.smtp',
        '-Dgreenmail.hostname=127.0.0.1',
        `-Dgreenmail.users=${IMAP.user}:${IMAP.pass}@test.local`,
        '-jar',
        jar,
      ],
      { stdio: 'ignore' },
    );
    await waitForPort(IMAP.port, 30_000);
  }

  // Load the sample emails into a clean mailbox.
  const client = new ImapFlow({ host: IMAP.host, port: IMAP.port, secure: false, doSTARTTLS: false, auth: { user: IMAP.user, pass: IMAP.pass }, logger: false });
  await client.connect();
  const folders = (await client.list()).map((f) => f.path);
  const fixtureFolders = [...new Set(fixtures.map((f) => f.folder))];
  for (const folder of fixtureFolders) {
    if (!folders.includes(folder)) await client.mailboxCreate(folder);
  }
  for (const folder of fixtureFolders) {
    const lock = await client.getMailboxLock(folder);
    try {
      if (client.mailbox && client.mailbox.exists > 0) await client.messageDelete('1:*');
    } finally {
      lock.release();
    }
  }
  for (const f of fixtures) await client.append(f.folder, f.raw, [], f.date);
  await client.logout();

  return async () => {
    greenmail?.kill();
  };
}

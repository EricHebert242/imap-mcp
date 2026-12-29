/**
 * The two cleanup actions (move, trash), against the fake mailbox.
 * They work in their own folders (Menage, Archive, Trash) so the other test
 * files keep their sample emails untouched.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ImapFlow } from 'imapflow';
import { applyServerEnv, IMAP } from './env';
import { MailError, MAX_BATCH, moveMessages, trashMessages } from '@/lib/imap';

const FOLDERS = ['Menage', 'Archive', 'Trash'];

function newClient() {
  return new ImapFlow({
    host: IMAP.host,
    port: IMAP.port,
    secure: false,
    doSTARTTLS: false,
    auth: { user: IMAP.user, pass: IMAP.pass },
    logger: false,
  });
}

function raw(subject: string) {
  return [
    'From: Infolettre <news@example.com>',
    'To: eric@test.local',
    `Subject: ${subject}`,
    'Date: Mon, 28 Dec 2026 07:00:00 -0500',
    'Content-Type: text/plain; charset=utf-8',
    '',
    `Contenu de ${subject}.`,
    '',
  ].join('\r\n');
}

/** UID → { subject, seen } of every email in a folder. */
async function contents(folder: string) {
  const client = newClient();
  await client.connect();
  const lock = await client.getMailboxLock(folder, { readOnly: true });
  const out = new Map<number, { subject: string; seen: boolean; deleted: boolean }>();
  try {
    if (client.mailbox && client.mailbox.exists > 0) {
      for await (const m of client.fetch('1:*', { uid: true, envelope: true, flags: true })) {
        out.set(m.uid, {
          subject: m.envelope?.subject ?? '',
          seen: m.flags?.has('\\Seen') ?? false,
          deleted: m.flags?.has('\\Deleted') ?? false,
        });
      }
    }
  } finally {
    lock.release();
    await client.logout();
  }
  return out;
}

const subjects = async (folder: string) => [...(await contents(folder)).values()].map((m) => m.subject).sort();

let uids: Record<string, number> = {};

beforeAll(() => applyServerEnv());

// Fresh folders before each test: Menage holds four emails, one already read.
beforeEach(async () => {
  const client = newClient();
  await client.connect();
  try {
    const existing = (await client.list()).map((f) => f.path);
    for (const f of FOLDERS) {
      if (!existing.includes(f)) await client.mailboxCreate(f);
      const lock = await client.getMailboxLock(f);
      try {
        if (client.mailbox && client.mailbox.exists > 0) await client.messageDelete('1:*');
      } finally {
        lock.release();
      }
    }
    await client.append('Menage', raw('Promo A'), [], new Date('2026-12-28T12:00:00Z'));
    await client.append('Menage', raw('Promo B'), ['\\Seen'], new Date('2026-12-28T12:01:00Z'));
    await client.append('Menage', raw('Promo C'), [], new Date('2026-12-28T12:02:00Z'));
    await client.append('Menage', raw('A garder'), [], new Date('2026-12-28T12:03:00Z'));
  } finally {
    await client.logout();
  }
  uids = {};
  for (const [uid, m] of await contents('Menage')) uids[m.subject] = uid;
});

afterAll(async () => {
  const client = newClient();
  await client.connect();
  try {
    for (const f of FOLDERS) await client.mailboxDelete(f).catch(() => {});
  } finally {
    await client.logout();
  }
});

describe('moveMessages', () => {
  it('moves only the given emails, and keeps read/unread status', async () => {
    const r = await moveMessages('Menage', [uids['Promo A'], uids['Promo B']], 'Archive');
    expect(r.moved.sort()).toEqual([uids['Promo A'], uids['Promo B']].sort());
    expect(r.notFound).toEqual([]);
    expect(await subjects('Menage')).toEqual(['A garder', 'Promo C']);
    const archived = [...(await contents('Archive')).values()];
    expect(archived.map((m) => m.subject).sort()).toEqual(['Promo A', 'Promo B']);
    expect(archived.find((m) => m.subject === 'Promo A')?.seen).toBe(false);
    expect(archived.find((m) => m.subject === 'Promo B')?.seen).toBe(true);
  });

  it('reports uids that are not in the folder, and moves the others', async () => {
    const r = await moveMessages('Menage', [uids['Promo C'], 999999], 'Archive');
    expect(r.moved).toEqual([uids['Promo C']]);
    expect(r.notFound).toEqual([999999]);
    expect(await subjects('Archive')).toEqual(['Promo C']);
  });

  it('refuses a destination folder that does not exist', async () => {
    await expect(moveMessages('Menage', [uids['Promo A']], 'Nulle part')).rejects.toThrow(/does not exist/);
    expect(await subjects('Menage')).toHaveLength(4);
  });

  it('refuses the same folder as source and destination', async () => {
    await expect(moveMessages('Menage', [uids['Promo A']], 'Menage')).rejects.toThrow(/already in that folder/);
  });

  it('refuses an unknown source folder', async () => {
    await expect(moveMessages('Inexistant', [1], 'Archive')).rejects.toBeInstanceOf(MailError);
  });

  it(`refuses an empty list and more than ${MAX_BATCH} emails`, async () => {
    await expect(moveMessages('Menage', [], 'Archive')).rejects.toThrow(/at least one/);
    const many = Array.from({ length: MAX_BATCH + 1 }, (_, i) => i + 1);
    await expect(moveMessages('Menage', many, 'Archive')).rejects.toThrow(/At most/);
  });
});

describe('trashMessages', () => {
  it('moves emails to the trash, where they stay (nothing deleted for good)', async () => {
    const r = await trashMessages('Menage', [uids['Promo A'], uids['Promo C']]);
    expect(r.destination).toBe('Trash');
    expect(await subjects('Menage')).toEqual(['A garder', 'Promo B']);
    const trash = [...(await contents('Trash')).values()];
    expect(trash.map((m) => m.subject).sort()).toEqual(['Promo A', 'Promo C']);
    expect(trash.every((m) => !m.deleted)).toBe(true);
  });

  it('refuses to act on the trash itself (no way to empty it)', async () => {
    await trashMessages('Menage', [uids['Promo A']]);
    const [inTrash] = [...(await contents('Trash')).keys()];
    await expect(trashMessages('Trash', [inTrash])).rejects.toThrow(/already in the trash/);
    expect(await subjects('Trash')).toEqual(['Promo A']);
  });

  it('leaves other emails of the folder untouched, even ones flagged \\Deleted', async () => {
    // A \Deleted flag set elsewhere must not lead to a permanent delete here.
    const client = newClient();
    await client.connect();
    const lock = await client.getMailboxLock('Menage');
    try {
      await client.messageFlagsAdd(String(uids['A garder']), ['\\Deleted'], { uid: true });
    } finally {
      lock.release();
      await client.logout();
    }
    await trashMessages('Menage', [uids['Promo A']]);
    expect(await subjects('Menage')).toEqual(['A garder', 'Promo B', 'Promo C']);
  });
});

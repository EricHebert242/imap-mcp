/** The IMAP layer, called directly against the fake mailbox. */
import { beforeAll, describe, expect, it } from 'vitest';
import { ImapFlow } from 'imapflow';
import { applyServerEnv, IMAP } from './env';
import { listFolders, listRecent, readMessage, searchMessages } from '@/lib/imap';

beforeAll(() => applyServerEnv());

describe('listFolders', () => {
  it('lists INBOX and custom folders with counts', async () => {
    const folders = await listFolders();
    const inbox = folders.find((f) => f.path === 'INBOX');
    const cloud = folders.find((f) => f.path === 'Infonuagique');
    expect(inbox?.messages).toBe(5);
    expect(cloud?.messages).toBe(1);
  });
});

describe('listRecent', () => {
  it('returns the newest emails first, limited', async () => {
    const msgs = await listRecent('INBOX', 2);
    expect(msgs).toHaveLength(2);
    expect(msgs[0].subject).toBe('Réductions de Noël'); // ISO-8859-1 encoded subject
    expect(msgs[1].subject).toBe('Azure: mise à jour de service');
    expect(msgs[0].from).toBe('Promo <promo@example.net>');
  });
});

describe('searchMessages', () => {
  it('searches by text anywhere (headers or body)', async () => {
    const r = await searchMessages({ folder: 'INBOX', text: 'cloud', limit: 20 });
    expect(r.messages.map((m) => m.subject).sort()).toEqual(
      ['Azure: mise à jour de service', 'Votre facture AWS Cloud de décembre'].sort(),
    );
  });

  it('searches by sender and by subject', async () => {
    const bySender = await searchMessages({ folder: 'INBOX', from: 'aws.amazon.com', limit: 20 });
    expect(bySender.messages).toHaveLength(1);
    const bySubject = await searchMessages({ folder: 'INBOX', subject: 'photos', limit: 20 });
    expect(bySubject.messages[0].from).toContain('marie@example.org');
  });

  it('filters by date range (since inclusive, before exclusive)', async () => {
    const r = await searchMessages({ folder: 'INBOX', since: '2026-12-01', before: '2026-12-15', limit: 20 });
    expect(r.messages.map((m) => m.subject)).toEqual(['Long rapport', 'Votre facture AWS Cloud de décembre']);
  });

  it('searches another folder', async () => {
    const r = await searchMessages({ folder: 'Infonuagique', subject: 'budget', limit: 20 });
    expect(r.totalMatches).toBe(1);
    expect(r.messages[0].folder).toBe('Infonuagique');
  });

  it('respects the limit but reports the total', async () => {
    const r = await searchMessages({ folder: 'INBOX', limit: 2 });
    expect(r.totalMatches).toBe(5);
    expect(r.messages).toHaveLength(2);
  });

  it('reports an unknown folder as a readable error', async () => {
    await expect(searchMessages({ folder: 'Nope', limit: 5 })).rejects.toThrow(/Cannot open folder "Nope"/);
  });
});

describe('readMessage', () => {
  async function uidOf(subject: string, folder = 'INBOX') {
    const r = await searchMessages({ folder, subject, limit: 1 });
    return r.messages[0].uid;
  }

  it('reads a plain-text, quoted-printable UTF-8 email', async () => {
    const m = await readMessage('INBOX', await uidOf('facture'), 20_000);
    expect(m.body).toContain('services cloud est prête');
    expect(m.bodyFormat).toBe('text/plain');
    expect(m.attachments).toEqual([]);
  });

  it('converts an HTML-only email to text, dropping style and script', async () => {
    const m = await readMessage('INBOX', await uidOf('Azure'), 20_000);
    expect(m.bodyFormat).toBe('text/html (converted to text)');
    expect(m.body).toContain('Mise à jour');
    expect(m.body).toContain('- Point un');
    expect(m.body).toContain('Merci & bonne journée');
    expect(m.body).not.toMatch(/alert|color:red|<p>/);
  });

  it('keeps link addresses in HTML emails and returns List-Unsubscribe', async () => {
    const m = await readMessage('Infolettres', await uidOf('Nouveautes', 'Infolettres'), 20_000);
    expect(m.body).toContain('Lisez notre article (https://nuage.example.com/blog?id=9&src=mail).');
    expect(m.body).toContain('Se désabonner (https://nuage.example.com/unsub?u=42&l=7) | Aide');
    expect(m.body).not.toContain('mailto:');
    expect(m.listUnsubscribe).toBe('<mailto:unsub@nuage.example.com?subject=unsub>, <https://nuage.example.com/unsub?u=42&l=7>');
  });

  it('leaves listUnsubscribe out when the email has no such header', async () => {
    const m = await readMessage('INBOX', await uidOf('facture'), 20_000);
    expect(m.listUnsubscribe).toBeUndefined();
  });

  it('prefers text/plain in multipart/alternative and decodes ISO-8859-1', async () => {
    const m = await readMessage('INBOX', await uidOf('ductions'), 20_000);
    expect(m.bodyFormat).toBe('text/plain');
    expect(m.body).toBe('Profitez des réductions de Noël!');
  });

  it('lists attachments without downloading them', async () => {
    const m = await readMessage('INBOX', await uidOf('Photos'), 20_000);
    expect(m.body).toContain('voici les photos');
    expect(m.attachments).toEqual([expect.objectContaining({ filename: 'menu.pdf', contentType: 'application/pdf' })]);
  });

  it('truncates long bodies', async () => {
    const m = await readMessage('INBOX', await uidOf('Long rapport'), 1000);
    expect(m.body.length).toBe(1000);
    expect(m.truncated).toBe(true);
  });

  it('does not mark the email as read', async () => {
    const uid = await uidOf('facture');
    await readMessage('INBOX', uid, 20_000);
    const client = new ImapFlow({ host: IMAP.host, port: IMAP.port, secure: false, doSTARTTLS: false, auth: { user: IMAP.user, pass: IMAP.pass }, logger: false });
    await client.connect();
    const lock = await client.getMailboxLock('INBOX', { readOnly: true });
    const msg = await client.fetchOne(String(uid), { flags: true }, { uid: true });
    lock.release();
    await client.logout();
    expect(msg && msg.flags?.has('\\Seen')).toBe(false);
  });

  it('reports a missing uid', async () => {
    await expect(readMessage('INBOX', 999_999, 1000)).rejects.toThrow(/No message with UID 999999/);
  });
});

describe('configuration guard', () => {
  it('refuses a non-TLS connection to a remote host', async () => {
    const saved = process.env.IMAP_HOST;
    process.env.IMAP_HOST = 'imap.example.com';
    await expect(listFolders()).rejects.toThrow(/only allowed for a local test server/);
    process.env.IMAP_HOST = saved;
  });
});

/**
 * Read-only access to an IMAP mailbox.
 *
 * Every function opens a fresh connection, does its work and logs out. That
 * fits serverless hosting (Vercel), where nothing stays alive between calls.
 *
 * Read-only by design:
 * - mailboxes are opened with EXAMINE (readOnly: true), so the server itself
 *   refuses changes and reading a message does not mark it as read (\Seen);
 * - this module has no function that sends, deletes, moves or flags mail.
 */
import { ImapFlow, type FetchMessageObject, type MessageStructureObject } from 'imapflow';
import type { Readable } from 'node:stream';
import { imapConfig } from './config';
import { formatAddresses, htmlToText, truncate } from './text';

/** Error whose message is safe to show to the model (no credentials). */
export class MailError extends Error {}

async function withClient<T>(fn: (client: ImapFlow) => Promise<T>): Promise<T> {
  const cfg = imapConfig();
  const client = new ImapFlow({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: { user: cfg.user, pass: cfg.pass },
    logger: false, // never log the IMAP conversation (it would include the LOGIN command)
    emitLogs: false,
    disableAutoIdle: true,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 45_000,
    tls: { minVersion: 'TLSv1.2' },
    // Plain IMAP is only accepted for a local test server (see config.ts).
    ...(cfg.secure ? {} : { doSTARTTLS: false }),
  });
  try {
    await client.connect();
  } catch (err) {
    throw new MailError(`Could not connect to the IMAP server: ${safeReason(err)}`);
  }
  try {
    return await fn(client);
  } finally {
    await client.logout().catch(() => client.close());
  }
}

/** Keep only a short, credential-free reason from an IMAP error. */
function safeReason(err: unknown): string {
  const e = err as { authenticationFailed?: boolean; code?: string; responseText?: string; message?: string };
  if (e?.authenticationFailed) return 'authentication failed (check IMAP_USER / IMAP_PASSWORD)';
  if (e?.code) return String(e.code);
  if (e?.responseText) return e.responseText.slice(0, 200);
  return (e?.message ?? 'unknown error').slice(0, 200);
}

async function openReadOnly<T>(client: ImapFlow, folder: string, fn: () => Promise<T>): Promise<T> {
  let lock;
  try {
    lock = await client.getMailboxLock(folder, { readOnly: true });
  } catch (err) {
    throw new MailError(`Cannot open folder "${folder}": ${safeReason(err)}`);
  }
  try {
    return await fn();
  } finally {
    lock.release();
  }
}

export interface FolderInfo {
  path: string;
  name: string;
  specialUse?: string;
  messages?: number;
  unseen?: number;
}

export async function listFolders(): Promise<FolderInfo[]> {
  return withClient(async (client) => {
    const list = await client.list({ statusQuery: { messages: true, unseen: true } });
    return list
      .filter((m) => !m.flags?.has('\\Noselect'))
      .map((m) => ({
        path: m.path,
        name: m.name,
        specialUse: m.specialUse || undefined,
        messages: m.status?.messages,
        unseen: m.status?.unseen,
      }));
  });
}

export interface MessageSummary {
  uid: number;
  folder: string;
  date?: string;
  from: string;
  to: string;
  subject: string;
  seen: boolean;
  size?: number;
}

function toSummary(folder: string, msg: FetchMessageObject): MessageSummary {
  const env = msg.envelope;
  const date = env?.date ?? msg.internalDate;
  return {
    uid: msg.uid,
    folder,
    date: date ? new Date(date).toISOString() : undefined,
    from: formatAddresses(env?.from),
    to: formatAddresses(env?.to),
    subject: env?.subject ?? '(no subject)',
    seen: msg.flags?.has('\\Seen') ?? false,
    size: msg.size,
  };
}

const SUMMARY_QUERY = { uid: true, envelope: true, flags: true, internalDate: true, size: true } as const;

/** Newest messages of a folder, newest first. */
export async function listRecent(folder: string, limit: number): Promise<MessageSummary[]> {
  return withClient((client) =>
    openReadOnly(client, folder, async () => {
      const mailbox = client.mailbox;
      const exists = mailbox ? mailbox.exists : 0;
      if (!exists) return [];
      const from = Math.max(1, exists - limit + 1);
      const out: MessageSummary[] = [];
      for await (const msg of client.fetch(`${from}:*`, SUMMARY_QUERY)) {
        out.push(toSummary(folder, msg));
      }
      return out.sort((a, b) => b.uid - a.uid).slice(0, limit);
    }),
  );
}

export interface SearchCriteria {
  folder: string;
  from?: string;
  to?: string;
  subject?: string;
  /** Matches headers and body (IMAP TEXT). */
  text?: string;
  /** Inclusive, YYYY-MM-DD. */
  since?: string;
  /** Exclusive, YYYY-MM-DD. */
  before?: string;
  unreadOnly?: boolean;
  limit: number;
}

export interface SearchResult {
  folder: string;
  totalMatches: number;
  messages: MessageSummary[];
}

export async function searchMessages(c: SearchCriteria): Promise<SearchResult> {
  const query: Record<string, unknown> = {};
  if (c.from) query.from = c.from;
  if (c.to) query.to = c.to;
  if (c.subject) query.subject = c.subject;
  if (c.text) query.text = c.text;
  if (c.since) query.since = new Date(`${c.since}T00:00:00Z`);
  if (c.before) query.before = new Date(`${c.before}T00:00:00Z`);
  if (c.unreadOnly) query.seen = false;
  if (Object.keys(query).length === 0) query.all = true;

  return withClient((client) =>
    openReadOnly(client, c.folder, async () => {
      const uids = (await client.search(query, { uid: true })) || [];
      const newest = [...uids].sort((a, b) => b - a).slice(0, c.limit);
      const messages: MessageSummary[] = [];
      if (newest.length > 0) {
        for await (const msg of client.fetch(newest.join(','), SUMMARY_QUERY, { uid: true })) {
          messages.push(toSummary(c.folder, msg));
        }
      }
      messages.sort((a, b) => b.uid - a.uid);
      return { folder: c.folder, totalMatches: uids.length, messages };
    }),
  );
}

export interface AttachmentInfo {
  filename: string;
  contentType: string;
  size?: number;
}

export interface FullMessage extends MessageSummary {
  cc: string;
  replyTo: string;
  body: string;
  bodyFormat: 'text/plain' | 'text/html (converted to text)' | 'none';
  truncated: boolean;
  attachments: AttachmentInfo[];
}

function filenameOf(node: MessageStructureObject): string | undefined {
  return node.dispositionParameters?.filename ?? node.parameters?.name;
}

function isAttachment(node: MessageStructureObject): boolean {
  return node.disposition === 'attachment' || (!!filenameOf(node) && !node.type.startsWith('multipart/'));
}

/** Walk the MIME tree: pick the best text part and list attachments. */
function analyseStructure(root: MessageStructureObject) {
  let plain: MessageStructureObject | undefined;
  let html: MessageStructureObject | undefined;
  const attachments: AttachmentInfo[] = [];
  const walk = (node: MessageStructureObject) => {
    if (node.childNodes?.length) {
      node.childNodes.forEach(walk);
      return;
    }
    if (isAttachment(node)) {
      attachments.push({ filename: filenameOf(node) ?? '(unnamed)', contentType: node.type, size: node.size });
    } else if (node.type === 'text/plain' && !plain) {
      plain = node;
    } else if (node.type === 'text/html' && !html) {
      html = node;
    }
  };
  walk(root);
  return { plain, html, attachments };
}

const MAX_PART_BYTES = 2 * 1024 * 1024;

async function readStream(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

export async function readMessage(folder: string, uid: number, maxChars: number): Promise<FullMessage> {
  return withClient((client) =>
    openReadOnly(client, folder, async () => {
      const msg = await client.fetchOne(
        String(uid),
        { ...SUMMARY_QUERY, bodyStructure: true },
        { uid: true },
      );
      if (!msg) throw new MailError(`No message with UID ${uid} in folder "${folder}"`);

      const env = msg.envelope;
      const { plain, html, attachments } = msg.bodyStructure
        ? analyseStructure(msg.bodyStructure)
        : { plain: undefined, html: undefined, attachments: [] };

      const chosen = plain ?? html;
      let body = '';
      let bodyFormat: FullMessage['bodyFormat'] = 'none';
      if (chosen) {
        // A single-part message has no part number; its body is part "1".
        const part = chosen.part ?? '1';
        const download = await client.download(String(uid), part, { uid: true, maxBytes: MAX_PART_BYTES });
        if (download.content) {
          const raw = await readStream(download.content); // already decoded to UTF-8 by imapflow
          body = chosen === plain ? raw.trim() : htmlToText(raw);
          bodyFormat = chosen === plain ? 'text/plain' : 'text/html (converted to text)';
        }
      }
      const cut = truncate(body, maxChars);

      return {
        ...toSummary(folder, msg),
        cc: formatAddresses(env?.cc),
        replyTo: formatAddresses(env?.replyTo),
        body: cut.text,
        bodyFormat,
        truncated: cut.truncated,
        attachments,
      };
    }),
  );
}

/**
 * Small text helpers: turn HTML mail into readable plain text and format
 * addresses. Kept dependency-free on purpose (fewer packages to audit).
 */

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  eacute: 'é', egrave: 'è', ecirc: 'ê', agrave: 'à', acirc: 'â', ccedil: 'ç',
  ocirc: 'ô', ucirc: 'û', ugrave: 'ù', icirc: 'î', iuml: 'ï', euml: 'ë',
  Eacute: 'É', Egrave: 'È', Agrave: 'À', Ccedil: 'Ç',
  laquo: '«', raquo: '»', rsquo: '\u2019', lsquo: '\u2018', ldquo: '\u201C', rdquo: '\u201D',
  hellip: '…', mdash: '\u2014', ndash: '\u2013', euro: '€', copy: '©', reg: '®',
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : match;
    }
    return NAMED_ENTITIES[code] ?? match;
  });
}

// Private-use characters that mark where a link URL goes back in (see below).
const URL_START = '\uE000';
const URL_END = '\uE001';

/** href value of an <a> tag's attributes, entities decoded, or undefined. */
function hrefOf(attributes: string): string | undefined {
  const m = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(attributes);
  if (!m) return undefined;
  return decodeEntities(m[1] ?? m[2] ?? m[3] ?? '').trim();
}

/** Link text and URL are "the same" when they differ only by case or a final slash. */
function sameAsUrl(text: string, url: string): boolean {
  const norm = (v: string) => v.trim().replace(/\/+$/, '').toLowerCase();
  return norm(text) === norm(url);
}

/**
 * Very small HTML -> text conversion, good enough for reading an email.
 *
 * Links keep their address: <a href="https://x">Se désabonner</a> becomes
 * "Se désabonner (https://x)". Only http and https links are kept; an empty
 * href, "#..." or "mailto:" (or any other scheme) leaves the text alone. When
 * the text already is the URL, it is not repeated.
 */
export function htmlToText(html: string): string {
  const urls: string[] = [];
  let s = html.replace(/[\uE000\uE001]/g, '');
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/<(head|style|script|title)[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  // Links: the URL is set aside and put back at the very end, so that tag
  // removal, entity decoding and whitespace clean-up never alter it.
  s = s.replace(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi, (_match, attributes: string, inner: string) => {
    const url = hrefOf(attributes);
    if (!url || !/^https?:\/\//i.test(url)) return inner;
    const text = decodeEntities(inner.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    if (text && sameAsUrl(text, url)) return inner;
    const marker = `${URL_START}${urls.push(url) - 1}${URL_END}`;
    return text ? `${inner} (${marker})` : marker; // image-only link: the URL alone
  });
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<li[^>]*>/gi, '\n- ');
  s = s.replace(/<\/(p|div|tr|li|h[1-6]|table|blockquote|section|article)\s*>/gi, '\n');
  s = s.replace(/<(p|div|tr|h[1-6]|table|blockquote)[^>]*>/gi, '\n');
  s = s.replace(/<\/t[dh]\s*>/gi, '\t');
  s = s.replace(/<[^>]+>/g, '');
  s = decodeEntities(s);
  s = s.replace(/[ \t\u00a0]+/g, ' ');
  s = s.replace(/ *\n */g, '\n');
  s = s.replace(/\n{3,}/g, '\n\n');
  s = s.replace(/\uE000(\d+)\uE001/g, (_m, i: string) => urls[Number(i)] ?? '');
  return s.trim();
}

/**
 * Value of one header in a raw header block (as fetched with IMAP
 * BODY[HEADER.FIELDS]), unfolded onto one line, or undefined if absent.
 */
export function headerValue(rawHeaders: string, name: string): string | undefined {
  const unfolded = rawHeaders.replace(/\r?\n[ \t]+/g, ' ');
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`^${escaped}[ \t]*:[ \t]*(.*)$`, 'im').exec(unfolded);
  const value = m?.[1].trim();
  return value ? value : undefined;
}

export function truncate(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  return { text: text.slice(0, maxChars), truncated: true };
}

export interface Address {
  name?: string;
  address?: string;
}

export function formatAddress(a: Address): string {
  if (a.name && a.address) return `${a.name} <${a.address}>`;
  return a.address ?? a.name ?? '';
}

export function formatAddresses(list?: Address[]): string {
  return (list ?? []).map(formatAddress).filter(Boolean).join(', ');
}

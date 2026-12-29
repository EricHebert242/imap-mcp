/** HTML → text conversion and header parsing (no mail server involved). */
import { describe, expect, it } from 'vitest';
import { headerValue, htmlToText } from '@/lib/text';

describe('htmlToText links', () => {
  it('keeps the address of an http(s) link after its text', () => {
    expect(htmlToText('<p><a href="https://news.example.com/unsub?id=42">Se désabonner</a></p>')).toBe(
      'Se désabonner (https://news.example.com/unsub?id=42)',
    );
    expect(htmlToText("<a href='http://example.org/a'>ici</a>")).toBe('ici (http://example.org/a)');
  });

  it('decodes HTML entities in the URL, and only once', () => {
    expect(htmlToText('<a href="https://x.example/u?a=1&amp;b=2">Lien</a>')).toBe('Lien (https://x.example/u?a=1&b=2)');
    // "&amp;lt;" in the source is the literal text "&lt;" in the URL: not decoded twice.
    expect(htmlToText('<a href="https://x.example/?q=&amp;lt;">Lien</a>')).toBe('Lien (https://x.example/?q=&lt;)');
  });

  it('leaves the text alone for an empty href, #anchors, mailto: and other schemes', () => {
    expect(htmlToText('<a href="">Vide</a>')).toBe('Vide');
    expect(htmlToText('<a href="#haut">Haut de page</a>')).toBe('Haut de page');
    expect(htmlToText('<a href="mailto:aide@example.com">Écrivez-nous</a>')).toBe('Écrivez-nous');
    expect(htmlToText('<a href="javascript:alert(1)">Clic</a>')).toBe('Clic');
    expect(htmlToText('<a name="ancre">Sans href</a>')).toBe('Sans href');
  });

  it('does not repeat the URL when the text already is the URL', () => {
    expect(htmlToText('<a href="https://example.com/">https://example.com</a>')).toBe('https://example.com');
    expect(htmlToText('<a href="https://example.com/a?x=1&amp;y=2">https://example.com/a?x=1&amp;y=2</a>')).toBe(
      'https://example.com/a?x=1&y=2',
    );
  });

  it('handles nested tags, other attributes and several links', () => {
    const html =
      '<p>Voir <a class="btn" target="_blank" href="https://a.example/1"><b>l&apos;offre</b></a> ' +
      'ou <a href="https://b.example/2">le site</a>.</p>';
    expect(htmlToText(html)).toBe("Voir l'offre (https://a.example/1) ou le site (https://b.example/2).");
  });

  it('shows the URL alone for a link with no text (e.g. an image)', () => {
    expect(htmlToText('<a href="https://img.example/go"><img src="x.png"></a>')).toBe('https://img.example/go');
  });
});

describe('headerValue', () => {
  const raw = 'List-Unsubscribe: <mailto:unsub@example.com>,\r\n <https://example.com/unsub?id=1>\r\nList-Id: x\r\n\r\n';

  it('returns an unfolded header, case-insensitively', () => {
    expect(headerValue(raw, 'list-unsubscribe')).toBe('<mailto:unsub@example.com>, <https://example.com/unsub?id=1>');
  });

  it('returns undefined when the header is absent or empty', () => {
    expect(headerValue(raw, 'X-Absent')).toBeUndefined();
    expect(headerValue('List-Unsubscribe:\r\n\r\n', 'List-Unsubscribe')).toBeUndefined();
    expect(headerValue('', 'List-Unsubscribe')).toBeUndefined();
  });
});

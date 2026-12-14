import { stripHtmlValidation } from '@gitroom/helpers/utils/strip.html.validation';
import { hasLinks, stripLinks } from '@gitroom/helpers/utils/strip.links';

const normal = (html: string, mention?: (id: string, name: string) => string) =>
  stripHtmlValidation('normal', html, true, false, false, mention);

// Bold and underline are published as look-alike letters. A link, a mention or
// an entity inside them was rewritten letter by letter as well.
describe('bold and underlined text', () => {
  it('keeps a link a platform can open', () => {
    expect(normal('<p><strong>Read https://postra.co.uk/blog?a=1&amp;b=2 now</strong></p>')).toBe(
      '𝗥𝗲𝗮𝗱 https://postra.co.uk/blog?a=1&b=2 𝗻𝗼𝘄'
    );
    // Without https:// too, and the question mark of a sentence is not a query.
    expect(normal('<p><strong>postra.co.uk?ref=abc</strong></p>')).toBe('postra.co.uk?ref=abc');
    expect(normal('<p><strong>postra.co.uk#plans</strong></p>')).toBe('postra.co.uk#plans');
    expect(normal('<p><strong>Is it postra.co.uk?</strong></p>')).toBe('𝗜𝘀 𝗶𝘁 postra.co.uk?');
    expect(normal('<p><strong><a href="https://postra.co.uk/x">our page</a></strong></p>')).toBe('https://postra.co.uk/x');
    expect(normal('<p><u>postra.co.uk</u></p>')).toBe('postra.co.uk');
  });

  it('keeps "&" an ampersand', () => {
    expect(normal('<p><strong>Tom &amp; Jerry</strong></p>')).toBe('𝗧𝗼𝗺 & 𝗝𝗲𝗿𝗿𝘆');
    expect(normal('<p><u>a &amp; b</u></p>')).toBe('a̲ & b̲');
    expect(normal('<p><strong>2 &lt; 3 &gt; 1</strong></p>')).toBe('𝟮 < 𝟯 > 𝟭');
  });

  it('keeps a mention a mention', () => {
    expect(
      normal(
        '<p><strong>Hi <span class="mention" data-mention-id="urn:li:1" data-mention-label="Ann">@Ann</span></strong></p>',
        (id, name) => `[${name}](${id})`
      )
    ).toBe('𝗛𝗶 [@Ann](urn:li:1)');
  });

  it('makes one bold letter bold, also when it is in the tag name', () => {
    expect(normal('<p><strong>s</strong></p>')).toBe('𝘀');
  });

  it('keeps plain bold text as it was', () => {
    expect(normal('<p><strong>Open 9 to 5</strong> today</p>')).toBe('𝗢𝗽𝗲𝗻 𝟵 𝘁𝗼 𝟱 today');
  });

  it('stays fast on a long text', () => {
    for (const html of [
      `<strong>${'https://postra.co.uk/a_(b),'.repeat(10000)}</strong>`,
      `<strong>${'<a href="x">'.repeat(5000)}</strong>`,
      `<strong>${'a.'.repeat(50000)}</strong>`,
      `<strong>${'https://a.co/('.repeat(5000)}</strong>`,
      '<strong>'.repeat(10000),
    ]) {
      const start = Date.now();
      normal(html);
      expect(Date.now() - start).toBeLessThan(2000);
    }
  });
});

describe('finding links', () => {
  it('takes the whole address and leaves the sentence around it', () => {
    expect(stripLinks('See https://maps.google.com/@51.4,-2.5,12z!3m1 now')).toBe('See now');
    expect(stripLinks('(more: https://en.wikipedia.org/wiki/Bath_(city))')).toBe('(more: )');
    expect(stripLinks('Visit https://postra.co.uk/x.')).toBe('Visit');
  });

  it('knows a bare domain from an email address', () => {
    expect(hasLinks('Visit postra.co.uk')).toBe(true);
    expect(hasLinks('Write to hello@postra.co.uk')).toBe(false);
  });
});

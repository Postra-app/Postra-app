import {
  countFacebookLinks,
  FacebookPart,
  hasCountedLink,
} from './facebook.links';

const post = (
  id: string,
  content: string,
  settings?: object
): FacebookPart => ({
  id,
  parentPostId: null,
  content,
  settings: settings ? JSON.stringify(settings) : null,
});
const comment = (id: string, parentPostId: string, content: string) => ({
  id,
  parentPostId,
  content,
});

describe('hasCountedLink', () => {
  it.each([
    '<p>See https://example.com/sale</p>',
    '<p>See example.co.uk today</p>',
    '<p>https://notfacebook.com/x</p>',
    '<p>https://facebook.com.example.org/x</p>',
    '<p>https://www.instagram.com/a and https://example.com</p>',
  ])('counts %s', (text) => expect(hasCountedLink(text)).toBe(true));

  it.each([
    '<p>No link here</p>',
    '<p>Write to hello@example.com</p>',
    '<p>https://www.facebook.com/events/1</p>',
    '<p>https://wa.me/441234567890</p>',
    '<p>https://www.threads.com/@a/post/1</p>',
    '',
    undefined,
  ])('does not count %s', (text) => expect(hasCountedLink(text)).toBe(false));
});

describe('countFacebookLinks', () => {
  it('counts a post with a link once, whatever its comments hold', () => {
    expect(
      countFacebookLinks([
        post('1', 'https://example.com'),
        comment('1a', '1', 'https://example.com/a'),
        comment('1b', '1a', 'https://example.com/b'),
      ])
    ).toBe(1);
  });

  it('counts the comments with a link under a post without one', () => {
    expect(
      countFacebookLinks([
        post('1', 'New in the shop'),
        comment('1a', '1', 'https://example.com/a'),
        comment('1b', '1a', 'https://example.com/b'),
        comment('1c', '1b', 'thank you'),
      ])
    ).toBe(2);
  });

  it('counts the embedded link of the settings and leaves stories out', () => {
    expect(
      countFacebookLinks([
        post('1', 'Text', { url: 'https://example.com' }),
        post('2', 'https://example.com', { post_type: 'story' }),
        post('3', 'Text', { url: '' }),
      ])
    ).toBe(1);
  });
});

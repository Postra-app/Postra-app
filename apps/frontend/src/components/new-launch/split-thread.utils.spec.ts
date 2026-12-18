import { keepsEveryWord, splitText } from '@gitroom/helpers/utils/split.text';
import { providerTextLength } from '@gitroom/helpers/utils/count.length';
import { isThreadChannel, plainPost, threadChannelLabel, threadParts, trailingHashtags, withThread } from './split-thread.utils';

const sentence = (n: number) => `Sentence number ${n} says something short about the bakery on our street.`;
const long = Array.from({ length: 13 }, (_, i) => sentence(i + 1)).join(' ');

describe('splitting a post into a thread', () => {
  it('is for the channels whose following posts are a thread', () => {
    expect(['x', 'threads', 'bluesky', 'mastodon'].every(isThreadChannel)).toBe(true);
    expect(['facebook', 'linkedin', 'instagram', 'tiktok', undefined].some(isThreadChannel)).toBe(false);
  });

  it('names the platform, and the account only when there are two of them', () => {
    const bluesky = { name: 'Postra', identifier: 'bluesky' };
    const x = { name: 'postra', identifier: 'x' };
    const second = { name: 'Bakery', identifier: 'x' };
    expect(threadChannelLabel(bluesky, [bluesky, x])).toBe('Bluesky');
    expect([x, second].map((channel) => threadChannelLabel(channel, [bluesky, x, second]))).toEqual([
      'X (postra)',
      'X (Bakery)',
    ]);
  });

  it.each([['x', 280], ['threads', 500], ['bluesky', 300], ['mastodon', 500]])(
    '%s: every part fits, no word is lost',
    (channel, limit) => {
      expect(long.length).toBeGreaterThan(900);
      const parts = threadParts(splitText(long, limit), '', channel, limit);
      expect(parts.length).toBeGreaterThan(1);
      expect(parts.every((part) => providerTextLength(channel, part) <= limit)).toBe(true);
      expect(keepsEveryWord(parts, long)).toBe(true);
    }
  );

  it('counts the way the platform does: an emoji is two on X', () => {
    const emoji = Array.from({ length: 60 }, () => '🍞🥐🥖 x').join(' ');
    const parts = threadParts(splitText(emoji, 280), '', 'x', 280);
    expect(parts.every((part) => providerTextLength('x', part) <= 280)).toBe(true);
    expect(keepsEveryWord(parts, emoji)).toBe(true);
  });

  it('keeps the hashtags of the post on the first part', () => {
    const { body, tags } = trailingHashtags(`${long}\n\n#Bakery #Bath`);
    expect([body, tags]).toEqual([long, '#Bakery #Bath']);
    const parts = threadParts(splitText(body, 280), tags, 'x', 280);
    expect(parts[0].endsWith('\n\n#Bakery #Bath')).toBe(true);
    expect(parts.every((part) => providerTextLength('x', part) <= 280)).toBe(true);
    expect(keepsEveryWord([parts[0].replace(tags, ''), ...parts.slice(1)], body)).toBe(true);
  });

  it('leaves a hashtag inside the text, and a text of hashtags alone', () => {
    expect(trailingHashtags('We love #Bath in winter').tags).toBe('');
    expect(trailingHashtags('#one #two')).toEqual({ body: '#one #two', tags: '' });
  });

  it('does not lose hashtags that leave no room for text', () => {
    const tags = Array.from({ length: 24 }, (_, i) => `#hashtag${i}`).join(' ');
    const parts = threadParts(splitText(long, 280), tags, 'x', 280);
    expect(keepsEveryWord(parts, long + tags)).toBe(true);
  });

  it('keeps pictures and delay on the first part, and the posts around it', () => {
    const media = [{ id: 'm', path: 'https://cdn.test/a.png' }];
    const values = [
      { id: 'a', content: '<p>Before</p>', delay: 0, media: [] as typeof media },
      { id: 'b', content: '<p>Long</p>', delay: 5, media },
      { id: 'c', content: '<p>After</p>', delay: 0, media: [] as typeof media },
    ];
    let n = 0;
    const thread = withThread(values, 1, ['One & two', 'Three'], () => `new${n++}`);
    expect(thread.map((v) => [v.id, plainPost(v), v.delay, v.media.length])).toEqual([
      ['a', 'Before', 0, 0],
      ['b', 'One & two', 5, 1],
      ['new0', 'Three', 0, 0],
      ['c', 'After', 0, 0],
    ]);
  });
});

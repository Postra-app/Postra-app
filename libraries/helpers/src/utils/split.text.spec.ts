import { cutAtWord, splitText } from './split.text';

const words = (text: string) => text.split(/\s+/).filter(Boolean);

describe('splitText', () => {
  const post =
    'Write down the last three complaints you had. Read them again a month later. You will be surprised how useful they are.';

  it('keeps every word and the limit', () => {
    for (const max of [10, 25, 50, 80, 119]) {
      const parts = splitText(post, max);
      expect(parts.every((part) => part.length <= max && part)).toBe(true);
      expect(words(parts.join(' '))).toEqual(words(post));
    }
  });

  it('cuts after a sentence when it can', () => {
    expect(splitText(post, 80)).toEqual([
      'Write down the last three complaints you had. Read them again a month later.',
      'You will be surprised how useful they are.',
    ]);
  });

  it('leaves a text that fits alone', () => {
    expect(splitText('Short.', 80)).toEqual(['Short.']);
  });

  it('cuts a word longer than the limit, but not an emoji', () => {
    expect(splitText('x'.repeat(25), 10)).toEqual(['x'.repeat(10), 'x'.repeat(10), 'xxxxx']);
    expect(splitText('aaaaaaaaa🎉bbb', 10)).toEqual(['aaaaaaaaa', '🎉bbb']);
  });
});

describe('cutAtWord', () => {
  it('ends on a whole word, without a trailing comma', () => {
    expect(cutAtWord('A calendar, and a design editor', 14)).toBe('A calendar');
    expect(cutAtWord('A calendar, and a design editor', 15)).toBe('A calendar, and');
    expect(cutAtWord('Fits.', 14)).toBe('Fits.');
  });

  it('still returns something for one long word', () => {
    expect(cutAtWord('x'.repeat(30), 10)).toBe('x'.repeat(10));
  });
});

import {
  JoinClip,
  joinProblem,
  joinRequest,
  moveClip,
  typedSeconds,
} from '@gitroom/frontend/components/video-studio/join-request';

const clip = (extra: Partial<JoinClip> = {}): JoinClip => ({
  key: 'k',
  id: 'm1',
  path: 'https://cdn/m1.mp4',
  start: '',
  end: '',
  caption: '',
  ...extra,
});

describe('Join clips: what the form sends', () => {
  it('reads seconds as typed, with a comma or a point', () => {
    expect(typedSeconds('')).toBeUndefined();
    expect(typedSeconds(' 2 ')).toBe(2);
    expect(typedSeconds('1,5')).toBe(1.5);
    expect(typedSeconds('abc')).toBeNaN();
    expect(typedSeconds('-1')).toBeNaN();
  });

  it('sends only what was filled in, and the clips in the order shown', () => {
    expect(
      joinRequest(
        [
          clip({ id: 'a' }),
          clip({ id: 'b', start: '1', end: '4,5', caption: '  Open late  ' }),
        ],
        'auto',
        { on: false, text: 'ignored' }
      )
    ).toEqual({
      clips: [
        { id: 'a' },
        { id: 'b', start: 1, end: 4.5, caption: 'Open late' },
      ],
    });
  });

  it('sends a shape only when one was picked, and the end card with or without text', () => {
    expect(
      joinRequest([clip()], 'square', { on: true, text: ' example.com ' })
    ).toEqual({
      clips: [{ id: 'm1' }],
      output: 'square',
      endCard: { text: 'example.com' },
    });
    expect(joinRequest([clip()], 'auto', { on: true, text: '' })).toEqual({
      clips: [{ id: 'm1' }],
      endCard: {},
    });
  });

  it('stops an empty list, a number that is not one and an end before the start', () => {
    expect(joinProblem([])).toEqual({ kind: 'empty' });
    expect(joinProblem([clip(), clip({ start: 'x' })])).toEqual({
      kind: 'number',
      clip: 2,
    });
    expect(joinProblem([clip({ start: '5', end: '2' })])).toEqual({
      kind: 'order',
      clip: 1,
    });
    expect(joinProblem([clip({ start: '2', end: '5' }), clip()])).toBeNull();
  });

  it('moves a clip up and down and leaves the ends where they are', () => {
    expect(moveClip(['a', 'b', 'c'], 1, -1)).toEqual(['b', 'a', 'c']);
    expect(moveClip(['a', 'b', 'c'], 1, 1)).toEqual(['a', 'c', 'b']);
    expect(moveClip(['a', 'b', 'c'], 0, -1)).toEqual(['a', 'b', 'c']);
    expect(moveClip(['a', 'b', 'c'], 2, 1)).toEqual(['a', 'b', 'c']);
  });
});

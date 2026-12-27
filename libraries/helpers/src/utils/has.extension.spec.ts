import { hasExtension } from '@gitroom/helpers/utils/has.extension';

describe('hasExtension', () => {
  it.each([
    ['https://cdn.test/clip.mp4', true],
    ['https://cdn.test/CLIP.MP4', true],
    ['https://cdn.test/clip.mp4?v=2#t=1', true],
    ['/uploads/clip.mp4', true],
    ['https://cdn.test/photo.jpg?source=clip.mp4', false],
    ['https://cdn.test/clip.mp4.jpg', false],
    ['https://cdn.test/photo.jpg', false],
    ['', false],
    [undefined, false],
  ])('%s is an mp4: %s', (path, expected) => {
    expect(hasExtension(path, 'mp4')).toBe(expected);
    expect(hasExtension(path, '.mp4')).toBe(expected);
  });
});

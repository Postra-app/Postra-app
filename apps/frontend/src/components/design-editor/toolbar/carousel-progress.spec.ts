import { carouselPercent } from './carousel-progress';

describe('carouselPercent', () => {
  it('only goes forward, from the text to the last slide on the canvas', () => {
    const steps = [
      carouselPercent({ step: 'slides' }),
      carouselPercent({ step: 'backgrounds', done: 0, total: 3 }),
      carouselPercent({ step: 'backgrounds', done: 1, total: 3 }),
      carouselPercent({ step: 'backgrounds', done: 3, total: 3 }),
      carouselPercent({ step: 'canvas', done: 1, total: 3 }),
      carouselPercent({ step: 'canvas', done: 3, total: 3 }),
    ];
    steps.slice(1).forEach((p, i) => expect(p).toBeGreaterThan(steps[i]));
    expect(steps.at(-1)).toBe(100);
  });

  it('gives most of the bar to the pictures, which take most of the wait', () => {
    const pictures =
      carouselPercent({ step: 'backgrounds', done: 3, total: 3 }) -
      carouselPercent({ step: 'backgrounds', done: 0, total: 3 });
    expect(pictures).toBeGreaterThanOrEqual(70);
  });
});

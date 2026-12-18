// How far a carousel is, from the steps /media/generate-carousel-design/stream
// sends and the slides Studio has put on the canvas: one bar for the whole
// wait. The text is quick, the pictures take most of it.

export type CarouselStep =
  | { step: 'slides' }
  | { step: 'backgrounds'; done: number; total: number }
  | { step: 'canvas'; done: number; total: number };

const TEXT_ENDS = 15;
const PICTURES_END = 90;

export const carouselPercent = (s: CarouselStep): number => {
  if (s.step === 'slides') return 5;
  const share = s.total > 0 ? Math.min(1, s.done / s.total) : 1;
  if (s.step === 'backgrounds') return Math.round(TEXT_ENDS + share * (PICTURES_END - TEXT_ENDS));
  return Math.round(PICTURES_END + share * (100 - PICTURES_END));
};

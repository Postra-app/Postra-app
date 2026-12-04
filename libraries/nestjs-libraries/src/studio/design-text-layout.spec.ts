import { DesignRenderService } from './design-render.service';
import { PostDesignLayout, PostDesignSpec } from './post-design-spec';

// The agent's month of drafts: on a 16:9 picture the two-line headline
// "Quality Beats / Quantity" was drawn over the subtext and the button, because
// every block had a fixed top. Read back from the SVG the server renders.
const blocks = (svg: string) =>
  [...svg.matchAll(/<text [^>]*font-size="(\d+)"[^>]*>(.*?)<\/text>/g)].map(([, size, inner]) => {
    const ys = [...inner.matchAll(/y="(\d+)"/g)].map((m) => Number(m[1]));
    const fontSize = Number(size);
    // From the top of the first line to the bottom of the last.
    return { top: ys[0] - fontSize * 0.9, bottom: ys[ys.length - 1] + fontSize * 0.3, lines: ys.length };
  });

const draft = (layout: PostDesignLayout): PostDesignSpec => ({
  headline: 'Quality Beats Quantity',
  subtext: 'Focus on value-packed posts twice a week for better reach. Postra helps you plan smarter.',
  cta: 'Try Postra today',
  imagePrompt: '',
  colors: { background: '#0a0e1a', accent: '#e11d48', text: '#ffffff' },
  layout,
  backgroundUrl: '',
  cacheHit: false,
  brandKit: null,
});

describe('design text layout', () => {
  const service = new DesignRenderService();
  const sizes = [
    { width: 1600, height: 900 },
    { width: 1080, height: 1350 },
    { width: 1080, height: 1080 },
    { width: 1080, height: 1920 },
  ];
  const layouts: PostDesignLayout[] = ['bottom-stack', 'centered-stack', 'top-banner', 'left-aligned'];

  for (const size of sizes) {
    for (const layout of layouts) {
      it(`${layout} at ${size.width}x${size.height}: no block runs into the next, all on the canvas`, () => {
        const [headline, subtext, cta] = blocks((service as any).buildSvg(draft(layout), size, true));
        expect(subtext.top).toBeGreaterThanOrEqual(headline.bottom);
        expect(cta.top).toBeGreaterThanOrEqual(subtext.bottom);
        expect(headline.top).toBeGreaterThanOrEqual(0);
        expect(cta.bottom).toBeLessThanOrEqual(size.height);
      });
    }
  }

  it('a one-line draft keeps the places the layout gives it', () => {
    const short = { ...draft('centered-stack'), headline: 'Plan less', subtext: 'Post more', cta: 'Try it' };
    const svg: string = (service as any).buildSvg(short, { width: 1080, height: 1350 }, true);
    const [headline] = blocks(svg);
    expect(Math.round(headline.top + 0)).toBeGreaterThanOrEqual(Math.round(1350 * 0.42) - 1);
    expect(svg).toContain('font-size="76"');
  });
});

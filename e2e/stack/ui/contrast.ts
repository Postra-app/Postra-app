import { Page } from '@playwright/test';

// Text contrast as a person sees it (WCAG 2.2, 1.4.3): 4.5:1, or 3:1 for large
// text. axe leaves most of this app undetermined, because nearly every surface
// is a translucent colour or a gradient over another one. Here every layer
// behind a piece of text is laid over the one below it, and a gradient counts
// with whichever of its colours is hardest on the text.
//
// Left out, as the guideline does: text of a disabled control, and text that
// sits over a picture or a video (no single colour behind it to measure).
// Text filled with a gradient has no colour of its own either.
export const lowContrastText = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    type Rgba = [number, number, number, number];
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const parse = (color: string): Rgba => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = '#000';
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0], d[1], d[2], d[3] / 255];
    };
    const over = (top: Rgba, below: Rgba): Rgba => [
      top[0] * top[3] + below[0] * (1 - top[3]),
      top[1] * top[3] + below[1] * (1 - top[3]),
      top[2] * top[3] + below[2] * (1 - top[3]),
      1,
    ];
    const luminance = (c: Rgba) => {
      const channel = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(c[0]) + 0.7152 * channel(c[1]) + 0.0722 * channel(c[2]);
    };
    const ratio = (a: Rgba, b: Rgba) => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    const hex = (c: Rgba) =>
      '#' + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
    const stops = (image: string) =>
      image.includes('gradient(')
        ? (image.match(/(rgba?|oklab|oklch|color)\([^()]*\)|#[0-9a-f]{3,8}\b|\btransparent\b/gi) || []).map(parse)
        : [];

    // The colours that can be behind an element: the lightest and the darkest
    // of what its ancestors paint, from the page down to the element itself.
    const backdrops = (el: Element): Rgba[] | null => {
      const chain: Element[] = [];
      for (let e: Element | null = el; e; e = e.parentElement) chain.unshift(e);
      let candidates: Rgba[] = [[255, 255, 255, 1]];
      for (const e of chain) {
        const style = getComputedStyle(e);
        if (/url\(/.test(style.backgroundImage)) return null;
        const layers: Rgba[][] = [[parse(style.backgroundColor)]];
        const gradient = stops(style.backgroundImage);
        if (gradient.length) layers.push(gradient);
        for (const layer of layers) {
          const next = candidates.flatMap((c) => layer.map((l) => over(l, c)));
          next.sort((a, b) => luminance(a) - luminance(b));
          candidates = next.length > 1 ? [next[0], next[next.length - 1]] : next;
        }
      }
      return candidates;
    };

    const found = new Map<string, number>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = (node.textContent || '').trim();
      const el = node.parentElement;
      if (text.length < 2 || !el) continue;
      if (el.closest('script, style, noscript, :disabled, [aria-disabled="true"], [aria-hidden="true"]')) continue;
      const box = el.getBoundingClientRect();
      if (box.width < 2 || box.height < 2) continue;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none') continue;
      if (style.getPropertyValue('-webkit-background-clip') === 'text' || style.backgroundClip === 'text') continue;
      let opacity = 1;
      for (let e: Element | null = el; e; e = e.parentElement) opacity *= Number(getComputedStyle(e).opacity);
      if (opacity < 0.05) continue;
      // Scrolled out of sight: there is nothing at that point to look under.
      const x = box.left + Math.min(box.width / 2, 8);
      const y = box.top + box.height / 2;
      const under = x >= 0 && y >= 0 && x < innerWidth && y < innerHeight ? document.elementsFromPoint(x, y) : [el];
      if (!under.includes(el)) continue;
      if (under.slice(under.indexOf(el) + 1).some((e) => /^(IMG|VIDEO|CANVAS|PICTURE)$/.test(e.tagName))) continue;
      const behind = backdrops(el);
      if (!behind) continue;
      const ink = parse(style.color);
      ink[3] *= opacity;
      const worst = Math.min(...behind.map((b) => ratio(over(ink, b), b)));
      const size = parseFloat(style.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      if (worst >= (large ? 3 : 4.5)) continue;
      const lightest = behind[behind.length - 1];
      const line = `${worst.toFixed(2)}:1 ${hex(over(ink, lightest))} on ${hex(lightest)}, ${size}px: "${text.slice(0, 40)}"`;
      found.set(line, (found.get(line) || 0) + 1);
    }
    return [...found.entries()].map(([line, count]) => (count > 1 ? `${count}× ${line}` : line)).sort();
  });

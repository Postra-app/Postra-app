/**
 * Shared, framework-free description of a generated post design (`PostDesignSpec`).
 *
 * This is the AI *generation* shape — a flat headline/subtext/cta over a
 * background — as opposed to `StudioSpec` (the semantic layer list used for
 * roundtrip editing). It is produced by `OpenaiService.generatePostDesign`
 * (which returns everything except the background) and finished off in
 * `MediaService.generatePostDesign` (which adds `backgroundUrl` / `brandKit`).
 *
 * The layout maths live here — with no DOM and no Fabric import — so the
 * browser renderer (`design-editor/utils/canvas-renderer.ts`) and the
 * server-side renderer (`design-render.service.ts`) compute identical
 * positions and can never drift.
 */

import { designFormatByKey } from './design-formats';

export type PostDesignLayout =
  | 'centered-stack'
  | 'left-aligned'
  | 'bottom-stack'
  | 'top-banner';

export interface PostDesignSpec {
  headline: string;
  subtext: string;
  cta: string;
  imagePrompt: string;
  colors: { background: string; accent: string; text: string };
  layout: PostDesignLayout;
  backgroundUrl: string;
  cacheHit: boolean;
  brandKit?: { logoPath: string | null } | null;
}

export const DESIGN_TEXT_FONT = 'Geist, sans-serif';

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/**
 * The model is asked for hex colours but nothing holds it to that, and the
 * renderers hand them to the canvas, which throws on anything it cannot parse
 * and leaves half a design. A colour that is not a hex one is replaced: by the
 * brand's own colour when there is one, otherwise by a readable default.
 */
export const safeDesignColors = (
  colors: Partial<PostDesignSpec['colors']> | undefined,
  brand?: { primary?: string; secondary?: string; text?: string }
): PostDesignSpec['colors'] => {
  const pick = (value: string | undefined, ...fallbacks: (string | undefined)[]) =>
    [value, ...fallbacks].find((c): c is string => !!c && HEX_COLOR.test(c.trim()))!.trim();
  return {
    background: pick(colors?.background, brand?.secondary, '#1a1a2e'),
    accent: pick(colors?.accent, brand?.primary, '#38bdf8'),
    text: pick(colors?.text, brand?.text, '#ffffff'),
  };
};

export interface DesignPositionEntry {
  left: number;
  top: number;
  textAlign: 'left' | 'center';
  originX: 'left' | 'center';
  originY: 'top';
}

export interface DesignLayoutPositions {
  headline: DesignPositionEntry;
  subtext: DesignPositionEntry;
  cta: DesignPositionEntry;
}

/**
 * Fabric v7 default originX = 'center'. We keep explicit origins so `left` is
 * interpreted as either box-left-edge (originX='left') or box-horizontal-center
 * (originX='center'). Without this the left-aligned layout cuts text off the
 * left of the canvas.
 */
export const computeLayout = (
  layout: PostDesignLayout,
  width: number,
  height: number
): DesignLayoutPositions => {
  const cx = width / 2;
  switch (layout) {
    case 'left-aligned':
      return {
        headline: { left: width * 0.08, top: height * 0.45, textAlign: 'left', originX: 'left', originY: 'top' },
        subtext: { left: width * 0.08, top: height * 0.6, textAlign: 'left', originX: 'left', originY: 'top' },
        cta: { left: width * 0.08, top: height * 0.78, textAlign: 'left', originX: 'left', originY: 'top' },
      };
    case 'bottom-stack':
      return {
        headline: { left: cx, top: height * 0.62, textAlign: 'center', originX: 'center', originY: 'top' },
        subtext: { left: cx, top: height * 0.76, textAlign: 'center', originX: 'center', originY: 'top' },
        cta: { left: cx, top: height * 0.88, textAlign: 'center', originX: 'center', originY: 'top' },
      };
    case 'top-banner':
      return {
        headline: { left: cx, top: height * 0.12, textAlign: 'center', originX: 'center', originY: 'top' },
        subtext: { left: cx, top: height * 0.26, textAlign: 'center', originX: 'center', originY: 'top' },
        cta: { left: cx, top: height * 0.4, textAlign: 'center', originX: 'center', originY: 'top' },
      };
    case 'centered-stack':
    default:
      return {
        headline: { left: cx, top: height * 0.42, textAlign: 'center', originX: 'center', originY: 'top' },
        subtext: { left: cx, top: height * 0.56, textAlign: 'center', originX: 'center', originY: 'top' },
        cta: { left: cx, top: height * 0.72, textAlign: 'center', originX: 'center', originY: 'top' },
      };
  }
};

export interface DesignFontSizes {
  headline: number;
  subtext: number;
  cta: number;
}

export const computeDesignFontSizes = (width: number): DesignFontSizes => ({
  headline: Math.round(width * 0.07),
  subtext: Math.round(width * 0.035),
  cta: Math.round(width * 0.03),
});

/** Text box widths, as a fraction of canvas width, matching the browser renderer. */
export const DESIGN_TEXTBOX_WIDTH = {
  headline: 0.84,
  subtext: 0.78,
  cta: 0.5,
} as const;

/** Line height of design text, the same as Fabric's Textbox default. */
export const DESIGN_LINE_HEIGHT = 1.16;

/** Average character width, as a share of the font size, per text block. */
export const DESIGN_CHAR_WIDTH = {
  headline: 0.56,
  subtext: 0.5,
  cta: 0.52,
} as const;

/**
 * Greedy word-wrap using an average-character-width estimate. Text in a design
 * is short (headline ≤60, subtext ≤120, cta ≤30) so an estimate wraps cleanly
 * without needing a real font metrics engine.
 */
export const wrapDesignText = (
  text: string,
  maxWidthPx: number,
  fontSize: number,
  charWidth: number
): string[] => {
  const avgChar = fontSize * charWidth;
  const maxChars = Math.max(1, Math.floor(maxWidthPx / avgChar));
  const words = (text || '').trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxChars || !current) {
      current = candidate;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
};

/**
 * Where the headline, subtext and call to action go, measured on the text
 * itself. The layout table gives each block a fixed top, which holds only
 * while every block is one line: a two-line headline ran into the subtext and
 * the button ("Quality Beats / Quantity" over "Try Postra today" on a 16:9
 * draft). Each block now starts below the one before it; a stack that would
 * run off the bottom moves up, and one that still does not fit gets smaller
 * type.
 */
export const layoutDesignText = (
  spec: Pick<PostDesignSpec, 'layout' | 'headline' | 'subtext' | 'cta'>,
  width: number,
  height: number
): { positions: DesignLayoutPositions; fonts: DesignFontSizes } => {
  const base = computeLayout(spec.layout, width, height);
  const full = computeDesignFontSizes(width);
  const gap = height * 0.025;
  const bottomLimit = height * 0.95;
  const topLimit = height * 0.04;
  const blocks = ['headline', 'subtext', 'cta'] as const;

  let fitted: { positions: DesignLayoutPositions; fonts: DesignFontSizes } | undefined;
  for (let scale = 1; scale >= 0.5 - 1e-9; scale -= 0.05) {
    const fonts: DesignFontSizes = {
      headline: Math.round(full.headline * scale),
      subtext: Math.round(full.subtext * scale),
      cta: Math.round(full.cta * scale),
    };
    const tops: Record<(typeof blocks)[number], number> = {
      headline: 0,
      subtext: 0,
      cta: 0,
    };
    let previousBottom = -Infinity;
    for (const block of blocks) {
      const lines = Math.max(
        1,
        wrapDesignText(
          spec[block],
          width * DESIGN_TEXTBOX_WIDTH[block],
          fonts[block],
          DESIGN_CHAR_WIDTH[block]
        ).length
      );
      // The button's box reaches half a padding above and below its text.
      const pad = block === 'cta' ? fonts.cta * 0.6 : 0;
      const top = Math.max(base[block].top, previousBottom + gap + pad / 2);
      tops[block] = top;
      previousBottom = top + lines * fonts[block] * DESIGN_LINE_HEIGHT + pad / 2;
    }
    const shift = Math.max(0, previousBottom - bottomLimit);
    const positions = Object.fromEntries(
      blocks.map((b) => [b, { ...base[b], top: tops[b] - shift }])
    ) as unknown as DesignLayoutPositions;
    fitted = { positions, fonts };
    if (tops.headline - shift >= topLimit) break;
  }
  return fitted!;
};

export interface DesignSize {
  width: number;
  height: number;
}

/**
 * A sensible canvas size for a generated design, keyed off the target social
 * platform. Defaults to a 4:5 portrait (1080×1350) — the strongest all-round
 * feed format and the design editor's own default.
 */
export const platformDesignSize = (platform?: string): DesignSize => {
  // A Studio format key ('x-post', 'pinterest-pin') is what the editor sends;
  // a channel name ('x', 'pinterest') is what the assistant sends.
  const format = designFormatByKey(platform);
  if (format) return { width: format.width, height: format.height };
  switch ((platform || '').toLowerCase()) {
    case 'instagram':
    case 'instagram-standalone':
    case 'facebook':
    case 'threads':
    case 'linkedin':
    case 'mastodon':
    case 'bluesky':
      return { width: 1080, height: 1350 };
    case 'instagram-story':
    case 'tiktok':
    case 'youtube-short':
      return { width: 1080, height: 1920 };
    case 'x':
    case 'twitter':
      return { width: 1600, height: 900 };
    case 'pinterest':
      return { width: 1000, height: 1500 };
    default:
      return { width: 1080, height: 1350 };
  }
};

'use client';

import { FC, useCallback, useEffect, useRef, useState } from 'react';
import { useDebouncedCallback } from 'use-debounce';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { Button } from '@gitroom/frontend/components/ui/button';
import { STUDIO_FONTS } from '../fonts';
import { quantize, pickBrandColors } from '../utils/brand-colors';

interface BrandKit {
  logoPath: string | null;
  primaryColor: string;
  secondaryColor: string;
  textColor: string;
  font: string;
  tone: string;
}

const DEFAULTS: BrandKit = {
  logoPath: null,
  primaryColor: '#38bdf8',
  secondaryColor: '#0a0e1a',
  textColor: '#ffffff',
  font: 'Geist',
  tone: 'professional',
};

const TONES = ['professional', 'friendly', 'bold', 'playful', 'minimal'];

export const BrandKitPanel: FC = () => {
  const fetch = useFetch();
  const toaster = useToaster();
  const t = useT();
  const fileRef = useRef<HTMLInputElement>(null);
  const [kit, setKit] = useState<BrandKit>(DEFAULTS);
  const [loading, setLoading] = useState(true);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [uploading, setUploading] = useState(false);
  const [pickingColors, setPickingColors] = useState(false);
  // A failed read (5xx, 429, a dropped connection) showed the defaults as if
  // they were the saved kit, and the first change wrote them over it: logo
  // gone, font and tone reset. No form until the kit is read.
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadFailed(false);
    (async () => {
      try {
        const res = await fetch('/brand-kit');
        if (!res.ok) {
          if (!cancelled) setLoadFailed(true);
          return;
        }
        const text = await res.text();
        if (!text) return;
        const data = JSON.parse(text);
        if (!cancelled && data) {
          setKit({
            logoPath: data.logoPath ?? null,
            primaryColor: data.primaryColor ?? DEFAULTS.primaryColor,
            secondaryColor: data.secondaryColor ?? DEFAULTS.secondaryColor,
            textColor: data.textColor ?? DEFAULTS.textColor,
            font: data.font ?? DEFAULTS.font,
            tone: data.tone ?? DEFAULTS.tone,
          });
        }
      } catch {
        if (!cancelled) setLoadFailed(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fetch, attempt]);

  const persist = useDebouncedCallback(
    async (next: BrandKit) => {
      try {
        const res = await fetch('/brand-kit', {
          method: 'PUT',
          body: JSON.stringify(next),
        });
        // A rejected value (a half-typed "#38bd", say) came back 400 and
        // nothing said so, while the panel kept showing the new colour as if
        // it had been saved.
        if (res.ok) setSavedAt(Date.now());
        else {
          toaster.show(
            t(
              'brand_kit_save_rejected',
              "That value wasn't saved - colours need to be a full hex code like #38bdf8."
            ),
            'warning'
          );
        }
      } catch {
        toaster.show(t('brand_kit_save_failed', 'Failed to save brand kit'), 'warning');
      }
    },
    600,
    // Closing the panel within the debounce window (switching tools is one
    // click) used to drop the pending write and lose the edit silently.
    { flushOnExit: true }
  );

  const update = useCallback(
    <K extends keyof BrandKit>(key: K, value: BrandKit[K]) => {
      setKit((prev) => {
        const next = { ...prev, [key]: value };
        persist(next);
        return next;
      });
    },
    [persist]
  );

  const uploadLogo = useCallback(
    async (file: File) => {
      setUploading(true);
      try {
        const formData = new FormData();
        formData.append('file', file);
        const res = await fetch('/media/upload-simple', {
          method: 'POST',
          body: formData,
        });
        // A refused logo (too big, library full) was silence.
        const path = res.ok ? (await res.json())?.path : undefined;
        if (!path) throw new Error(`logo upload ${res.status}`);
        update('logoPath', path);
      } catch {
        toaster.show(t('logo_upload_failed', 'Logo upload failed'), 'warning');
      } finally {
        setUploading(false);
      }
    },
    [fetch, toaster, t, update]
  );

  /** Read the brand's own colours out of the logo, so the kit is one upload
   *  instead of three colour pickers and a guess. */
  const pickColorsFromLogo = useCallback(async () => {
    if (!kit.logoPath) return;
    setPickingColors(true);
    try {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('logo load failed'));
        img.src = kit.logoPath as string;
      });
      // A small sample is enough for a palette and keeps this instant.
      const size = 64;
      const el = document.createElement('canvas');
      el.width = size;
      el.height = size;
      const ctx = el.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('no 2d context');
      ctx.drawImage(img, 0, 0, size, size);
      const palette = pickBrandColors(quantize(ctx.getImageData(0, 0, size, size).data));
      if (!palette) {
        toaster.show(
          t('brand_colors_none', 'That logo has no colour to read - pick the colours by hand.'),
          'warning'
        );
        return;
      }
      setKit((prev) => {
        const next = { ...prev, ...palette };
        persist(next);
        return next;
      });
      toaster.show(t('brand_colors_picked', 'Colours taken from your logo.'), 'success');
    } catch {
      // A cross-origin logo taints the canvas and reading it throws; so does a
      // logo that will not load at all.
      toaster.show(
        t('brand_colors_failed', 'Could not read the colours from that logo.'),
        'warning'
      );
    } finally {
      setPickingColors(false);
    }
  }, [kit.logoPath, persist, t, toaster]);

  if (loading) {
    return (
      <div className="text-[11px] text-textColor/60">
        {t('brand_kit_loading', 'Loading brand kit…')}
      </div>
    );
  }

  if (loadFailed) {
    return (
      <div role="alert" className="flex flex-col gap-2 text-[12px] text-textColor/85">
        <div>
          {t(
            'brand_kit_load_failed',
            'Could not load your brand kit. Nothing has been changed.'
          )}
        </div>
        <Button size="sm" onClick={() => setAttempt((n) => n + 1)}>
          {t('try_again', 'Try again')}
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-end">
        {savedAt && (
          <span className="text-[11px] text-textColor/65">
            {t('saved', 'Saved')}
          </span>
        )}
      </div>

      <div className="rounded-md bg-forth/10 border border-forth/30 p-2.5 text-[11px] leading-relaxed text-textColor/85">
        <div className="font-semibold mb-1">
          {t('brand_kit_intro_title', 'What does Brand Kit do?')}
        </div>
        <p>
          {t(
            'brand_kit_intro_body',
            'Set once - every AI Generate design, template and video text comes out in these colours and font. The logo goes bottom-right on AI designs; plain AI images have no logo. Tone shapes the wording AI writes.'
          )}
        </p>
      </div>

      <div className="flex flex-col gap-2">
        {kit.logoPath && (
          <button
            onClick={pickColorsFromLogo}
            disabled={pickingColors}
            className="text-xs px-3 py-2 rounded-sm bg-newColColor hover:bg-white/[0.08] text-textColor transition-colors disabled:opacity-50 disabled:cursor-wait text-left"
          >
            {pickingColors
              ? t('brand_colors_reading', 'Reading your logo…')
              : t('brand_colors_from_logo', 'Use the colours from my logo')}
          </button>
        )}
        <ColorRow
          label={t('color_primary', 'Primary')}
          hint={t('color_primary_hint', 'Accents: buttons, badges, highlights')}
          value={kit.primaryColor}
          onChange={(v) => update('primaryColor', v)}
        />
        <ColorRow
          label={t('color_secondary', 'Background')}
          hint={t('color_secondary_hint', 'The canvas behind your designs')}
          value={kit.secondaryColor}
          onChange={(v) => update('secondaryColor', v)}
        />
        <ColorRow
          label={t('color_text', 'Text')}
          hint={t('color_text_hint', 'Headlines and body copy')}
          value={kit.textColor}
          onChange={(v) => update('textColor', v)}
        />
      </div>

      <div className="flex flex-col gap-1">
        <label className="text-[11px] text-textColor/60">{t('font', 'Font')}</label>
        <select
          value={kit.font}
          onChange={(e) => update('font', e.target.value)}
          className="text-xs px-2 py-1.5 rounded-sm bg-newColColor border border-newBorder text-textColor focus:outline-hidden focus:border-forth"
        >
          {STUDIO_FONTS.map((font) => (
            <option
              key={font.key}
              value={font.label}
              style={{ fontFamily: font.family }}
            >
              {font.label}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-col gap-1">
        <label className="text-[11px] text-textColor/60">{t('tone', 'Tone')}</label>
        <select
          value={kit.tone}
          onChange={(e) => update('tone', e.target.value)}
          className="text-xs px-2 py-1 rounded-sm bg-newColColor border border-newBorder text-textColor focus:outline-hidden focus:border-forth"
        >
          {TONES.map((tone) => (
            <option key={tone} value={tone}>
              {t(`tone_${tone}`, tone)}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-col gap-1">
        <label className="text-[11px] text-textColor/60">{t('logo', 'Logo')}</label>
        {kit.logoPath ? (
          <div className="flex items-center gap-2">
            <img
              src={kit.logoPath}
              alt={t('brand_logo_alt', 'Brand logo')}
              className="w-12 h-12 object-contain rounded-sm bg-black/30 p-1"
            />
            <Button
              onClick={() => update('logoPath', null)}
              className="h-[28px]! text-[11px]!"
              secondary={true}
            >
              {t('remove', 'Remove')}
            </Button>
          </div>
        ) : (
          <>
            <Button
              loading={uploading}
              onClick={() => fileRef.current?.click()}
              className="h-[30px]! text-xs!"
              secondary={true}
            >
              {uploading
                ? t('uploading', 'Uploading…')
                : t('upload_logo', 'Upload logo')}
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) uploadLogo(file);
                e.target.value = '';
              }}
            />
          </>
        )}
      </div>

      <p className="text-[11px] text-textColor/65 leading-snug">
        {t(
          'brand_kit_hint',
          'Saved automatically. AI generates designs using these colours, font and tone.'
        )}
      </p>
    </div>
  );
};

// A whole code, as the server takes it. While typing, only six digits are
// whole: "#1f5" is valid too, but it is also the first half of "#1f5fa8".
const SIX_DIGITS = /^#[0-9a-f]{6}$/i;
const THREE_DIGITS = /^#[0-9a-f]{3}$/i;
const asHex = (raw: string) => {
  const v = raw.trim();
  return v.startsWith('#') ? v : `#${v}`;
};

const ColorRow: FC<{
  label: string;
  hint: string;
  value: string;
  onChange: (v: string) => void;
}> = ({ label, hint, value, onChange }) => {
  const t = useT();
  // What is in the field while it is being typed. Each pause longer than the
  // save delay sent the half-typed code, the server refused it and the panel
  // warned "That value wasn't saved" - three times for a paying customer
  // typing his colours on 11 Dec 2026. Now only a whole code is saved, and a
  // field left half-typed goes back to the saved colour.
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const code = asHex(draft);
  const whole = SIX_DIGITS.test(code) || THREE_DIGITS.test(code);
  return (
    <div className="flex items-center gap-2">
      <div className="relative w-9 h-9 shrink-0">
        <div
          className="absolute inset-0 rounded-md border border-newBorder shadow-inner pointer-events-none"
          style={{ backgroundColor: value }}
        />
        <input
          type="color"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
          aria-label={label}
          title={label}
        />
      </div>
      <input
        type="text"
        value={draft}
        aria-label={t('color_code_of', '{{label}} colour code', { label })}
        aria-invalid={!whole}
        spellCheck={false}
        onChange={(e) => {
          setDraft(e.target.value);
          const next = asHex(e.target.value).toLowerCase();
          if (SIX_DIGITS.test(next) && next !== value.toLowerCase()) {
            onChange(next);
          }
        }}
        onBlur={() => {
          if (THREE_DIGITS.test(code)) {
            // "#f60" is "#ff6600": saved whole, as the colour picker shows it.
            const full = `#${code
              .slice(1)
              .split('')
              .map((c) => c + c)
              .join('')}`.toLowerCase();
            setDraft(full);
            if (full !== value.toLowerCase()) onChange(full);
          } else if (!SIX_DIGITS.test(code)) {
            setDraft(value);
          }
        }}
        className={`w-20 min-w-0 text-xs px-2 py-1 rounded-sm bg-newColColor border text-textColor focus:outline-hidden font-mono ${
          whole ? 'border-newBorder focus:border-forth' : 'border-red-500'
        }`}
      />
      <div className="flex-1 min-w-0 flex flex-col text-right">
        <span className="text-[11px] text-textColor/80">{label}</span>
        <span className="text-[11px] text-textColor/65 leading-tight">{hint}</span>
      </div>
    </div>
  );
};

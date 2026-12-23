'use client';

import { FC, useCallback, useEffect, useState } from 'react';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import {
  BrandPalette,
  hasStartingColors,
  readImageColors,
  saturationOf,
} from '@gitroom/frontend/components/design-editor/utils/brand-colors';

const ROWS: Array<{ key: keyof BrandPalette; label: [string, string] }> = [
  { key: 'primaryColor', label: ['color_primary', 'Primary'] },
  { key: 'secondaryColor', label: ['color_secondary', 'Background'] },
  { key: 'textColor', label: ['color_text', 'Text'] },
];

/**
 * Brand colours without the manual work: the profile picture of a channel
 * is, for a business, its logo, so its colours are offered as the brand's.
 *
 * An offer, never a silent change: a creator's picture is a face, and a
 * palette of skin tones is not a brand. Nothing is shown when the workspace
 * already chose its colours, when the picture has no real colour in it, or
 * when it cannot be read.
 */
export const BrandColoursSuggestion: FC<{ picture?: string | null }> = ({
  picture,
}) => {
  const fetch = useFetch();
  const t = useT();
  const [palette, setPalette] = useState<BrandPalette | null>(null);
  const [state, setState] = useState<'offer' | 'saving' | 'saved' | 'failed'>(
    'offer'
  );

  useEffect(() => {
    if (!picture) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/brand-kit');
        if (!res.ok) return;
        const text = await res.text();
        if (!hasStartingColors(text ? JSON.parse(text) : null)) return;
        const found = await readImageColors(picture);
        // A grey or black-and-white picture gives no colour worth offering.
        if (!found || saturationOf(found.primaryColor) <= 0.25) return;
        if (!cancelled) setPalette(found);
      } catch {
        // A picture that will not load or may not be read: no offer.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [picture, fetch]);

  const save = useCallback(async () => {
    if (!palette) return;
    setState('saving');
    try {
      const res = await fetch('/brand-kit', {
        method: 'PUT',
        body: JSON.stringify(palette),
      });
      setState(res.ok ? 'saved' : 'failed');
    } catch {
      setState('failed');
    }
  }, [palette, fetch]);

  if (!palette) return null;

  return (
    <div className="bg-newTableHeader rounded-[8px] p-[16px] flex flex-wrap items-center gap-[16px]">
      <div className="flex gap-[8px]">
        {ROWS.map(({ key, label }) => (
          <div key={key} className="flex flex-col items-center gap-[4px]">
            <div
              data-testid={`brand-colour-${key}`}
              title={palette[key]}
              className="w-[36px] h-[36px] rounded-[8px] border border-newTextColor/25"
              style={{ backgroundColor: palette[key] }}
            />
            <span className="text-[11px] text-newTextColor/70">
              {t(label[0], label[1])}
            </span>
          </div>
        ))}
      </div>
      <div className="flex-1 min-w-[220px] flex flex-col gap-[4px]">
        <div className="text-[14px] font-medium">
          {t('onboarding_brand_colors_title', 'Your brand colours')}
        </div>
        {state === 'saved' ? (
          <div role="status" className="text-[13px] text-newTextColor/80">
            {t(
              'onboarding_brand_colors_saved',
              'Saved. You can change them any time in Studio, under Brand Kit.'
            )}
          </div>
        ) : (
          <div className="text-[13px] text-newTextColor/80">
            {t(
              'onboarding_brand_colors_body',
              'We read these from your profile picture. Use them and the designs Postra makes for you come out in your colours.'
            )}
          </div>
        )}
        {state === 'failed' && (
          <div role="alert" className="text-[13px] text-red-400">
            {t(
              'onboarding_brand_colors_failed',
              'The colours were not saved. Try again.'
            )}
          </div>
        )}
      </div>
      {state !== 'saved' && (
        <button
          type="button"
          onClick={save}
          disabled={state === 'saving'}
          className="rounded-[8px] px-[16px] py-[10px] text-[14px] font-semibold bg-btnPrimary text-[#0b1220] hover:opacity-90 disabled:opacity-60 cursor-pointer"
        >
          {t('onboarding_brand_colors_use', 'Use these colours')}
        </button>
      )}
    </div>
  );
};

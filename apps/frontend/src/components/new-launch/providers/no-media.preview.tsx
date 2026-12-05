'use client';

import { FC } from 'react';
import clsx from 'clsx';
import { useT } from '@gitroom/react/translation/get.transation.service.client';

// A preview without media showed a stock photo of pink balloons (the
// upstream placeholder), which looked like the picture that would be posted.
// An empty frame says what the post still needs instead.
export const NoMediaPreview: FC<{ video?: boolean; className?: string }> = ({
  video,
  className,
}) => {
  const t = useT();
  const text = video
    ? t('preview_add_a_video', 'Add a video')
    : t('preview_add_a_photo_or_video', 'Add a photo or video');
  return (
    <div
      data-preview="no-media"
      className={clsx(
        'w-full aspect-[calc(16/9)] flex flex-col items-center justify-center gap-[8px] text-[14px] font-medium',
        className
      )}
      style={{
        border: '1px dashed currentColor',
        background: 'rgba(127, 127, 127, 0.12)',
        opacity: 0.75,
      }}
    >
      <svg
        aria-hidden="true"
        width="28"
        height="28"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {video ? (
          <>
            <rect x="3" y="5" width="13" height="14" rx="2" />
            <path d="M16 10l5-3v10l-5-3z" />
          </>
        ) : (
          <>
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <circle cx="9" cy="10" r="2" />
            <path d="M21 16l-5-5-9 9" />
          </>
        )}
      </svg>
      <span>{text}</span>
    </div>
  );
};

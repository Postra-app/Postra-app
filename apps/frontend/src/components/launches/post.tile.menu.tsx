'use client';

import React, { FC, ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '@gitroom/react/translation/get.transation.service.client';

export interface PostTileAction {
  label: string;
  icon: ReactNode;
  run: () => void;
}

/**
 * The tile's actions on a touch screen wider than a phone. There is no hover
 * to open the bar with, and a day's column in the week view is about 60 px
 * wide, so four icons do not fit either: one button opens them as a list.
 * `touch:` in global.css decides when it shows; with a mouse the icons stay.
 */
export const PostTileMenu: FC<{ actions: PostTileAction[] }> = ({ actions }) => {
  const t = useT();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);

  const close = useCallback(() => {
    setOpen(false);
    setAt(null);
  }, []);

  // Under the button, moved so that all of it is on the screen.
  useLayoutEffect(() => {
    if (!open || !button.current || !menu.current) return;
    const from = button.current.getBoundingClientRect();
    const size = menu.current.getBoundingClientRect();
    const edge = 8;
    const below = from.bottom + 4;
    setAt({
      top: below + size.height + edge > window.innerHeight ? Math.max(edge, from.top - size.height - 4) : below,
      left: Math.max(edge, Math.min(from.right - size.width, window.innerWidth - size.width - edge)),
    });
    menu.current.querySelector('button')?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !button.current?.contains(target)) close();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      close();
      button.current?.focus();
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('scroll', outside, true);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('scroll', outside, true);
      document.removeEventListener('keydown', key);
    };
  }, [open, close]);

  return (
    <>
      <button
        ref={button}
        type="button"
        className="hidden touch:flex absolute top-0 inset-e-0 z-10 w-[32px] h-[24px] items-center justify-center rounded-tr-[10px] text-[16px] leading-none font-bold text-white text-shadow-tags cursor-pointer"
        aria-label={t('post_actions', 'Post actions')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(event) => {
          event.stopPropagation();
          if (open) close();
          else setOpen(true);
        }}
      >
        ⋯
      </button>
      {open &&
        createPortal(
          <div
            ref={menu}
            role="menu"
            aria-label={t('post_actions', 'Post actions')}
            className="fixed z-[500] min-w-[200px] rounded-[10px] border border-newTableBorder bg-newBgColorInner p-[6px] text-newTextColor shadow-menu"
            style={at ? at : { top: 0, left: 0, visibility: 'hidden' }}
            // React passes events of a portal on to the calendar cell it was
            // opened from, where a click starts a new post.
            onClick={(event) => event.stopPropagation()}
          >
            {actions.map((action) => (
              <button
                key={action.label}
                type="button"
                role="menuitem"
                className="flex w-full min-h-[44px] items-center gap-[12px] rounded-[8px] px-[12px] text-start text-[14px] hover:bg-boxHover cursor-pointer"
                onClick={() => {
                  close();
                  action.run();
                }}
              >
                <span aria-hidden="true">{action.icon}</span>
                {action.label}
              </button>
            ))}
          </div>,
          document.body
        )}
    </>
  );
};

'use client';

import { FC, useCallback } from 'react';
import useSWR from 'swr';
import clsx from 'clsx';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useT } from '@gitroom/react/translation/get.transation.service.client';

export const REVIEWS_KEY = '/posts/reviews';

export type PostReviewSign = {
  postId: string;
  status: 'PENDING' | 'APPROVED' | 'CHANGES_REQUESTED';
  reviewerName: string | null;
  note: string | null;
};

// Every post that is out with a client, in one request shared by all tiles.
export const usePostReviews = () => {
  const fetch = useFetch();
  const load = useCallback(async (): Promise<PostReviewSign[]> => {
    const res = await fetch(REVIEWS_KEY);
    return res.ok ? res.json() : [];
  }, []);
  return useSWR(REVIEWS_KEY, load, {
    refreshInterval: 300000,
    refreshWhenHidden: false,
    revalidateOnFocus: true,
    focusThrottleInterval: 60000,
    dedupingInterval: 10000,
  });
};

// What the client said about the post, or that the answer is still to come.
// `note` writes the client's words out (the editor); a tile keeps them in the
// tooltip, there is room for one line.
export const ReviewSign: FC<{
  postId?: string;
  note?: boolean;
  className?: string;
}> = ({ postId, note, className }) => {
  const t = useT();
  const { data } = usePostReviews();
  const review = postId ? data?.find((r) => r.postId === postId) : undefined;
  if (!review) {
    return null;
  }
  const name =
    review.reviewerName || t('review_status_your_client', 'your client');
  const text =
    review.status === 'PENDING'
      ? t('review_status_waiting', 'Waiting for approval')
      : review.status === 'APPROVED'
      ? t('review_status_approved', 'Approved by {{name}}', { name })
      : t('review_status_changes', 'Changes asked by {{name}}', { name });
  return (
    <div
      data-testid="review-sign"
      className={clsx('flex flex-col gap-[2px] min-w-0 text-start', className)}
      data-tooltip-id="tooltip"
      data-tooltip-class-name="max-w-[400px]! wrap-break-word"
      data-tooltip-content={
        note || !review.note ? text : `${text}: “${review.note}”`
      }
    >
      <span className="flex items-center gap-[5px] min-w-0">
        <span
          aria-hidden="true"
          className={clsx(
            'w-[7px] h-[7px] rounded-full shrink-0',
            review.status === 'PENDING' && 'bg-amber-400',
            review.status === 'APPROVED' && 'bg-green-500',
            review.status === 'CHANGES_REQUESTED' && 'bg-orange-500'
          )}
        />
        <span className="truncate">{text}</span>
      </span>
      {note && !!review.note && (
        <span className="whitespace-pre-wrap wrap-break-word text-textColor/70">
          “{review.note}”
        </span>
      )}
    </div>
  );
};

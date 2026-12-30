'use client';

import { FC, useCallback, useEffect, useRef, useState } from 'react';
import copy from 'copy-to-clipboard';
import { Button } from '@gitroom/frontend/components/ui/button';
import { useModals } from '@gitroom/frontend/components/layout/new-modal';
import { Slider } from '@gitroom/react/form/slider';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { deleteDialog } from '@gitroom/react/helpers/delete.dialog';
import { useUser } from '@gitroom/frontend/components/layout/user.context';

// The key goes after "#": the browser never sends that part, so it stays out
// of every server's logs and of the address other sites see.
export const reviewLink = (origin: string, token: string) =>
  `${origin}/review#${token}`;

type Review = { id: string; token: string; scheduleOnApproval: boolean };

const ApprovalLink: FC<{ postId: string; close: () => void }> = ({
  postId,
  close,
}) => {
  const t = useT();
  const fetch = useFetch();
  const toast = useToaster();
  const [review, setReview] = useState<Review | null>(null);
  const [failed, setFailed] = useState(false);
  // Slider keeps the first onChange it gets until its value changes, so the
  // handler reads the link from here, not from the render it was made in.
  const current = useRef<Review | null>(null);
  current.current = review;

  // Opening the window makes the link; a new link turns the earlier ones off.
  useEffect(() => {
    (async () => {
      const res = await fetch(`/posts/${postId}/reviews`, {
        method: 'POST',
        body: JSON.stringify({ scheduleOnApproval: false }),
      });
      if (!res.ok) {
        setFailed(true);
        return;
      }
      setReview(await res.json());
    })();
  }, [postId]);

  const toggle = useCallback(
    async (value: 'on' | 'off') => {
      const review = current.current;
      if (!review) return;
      const scheduleOnApproval = value === 'on';
      const res = await fetch(`/posts/${postId}/reviews/${review.id}`, {
        method: 'PUT',
        body: JSON.stringify({ scheduleOnApproval }),
      });
      if (res.ok) {
        setReview({ ...review, scheduleOnApproval });
      } else {
        toast.show(t('billing_action_failed', 'Something went wrong, please try again.'), 'warning');
      }
    },
    [postId]
  );

  const turnOff = useCallback(async () => {
    if (!review) return;
    if (
      !(await deleteDialog(
        t(
          'review_turn_off_confirm',
          "Turn off this link? Your client won't be able to open it any more."
        ),
        t('review_turn_off_link', 'Turn off link')
      ))
    ) {
      return;
    }
    const res = await fetch(`/posts/${postId}/reviews/${review.id}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      close();
    } else {
      toast.show(t('billing_action_failed', 'Something went wrong, please try again.'), 'warning');
    }
  }, [review, postId]);

  const link = review ? reviewLink(window.location.origin, review.token) : '';

  return (
    <div className="flex flex-col gap-[16px] text-textColor max-w-[520px]">
      <p className="text-[14px]">
        {t(
          'review_dialog_description',
          "Send this link to your client. They can read the post on their phone and click Approve or Ask for changes. They don't need a Postra account."
        )}
      </p>
      {failed ? (
        <p role="alert" className="text-[14px] text-red-400">
          {t('billing_action_failed', 'Something went wrong, please try again.')}
        </p>
      ) : (
        <>
          <div className="flex items-center gap-[12px]">
            <Slider
              value={review?.scheduleOnApproval ? 'on' : 'off'}
              label={t('review_schedule_when_approved', 'Schedule it when approved')}
              onChange={toggle}
            />
            <div className="flex flex-col">
              <span className="text-[14px] font-semibold">
                {t('review_schedule_when_approved', 'Schedule it when approved')}
              </span>
              <span className="text-[12px] text-textColor/70">
                {t(
                  'review_schedule_when_approved_hint',
                  'On: when your client approves, the post goes out at the time you set. Off: the post waits for you to schedule it.'
                )}
              </span>
            </div>
          </div>
          <div className="flex gap-[8px] items-center">
            <input
              readOnly
              value={link}
              aria-label={t('ask_for_approval', 'Ask for approval')}
              className="flex-1 min-w-0 h-[40px] px-[12px] rounded-[8px] bg-input border border-fifth text-[14px]"
              onFocus={(e) => e.currentTarget.select()}
            />
            <Button
              disabled={!review}
              onClick={() => {
                copy(link);
                toast.show(
                  t('link_copied_to_clipboard', 'Link copied to clipboard'),
                  'success'
                );
              }}
            >
              {t('copy_link', 'Copy Link')}
            </Button>
          </div>
          <p className="text-[12px] text-textColor/70">
            {t(
              'review_link_note',
              'The link works for 30 days. If you change the text, the pictures or where it goes, your client will need to approve the post again.'
            )}
          </p>
          <div>
            <Button variant="ghost" disabled={!review} onClick={turnOff}>
              {t('review_turn_off_link', 'Turn off link')}
            </Button>
          </div>
        </>
      )}
    </div>
  );
};

type Latest = {
  status: 'PENDING' | 'APPROVED' | 'CHANGES_REQUESTED';
  reviewerName: string | null;
  note: string | null;
  changed: boolean;
  revokedAt: string | null;
  expiresAt: string;
} | null;

// What the client answered, for the author, next to the button.
const ReviewStatus: FC<{ review: Latest }> = ({ review }) => {
  const t = useT();
  if (!review) return null;
  const name = review.reviewerName || t('review_status_your_client', 'your client');
  const open = !review.revokedAt && new Date(review.expiresAt).getTime() > Date.now();
  const waiting = review.status === 'PENDING' || review.changed;
  if (waiting && !open) return null;
  return (
    <div className="flex flex-col gap-[2px] text-[13px] max-w-[360px]" data-testid="review-status">
      <span className="font-semibold text-white">
        {waiting
          ? t('review_status_waiting', 'Waiting for approval')
          : review.status === 'APPROVED'
          ? t('review_status_approved', 'Approved by {{name}}', { name })
          : t('review_status_changes', 'Changes asked by {{name}}', { name })}
      </span>
      {!waiting && review.status === 'CHANGES_REQUESTED' && !!review.note && (
        <span className="text-gray-300 whitespace-pre-wrap break-words">“{review.note}”</span>
      )}
    </div>
  );
};

export const AskForApproval: FC<{ postId: string }> = ({ postId }) => {
  const t = useT();
  const modals = useModals();
  const fetch = useFetch();
  // Signed out, the context holds an empty object, not undefined.
  const user = useUser();
  const signedIn = !!user?.orgId;
  const [latest, setLatest] = useState<Latest>(null);
  const load = useCallback(async () => {
    const res = await fetch(`/posts/${postId}/reviews`);
    if (res.ok) setLatest((await res.json()).review);
  }, [postId]);
  useEffect(() => {
    if (signedIn) load();
  }, [signedIn, load]);

  // Only the team signed in to the workspace can make a link; the client
  // opening the shared preview cannot.
  if (!signedIn) {
    return null;
  }
  return (
    <div className="flex items-center gap-[12px] flex-wrap">
      <Button
        secondary
        onClick={() =>
          modals.openModal({
            title: t(
              'review_dialog_title',
              'Ask your client to approve this post'
            ),
            closeOnClickOutside: true,
            onClose: load,
            children: (close) => <ApprovalLink postId={postId} close={close} />,
          })
        }
      >
        {t('ask_for_approval', 'Ask for approval')}
      </Button>
      <ReviewStatus review={latest} />
    </div>
  );
};

'use client';

import { FC, useCallback, useContext, useEffect, useState } from 'react';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { sanitizePostContent } from '@gitroom/helpers/utils/sanitize.post.content';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { LanguageContext } from '@gitroom/react/translation/language.context';
import i18next from '@gitroom/react/translation/i18next';
import { VideoOrImage } from '@gitroom/react/helpers/video.or.image';
import SafeImage from '@gitroom/react/helpers/safe.image';
import { Button } from '@gitroom/frontend/components/ui/button';

type View = {
  workspace: string;
  platform: string;
  providerIdentifier: string;
  channel: { name: string; picture: string | null };
  publishDate: string;
  posts: { content: string; media: { path: string; alt: string }[] }[];
  status: 'PENDING' | 'APPROVED' | 'CHANGES_REQUESTED';
  reviewerName: string | null;
  note: string | null;
  scheduleOnApproval: boolean;
  published: boolean;
  queued: boolean;
  changed: boolean;
  version: string;
};

const NOTE_MAX = 1000;
const NAME_MAX = 100;

// The key is after "#" (reviewLink): the browser keeps it to itself, and it
// travels to the API in the body only.
const keyFromAddress = () =>
  typeof window === 'undefined'
    ? ''
    : decodeURIComponent(window.location.hash.replace(/^#/, ''));

export const ReviewClient: FC = () => {
  const t = useT();
  const fetch = useFetch();
  const resolved = useContext(LanguageContext);
  const language = resolved || i18next.language || 'en';
  // Dates as the client's own browser writes them (en-GB: "Friday 25
  // December, 09:00"), when it speaks the page's language.
  const locale =
    typeof navigator !== 'undefined' &&
    navigator.language?.toLowerCase().startsWith(language.toLowerCase())
      ? navigator.language
      : language;
  const [token, setToken] = useState('');
  const [view, setView] = useState<View | null>(null);
  const [gone, setGone] = useState(false);
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [asking, setAsking] = useState(false);
  const [sending, setSending] = useState(false);
  // An answer given in this visit; until then, the page asks for one.
  const [answered, setAnswered] = useState(false);

  useEffect(() => {
    const key = keyFromAddress();
    setToken(key);
    if (!key) {
      setGone(true);
      return;
    }
    (async () => {
      const res = await fetch('/public/reviews/open', {
        method: 'POST',
        body: JSON.stringify({ token: key }),
      });
      if (!res.ok) {
        setGone(true);
        return;
      }
      const body: View = await res.json();
      setView(body);
      setName(body.reviewerName || '');
    })();
  }, []);

  const send = useCallback(
    async (decision: 'approve' | 'changes') => {
      if (!view) return;
      setSending(true);
      try {
        const res = await fetch('/public/reviews/answer', {
          method: 'POST',
          body: JSON.stringify({
            token,
            version: view.version,
            decision,
            name: name.trim() || undefined,
            note: decision === 'changes' ? note.trim() || undefined : undefined,
          }),
        });
        if (res.status === 404) {
          setGone(true);
          return;
        }
        const body = await res.json();
        if (res.status === 409) {
          // The post changed or went out meanwhile: show it as it is now.
          setView(body.review);
          setAnswered(false);
          return;
        }
        if (res.ok) {
          setView(body);
          setAnswered(true);
          setAsking(false);
        }
      } finally {
        setSending(false);
      }
    },
    [view, token, name, note]
  );

  const when = view
    ? new Date(view.publishDate).toLocaleString(locale, {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '';

  const header = (
    <div className="mx-auto w-full max-w-[720px] py-3 px-[16px] text-white flex items-center gap-[10px]">
      <div className="max-w-[40px]">
        <SafeImage
          src="/postra-icon.webp"
          width={40}
          height={40}
          alt=""
          className="rounded-[10px]"
        />
      </div>
      <span className="text-[22px] font-semibold leading-none">Postra</span>
    </div>
  );

  if (gone) {
    return (
      <div>
        {header}
        <div className="mx-auto w-full max-w-[720px] px-[16px] py-[40px] text-white text-[16px]">
          {t(
            'review_link_gone',
            "This link doesn't work any more. Please ask the person who sent it for a new one."
          )}
        </div>
      </div>
    );
  }

  if (!view) {
    return <div>{header}</div>;
  }

  const thanks = !answered
    ? ''
    : view.status === 'APPROVED'
    ? view.queued
      ? t(
          'review_thanks_scheduled',
          'Thank you. You approved this post. It will go out on {{date}}.',
          { date: when }
        )
      : t(
          'review_thanks_approved',
          'Thank you. You approved this post. {{sender}} will choose when it goes out.',
          { sender: view.workspace }
        )
    : t(
        'review_thanks_changes',
        'Thank you. Your notes have been sent to {{sender}}.',
        { sender: view.workspace }
      );

  return (
    <div className="text-white">
      {header}
      <div className="mx-auto w-full max-w-[720px] px-[16px] pb-[40px] flex flex-col gap-[16px]">
        <h1 className="text-[22px] font-semibold">
          {t('review_title', 'Please check this post before it goes out')}
        </h1>
        <p className="text-[14px] text-gray-300">
          {t(
            'review_subtitle',
            'From {{sender}} · Where: {{platform}} · When: {{date}}',
            { sender: view.workspace, platform: view.platform, date: when }
          )}
        </p>

        {view.changed && !view.published && (
          <p className="text-[14px] bg-third border border-tableBorder rounded-[8px] p-[12px]">
            {t(
              'review_changed',
              'This post has changed since the link was sent. Please look at it again.'
            )}
          </p>
        )}

        <div className="flex flex-col gap-[12px]">
          {view.posts.map((p, index) => (
            <div
              key={index}
              className="px-4 py-4 bg-third border border-tableBorder rounded-[8px] flex gap-[12px]"
            >
              <div className="relative shrink-0 w-[44px] h-[44px]">
                {view.channel.picture ? (
                  <img
                    className="w-full h-full bg-black rounded-full"
                    alt=""
                    src={view.channel.picture}
                  />
                ) : (
                  <div className="w-full h-full bg-black rounded-full" />
                )}
                <img
                  className="absolute -end-[4px] -bottom-[4px] w-[22px] h-[22px] rounded-full bg-black"
                  alt=""
                  src={`/icons/platforms/${view.providerIdentifier}.png`}
                />
              </div>
              <div className="flex-1 min-w-0 flex flex-col gap-[12px]">
                <h2 className="text-sm font-semibold">{view.channel.name}</h2>
                <div
                  className="preview text-sm whitespace-pre-wrap break-words"
                  dangerouslySetInnerHTML={{
                    __html: sanitizePostContent(p.content),
                  }}
                />
                {!!p.media.length && (
                  <div className="flex w-full gap-[10px]">
                    {p.media.map((m) => (
                      <div
                        key={m.path}
                        className="flex-1 rounded-[10px] max-h-[400px] overflow-hidden"
                      >
                        <VideoOrImage isContain={true} src={m.path} autoplay={false} controls />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>

        {view.published ? (
          <p className="text-[14px]">
            {t(
              'review_published',
              "This post is already out, so the answer can't be changed now."
            )}
          </p>
        ) : (
          <div className="flex flex-col gap-[12px]">
            {!!thanks && <p className="text-[16px] font-semibold">{thanks}</p>}
            {(answered || (view.status !== 'PENDING' && !view.changed)) && (
              <p className="text-[14px] text-gray-300">
                {t(
                  'review_change_mind',
                  'Changed your mind? You can change your answer until the post goes out.'
                )}
              </p>
            )}
            <label className="flex flex-col gap-[6px] text-[14px]">
              {t('review_your_name', 'Your name')}
              <input
                value={name}
                maxLength={NAME_MAX}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('review_your_name_hint', 'So they know who answered')}
                className="h-[44px] px-[12px] rounded-[8px] bg-input border border-fifth text-textColor"
              />
            </label>
            {asking ? (
              <div className="flex flex-col gap-[8px]">
                <label className="flex flex-col gap-[6px] text-[14px]">
                  {t('review_what_should_change', 'What should change?')}
                  <textarea
                    value={note}
                    maxLength={NOTE_MAX}
                    rows={4}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder={t(
                      'review_what_should_change_hint',
                      'For example: please use the other photo'
                    )}
                    className="px-[12px] py-[10px] rounded-[8px] bg-input border border-fifth text-textColor"
                  />
                </label>
                <div>
                  <Button
                    loading={sending}
                    disabled={!note.trim()}
                    onClick={() => send('changes')}
                  >
                    {t('review_send', 'Send')}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-[12px]">
                {/* Approved already: what is left is to change the answer. */}
                {!(view.status === 'APPROVED' && !view.changed) && (
                  <Button loading={sending} onClick={() => send('approve')}>
                    {t('review_approve', 'Approve')}
                  </Button>
                )}
                <Button secondary onClick={() => setAsking(true)}>
                  {t('review_ask_for_changes', 'Ask for changes')}
                </Button>
              </div>
            )}
          </div>
        )}

        <p className="text-[12px] text-gray-400 pt-[24px]">
          {t('review_sent_with_postra', 'Sent with Postra')}
        </p>
      </div>
    </div>
  );
};

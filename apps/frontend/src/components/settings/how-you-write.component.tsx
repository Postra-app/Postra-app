'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { readResponseError } from '@gitroom/helpers/utils/response.error';
import { Card } from '@gitroom/frontend/components/ui/card';
import { Button } from '@gitroom/frontend/components/ui/button';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { useT } from '@gitroom/react/translation/get.transation.service.client';

/**
 * Settings → "How you write": one style per workspace, which every AI that
 * writes copy follows (writing-rules.ts writingStyleBlock). The customer
 * gives their own words, up to five texts or a file; Postra makes a short
 * style from them that they read, correct or delete.
 */
export interface WritingStyle {
  notes: string;
  samples: string[];
  fileName: string | null;
  fileChars: number;
  style: string;
  updatedAt: string | null;
}

export const MAX_SAMPLES = 5;
const NOTES_MAX = 2000;
const SAMPLE_MAX = 3000;
const STYLE_MAX = 1200;
const FILE_MAX_BYTES = 2 * 1024 * 1024;

export const useWritingStyle = () => {
  const fetch = useFetch();
  const load = useCallback(async () => {
    const response = await fetch('/brand-kit/style');
    if (!response.ok) throw new Error(`writing style ${response.status}`);
    return (await response.json()) as WritingStyle;
  }, [fetch]);
  return useSWR<WritingStyle>('writing-style', load, {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
  });
};

const textareaClass =
  'w-full rounded-[10px] bg-white/[0.04] border border-white/[0.12] px-[14px] py-[12px] text-[14px] text-newTextColor placeholder:text-newTextColor/40 outline-none focus:border-[rgba(56,189,248,0.6)] resize-y';

export const HowYouWriteComponent = () => {
  const t = useT();
  const fetch = useFetch();
  const toaster = useToaster();
  const { data, isLoading, mutate } = useWritingStyle();

  const [notes, setNotes] = useState('');
  const [samples, setSamples] = useState<string[]>(['']);
  const [style, setStyle] = useState('');
  const [making, setMaking] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [saved, setSaved] = useState(false);
  const [addMore, setAddMore] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [topic, setTopic] = useState('');
  const [trying, setTrying] = useState(false);
  const [tried, setTried] = useState<{ without: string; with: string } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const styleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const inFlight = useRef<Promise<unknown> | undefined>(undefined);
  // What this page last sent for each field. A save answers with the whole
  // style, and by then the person may have typed on in that field or in
  // another one: the answer must not put the older text back.
  const [sent, setSent] = useState<Partial<Record<'notes' | 'samples' | 'style', string>>>({});

  // A field follows the server when the server changed it (a load, a new
  // style, a deleted style), not when it only echoes what this page sent.
  // Adjusted while rendering rather than in an effect.
  const [shown, setShown] = useState<WritingStyle | undefined>(undefined);
  if (data && data !== shown) {
    const changed = (field: 'notes' | 'samples' | 'style', value: string, before?: string) =>
      (before === undefined || value !== before) && sent[field] !== value;
    setShown(data);
    if (changed('notes', data.notes, shown?.notes)) setNotes(data.notes);
    if (changed('samples', JSON.stringify(data.samples), shown && JSON.stringify(shown.samples)))
      setSamples(data.samples.length ? data.samples : ['']);
    if (changed('style', data.style, shown?.style)) setStyle(data.style);
  }

  const fail = useCallback(
    async (response: Response) => {
      toaster.show(
        (await readResponseError(response)) ||
          t('hyw_failed', 'That did not work. Please try again.'),
        'warning'
      );
    },
    [toaster, t]
  );

  const save = useCallback(
    async (body: Partial<{ notes: string; samples: string[]; style: string }>) => {
      setSent((before) => ({
        ...before,
        ...(body.notes !== undefined ? { notes: body.notes } : {}),
        ...(body.samples !== undefined ? { samples: JSON.stringify(body.samples) } : {}),
        ...(body.style !== undefined ? { style: body.style } : {}),
      }));
      const request = fetch('/brand-kit/style', {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      inFlight.current = request;
      const response = await request;
      if (!response.ok) {
        await fail(response);
        return null;
      }
      const next = (await response.json()) as WritingStyle;
      mutate(next, { revalidate: false });
      return next;
    },
    [fetch, fail, mutate]
  );

  const saveMaterial = useCallback(
    () => save({ notes, samples: samples.map((s) => s.trim()).filter(Boolean) }),
    [save, notes, samples]
  );

  const make = useCallback(async () => {
    setMaking(true);
    try {
      if (!(await saveMaterial())) return;
      const response = await fetch('/brand-kit/style/make', { method: 'POST' });
      if (!response.ok) {
        await fail(response);
        return;
      }
      mutate((await response.json()) as WritingStyle, { revalidate: false });
      setAddMore(false);
      setTried(null);
    } finally {
      setMaking(false);
    }
  }, [saveMaterial, fetch, fail, mutate]);

  const changeStyle = useCallback(
    (value: string) => {
      setStyle(value);
      setSaved(false);
      clearTimeout(styleTimer.current);
      styleTimer.current = setTimeout(async () => {
        if (await save({ style: value })) setSaved(true);
      }, 800);
    },
    [save]
  );
  useEffect(() => () => clearTimeout(styleTimer.current), []);

  const upload = useCallback(
    async (file: File) => {
      if (file.size > FILE_MAX_BYTES) {
        toaster.show(t('hyw_file_too_big', 'The file is larger than 2 MB.'), 'warning');
        return;
      }
      setUploading(true);
      try {
        const formData = new FormData();
        formData.append('file', file);
        const response = await fetch('/brand-kit/style/file', {
          method: 'POST',
          body: formData,
        });
        if (!response.ok) {
          await fail(response);
          return;
        }
        mutate((await response.json()) as WritingStyle, { revalidate: false });
      } finally {
        setUploading(false);
        if (fileInput.current) fileInput.current.value = '';
      }
    },
    [fetch, fail, mutate, toaster, t]
  );

  const removeFile = useCallback(async () => {
    const response = await fetch('/brand-kit/style/file', { method: 'DELETE' });
    if (!response.ok) return fail(response);
    mutate((await response.json()) as WritingStyle, { revalidate: false });
  }, [fetch, fail, mutate]);

  const removeSamples = useCallback(async () => {
    if (await save({ samples: [] })) setSamples(['']);
  }, [save]);

  const deleteStyle = useCallback(async () => {
    // A change still waiting to be saved, or on its way, must not land after
    // the delete and bring the style back.
    clearTimeout(styleTimer.current);
    await inFlight.current?.catch((): undefined => undefined);
    const response = await fetch('/brand-kit/style', { method: 'DELETE' });
    if (!response.ok) return fail(response);
    setSent({});
    mutate((await response.json()) as WritingStyle, { revalidate: false });
    setConfirmDelete(false);
    setTried(null);
    setAddMore(false);
  }, [fetch, fail, mutate]);

  const tryIt = useCallback(async () => {
    setTrying(true);
    try {
      const response = await fetch('/brand-kit/style/try', {
        method: 'POST',
        body: JSON.stringify({ topic: topic.trim() }),
      });
      if (!response.ok) {
        await fail(response);
        return;
      }
      setTried(await response.json());
    } finally {
      setTrying(false);
    }
  }, [fetch, fail, topic]);

  if (isLoading || !data) {
    return (
      <Card className="p-[24px]">
        <div className="animate-pulse">{t('loading', 'Loading')}</div>
      </Card>
    );
  }

  const hasStyle = !!data.style;
  const pasted = data.samples.length;
  const hasMaterial =
    !!notes.trim() || samples.some((s) => s.trim()) || !!data.fileName;

  const inputs = (
    <>
      <Card className="p-[24px] flex flex-col gap-[12px]">
        <label htmlFor="hyw-notes" className="text-[15px] font-semibold">
          {t('hyw_own_words', 'Describe it in your own words')}
        </label>
        <textarea
          id="hyw-notes"
          className={textareaClass}
          rows={3}
          maxLength={NOTES_MAX}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          onBlur={saveMaterial}
          placeholder={t(
            'hyw_own_words_placeholder',
            'For example: short sentences, a bit of humour, I talk to people like friends. No emoji.'
          )}
        />
      </Card>

      <Card className="p-[24px] flex flex-col gap-[12px]">
        <div className="text-[15px] font-semibold">
          {t('hyw_paste', 'Paste something you wrote')}
        </div>
        <div className="text-[13px] text-newTextColor/70">
          {t(
            'hyw_paste_hint',
            'A post, a message, an email. Up to 5 texts. Postra copies how you write, not what you write about.'
          )}
        </div>
        {samples.map((sample, index) => (
          <textarea
            key={index}
            aria-label={`${t('hyw_paste', 'Paste something you wrote')} ${index + 1}`}
            className={textareaClass}
            rows={3}
            maxLength={SAMPLE_MAX}
            value={sample}
            onChange={(e) =>
              setSamples((all) => all.map((s, i) => (i === index ? e.target.value : s)))
            }
            onBlur={saveMaterial}
            placeholder={t('hyw_paste_placeholder', 'Paste your text here')}
          />
        ))}
        {samples.length < MAX_SAMPLES && (
          <div>
            <Button secondary onClick={() => setSamples((all) => [...all, ''])}>
              {t('hyw_add_text', '+ Add another text')}
            </Button>
          </div>
        )}
      </Card>

      <Card className="p-[24px] flex flex-col gap-[12px]">
        <div className="text-[15px] font-semibold">{t('hyw_upload', 'Upload a file')}</div>
        <div className="text-[13px] text-newTextColor/70">
          {t(
            'hyw_upload_hint',
            'Do you have a file about your style, or instructions you use in ChatGPT or Claude? Upload it here.'
          )}
        </div>
        <div className="flex flex-wrap items-center gap-[14px] rounded-[10px] border border-dashed border-white/[0.15] p-[16px]">
          <input
            ref={fileInput}
            type="file"
            accept=".txt,.md,.markdown,.pdf,text/plain,text/markdown,application/pdf"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) upload(file);
            }}
          />
          <Button secondary loading={uploading} onClick={() => fileInput.current?.click()}>
            {t('hyw_choose_file', 'Choose a file')}
          </Button>
          <span className="text-[13px] text-newTextColor/70">
            {data.fileName
              ? data.fileName
              : t('hyw_file_types', 'TXT, MD or PDF, up to 2 MB')}
          </span>
        </div>
      </Card>

      <div className="flex flex-wrap items-center gap-[14px]">
        <Button loading={making} disabled={!hasMaterial} onClick={make}>
          {hasStyle
            ? t('hyw_make_again', 'Make it again')
            : t('hyw_show_style', 'Show me my style')}
        </Button>
        <span className="text-[13px] text-newTextColor/70">
          {t('hyw_also_posts', 'Postra also looks at the last 5 posts you made here.')}
        </span>
      </div>
    </>
  );

  return (
    <div className="flex flex-col gap-[16px]" data-testid="how-you-write">
      <div>
        <h2 className="text-[22px] font-semibold">{t('how_you_write', 'How you write')}</h2>
        <div className="text-[14px] text-newTextColor/70 mt-[4px]">
          {hasStyle
            ? t(
                'hyw_intro_done',
                'AI now writes in your style: in posts, in the Agent and in Auto Post.'
              )
            : t(
                'hyw_intro',
                'Show Postra your style, and AI will write posts that sound like you. One of these three is enough.'
              )}
        </div>
      </div>

      {!hasStyle && inputs}

      {hasStyle && (
        <>
          <Card className="p-[24px] flex flex-col gap-[12px] border-[rgba(56,189,248,0.35)]">
            <div className="flex items-center justify-between gap-[12px]">
              <label htmlFor="hyw-style" className="text-[15px] font-semibold">
                {t('hyw_your_style', 'Your style')}
              </label>
              {saved && (
                <span className="text-[13px] text-[#4ade80]">
                  {t('hyw_saved', '✓ Saved')}
                </span>
              )}
            </div>
            <div className="text-[13px] text-newTextColor/70">
              {t(
                'hyw_your_style_hint',
                'This is what AI follows when it writes for you. Not quite right? Just change the text.'
              )}
            </div>
            <textarea
              id="hyw-style"
              className={textareaClass}
              rows={7}
              maxLength={STYLE_MAX}
              value={style}
              onChange={(e) => changeStyle(e.target.value)}
            />
            <div className="flex flex-wrap items-center justify-between gap-[12px]">
              <Button secondary loading={making} onClick={make}>
                {t('hyw_make_again', 'Make it again')}
              </Button>
              {confirmDelete ? (
                <span className="flex items-center gap-[10px] text-[13px]">
                  {t('hyw_delete_confirm', 'Delete your style and everything you gave for it?')}
                  <Button variant="danger" size="sm" onClick={deleteStyle}>
                    {t('hyw_delete_yes', 'Delete')}
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>
                    {t('cancel', 'Cancel')}
                  </Button>
                </span>
              ) : (
                <button
                  type="button"
                  className="text-[13px] text-[#fca5a5] underline cursor-pointer"
                  onClick={() => setConfirmDelete(true)}
                >
                  {t('hyw_delete', 'Delete my style')}
                </button>
              )}
            </div>
          </Card>

          <Card className="p-[24px] flex flex-col gap-[12px]">
            <div className="text-[15px] font-semibold">
              {t('hyw_difference', 'See the difference')}
            </div>
            <label htmlFor="hyw-topic" className="text-[13px] text-newTextColor/70">
              {t('hyw_topic', 'What is the post about?')}
            </label>
            <input
              id="hyw-topic"
              className={textareaClass}
              maxLength={500}
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              placeholder={t('hyw_topic_placeholder', 'For example: our new winter opening hours')}
            />
            <div>
              <Button loading={trying} disabled={topic.trim().length < 3} onClick={tryIt}>
                {t('hyw_try', 'Try it')}
              </Button>
            </div>
            {tried && (
              <div className="grid grid-cols-2 phone:grid-cols-1 gap-[16px]">
                <div className="flex flex-col gap-[6px]">
                  <div className="text-[12px] font-semibold text-newTextColor/60">
                    {t('hyw_without', 'Without your style')}
                  </div>
                  <div className="whitespace-pre-wrap rounded-[10px] border border-white/[0.12] bg-white/[0.04] p-[14px] text-[14px]">
                    {tried.without}
                  </div>
                </div>
                <div className="flex flex-col gap-[6px]">
                  <div className="text-[12px] font-semibold text-newTextColor/60">
                    {t('hyw_with', 'With your style')}
                  </div>
                  <div className="whitespace-pre-wrap rounded-[10px] border border-[rgba(56,189,248,0.5)] bg-white/[0.04] p-[14px] text-[14px]">
                    {tried.with}
                  </div>
                </div>
              </div>
            )}
          </Card>

          <Card className="p-[24px] flex flex-col gap-[12px]">
            <div className="text-[15px] font-semibold">
              {t('hyw_learnt_from', 'What Postra learnt it from')}
            </div>
            <div className="flex flex-wrap items-center gap-[10px] text-[13px]">
              {!!data.notes && (
                <span className="rounded-[8px] bg-white/[0.06] px-[12px] py-[7px]">
                  {t('hyw_from_words', 'Your own words')}
                </span>
              )}
              {!!data.fileName && (
                <span className="flex items-center gap-[6px] rounded-[8px] bg-white/[0.06] px-[12px] py-[7px]">
                  {data.fileName}
                  <button
                    type="button"
                    aria-label={t('hyw_remove_file', 'Remove the file')}
                    className="cursor-pointer"
                    onClick={removeFile}
                  >
                    ✕
                  </button>
                </span>
              )}
              {pasted > 0 && (
                <span className="flex items-center gap-[6px] rounded-[8px] bg-white/[0.06] px-[12px] py-[7px]">
                  {pasted === 1
                    ? t('hyw_from_one_text', '1 text you pasted')
                    : t('hyw_from_texts', '{{count}} texts you pasted', { count: pasted })}
                  <button
                    type="button"
                    aria-label={t('hyw_remove_texts', 'Remove the texts')}
                    className="cursor-pointer"
                    onClick={removeSamples}
                  >
                    ✕
                  </button>
                </span>
              )}
              <span className="rounded-[8px] bg-white/[0.06] px-[12px] py-[7px]">
                {t('hyw_from_posts', 'Your last 5 posts in Postra')}
              </span>
              {!addMore && (
                <Button secondary size="sm" onClick={() => setAddMore(true)}>
                  {t('hyw_add_more', '+ Add more')}
                </Button>
              )}
            </div>
          </Card>

          {addMore && inputs}
        </>
      )}
    </div>
  );
};

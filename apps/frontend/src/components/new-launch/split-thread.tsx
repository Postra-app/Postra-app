'use client';

import { FC, useCallback, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { isFetchHandledError } from '@gitroom/helpers/utils/fetch.errors';
import { providerTextLength } from '@gitroom/helpers/utils/count.length';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { AiLockBadge, useAiGate } from '@gitroom/frontend/components/ai/use-ai-unlock';
import { SplitChannel, useLaunchStore } from '@gitroom/frontend/components/new-launch/store';
import { sameComposer } from '@gitroom/frontend/components/new-launch/composer-chat.utils';
import {
  isThreadChannel,
  plainPost,
  threadChannelLabel,
  threadParts,
  trailingHashtags,
  withThread,
} from '@gitroom/frontend/components/new-launch/split-thread.utils';

// A post too long for a channel with threads, cut into the posts of one. On a
// channel's own tab it changes that channel; on the shared text it gives each
// channel that is over its limit a version of its own, and the rest keep the
// text as it is.
export const SplitThread: FC<{ index: number }> = ({ index }) => {
  const fetch = useFetch();
  const toaster = useToaster();
  const t = useT();
  const aiLocked = useAiGate();
  const [busy, setBusy] = useState(false);

  const {
    current,
    global,
    internal,
    selectedIntegrations,
    chars,
    commentChars,
    addRemoveInternal,
    setInternalValue,
    splits,
    setSplits,
  } = useLaunchStore(
    useShallow((state) => ({
      current: state.current,
      global: state.global,
      internal: state.internal,
      selectedIntegrations: state.selectedIntegrations,
      chars: state.chars,
      commentChars: state.commentChars,
      addRemoveInternal: state.addRemoveInternal,
      setInternalValue: state.setInternalValue,
      splits: state.splits,
      setSplits: state.setSplits,
    }))
  );

  const targets = useMemo(
    () =>
      selectedIntegrations
        .map(({ integration }) => {
          const own = internal.find((i) => i.integration.id === integration.id);
          const values = own?.integrationValue ?? global ?? [];
          const first = chars?.[integration.id] || 0;
          const later = commentChars?.[integration.id] || first;
          return {
            id: integration.id,
            name: integration.name,
            identifier: integration.identifier,
            own: !!own,
            values,
            // Any part can be moved to the top later, so all fit both limits.
            limit: Math.min(first, later),
            over:
              providerTextLength(integration.identifier, plainPost(values[index])) >
              (index ? later : first),
          };
        })
        .filter(
          (channel) =>
            isThreadChannel(channel.identifier) &&
            channel.limit > 0 &&
            channel.over &&
            (current === 'global' ? !channel.own : channel.id === current)
        ),
    [selectedIntegrations, internal, global, chars, commentChars, current, index]
  );

  // Undo is offered while the channels still hold what the split wrote: after
  // that it would take the user's own changes with it. Kept in the store, as
  // every tab of the composer mounts its own copy of this.
  const undoable = useMemo(
    () =>
      splits.filter((item) => {
        if (item.index !== index) return false;
        const own = internal.find((i) => i.integration.id === item.id);
        return own && sameComposer(item.after, own.integrationValue ?? []);
      }),
    [splits, internal, index]
  );

  const run = useCallback(async () => {
    if (busy || !targets.length || aiLocked()) return;
    setBusy(true);
    const failed = () =>
      toaster.show(
        t('split_thread_failed', 'Could not split the post. Try again in a moment.'),
        'warning'
      );
    const done: SplitChannel[] = [];
    const names: string[] = [];
    try {
      for (const channel of targets) {
        const { body, tags } = trailingHashtags(plainPost(channel.values[index]));
        const res = await fetch('/posts/separate-posts', {
          method: 'POST',
          body: JSON.stringify({ content: body, len: channel.limit }),
        });
        if (!res.ok) {
          // 402 opens the shared dialog with the way to billing.
          if (res.status === 429) {
            toaster.show(
              t('ai_adapt_all_rate_limited', 'Too many AI requests for now. Wait a few minutes and run it again.'),
              'warning'
            );
          } else if (res.status !== 402) failed();
          break;
        }
        const data = (await res.json()) as { posts?: string[] };
        const parts = threadParts(data?.posts ?? [], tags, channel.identifier, channel.limit);
        if (parts.length < 2) {
          failed();
          break;
        }
        // The answer takes a few seconds: text changed meanwhile stays.
        const state = useLaunchStore.getState();
        const own = state.internal.find((i) => i.integration.id === channel.id);
        if (
          !state.selectedIntegrations.some((i) => i.integration.id === channel.id) ||
          !!own !== channel.own ||
          !sameComposer(channel.values, own?.integrationValue ?? state.global ?? [])
        ) {
          continue;
        }
        const after = withThread(channel.values, index, parts, () => makeId(10));
        if (!own) addRemoveInternal(channel.id);
        setInternalValue(channel.id, after);
        done.push({ id: channel.id, index, before: own ? channel.values : null, after });
        names.push(`${threadChannelLabel(channel, targets)} (${parts.length})`);
      }
    } catch (err) {
      // A refusal the shared fetch has already shown needs no second message.
      if (!isFetchHandledError(err)) failed();
    } finally {
      setBusy(false);
    }
    if (done.length) {
      setSplits([...useLaunchStore.getState().splits.filter((s) => !done.some((d) => d.id === s.id)), ...done]);
      toaster.show(
        t('split_thread_done', 'Split into a thread: {{channels}}', { channels: names.join(', ') }),
        'success'
      );
    }
  }, [busy, targets, aiLocked, fetch, toaster, t, index, addRemoveInternal, setInternalValue, setSplits]);

  const undo = useCallback(() => {
    const back = undoable.filter((item) => current === 'global' || item.id === current);
    for (const item of back) {
      if (item.before) setInternalValue(item.id, item.before);
      else addRemoveInternal(item.id);
    }
    setSplits(splits.filter((item) => !back.includes(item)));
  }, [undoable, splits, setSplits, current, setInternalValue, addRemoveInternal]);

  const canUndo = undoable.some((item) => current === 'global' || item.id === current);
  if (!targets.length && !canUndo) return null;

  const button =
    'text-[11px] px-2 py-1 rounded-sm bg-newColColor hover:bg-white/[0.08] text-newTextColor/80 transition-colors disabled:opacity-50';
  return (
    <div className="flex flex-wrap items-center gap-2 mt-1.5">
      {targets.length > 0 && (
        <>
          <button type="button" onClick={run} disabled={busy} className={button}>
            {busy
              ? t('split_thread_running', 'Splitting…')
              : t('split_into_thread', 'Split into a thread')}
            <AiLockBadge className="ms-1" />
          </button>
          <span className="text-[11px] text-newTextColor/60">
            {t('split_thread_hint', 'Too long for {{channels}}. Postra can split it into shorter posts, one after another. Your words stay the same.', {
              channels: targets.map((channel) => threadChannelLabel(channel, targets)).join(', '),
            })}
          </span>
        </>
      )}
      {canUndo && (
        <button type="button" onClick={undo} disabled={busy} className={button}>
          {t('assistant_undo', 'Undo')}
        </button>
      )}
    </div>
  );
};

'use client';

import { FC, ReactNode, useCallback, useMemo, useState } from 'react';
import useSWR from 'swr';
import clsx from 'clsx';
import { Button } from '@gitroom/frontend/components/ui/button';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useCustomProviderFunction } from '@gitroom/frontend/components/launches/helpers/use.custom.provider.function';

const SWR_OPTIONS = {
  refreshWhenHidden: false,
  refreshWhenOffline: false,
  revalidateOnFocus: false,
  revalidateIfStale: false,
  revalidateOnMount: true,
  revalidateOnReconnect: false,
  refreshInterval: 0,
};

export interface ContinueProviderProps {
  onSave: (data: any) => Promise<void>;
  initialData?: any[];
  isSaving?: boolean;
  /**
   * Removes the half-finished channel the OAuth step already created. Passed
   * only where we own that row and the user is logged in; without it the empty
   * state just explains the problem.
   */
  onDiscard?: () => Promise<void>;
  /** Removes the half-finished channel and opens the sign-in again. */
  onRetry?: () => Promise<void>;
  /** Whose login this is, as the platform gave it. */
  accountName?: string;
  /** The platform answered with an error, so the empty list proves nothing. */
  loadFailed?: boolean;
  /**
   * Lets several pages of one login be picked when the provider supports it
   * (`multiple`): up to `maxNew` pages that are not channels yet (no cap when
   * undefined). A page in `connectedIds` is already a channel of the
   * workspace, so picking it renews that channel and takes no slot.
   */
  allowMultiple?: boolean;
  maxNew?: number;
  connectedIds?: string[];
}

export interface EmptyStateMessage {
  key: string;
  text: string;
}

export interface ContinueProviderConfig<TItem, TSelection> {
  endpoint: string;
  swrKey: string;
  titleKey: string;
  titleDefault: string;
  /**
   * One line under the title, for providers where the list is narrower than the
   * user expects — Meta hands us Pages and Business/Creator accounts only, so
   * someone connecting a one-person business sees a single entry and assumes it
   * failed. The help tab explains it, but nobody opens the help tab in the
   * middle of an OAuth flow.
   */
  note?: EmptyStateMessage;
  emptyStateMessages?: EmptyStateMessage[];
  /**
   * For a platform where an empty list nearly always means another account
   * was picked at sign-in: what happened as a title, whose login it was and
   * one button that starts over. Replaces `emptyStateMessages`.
   */
  wrongAccount?: {
    title: EmptyStateMessage;
    signedInAs: EmptyStateMessage;
    advice: EmptyStateMessage;
    retry: EmptyStateMessage;
    failedTitle: EmptyStateMessage;
    failedAdvice: EmptyStateMessage;
    failedRetry: EmptyStateMessage;
  };
  getSelectionValue: (item: TItem) => TSelection;
  transformSaveData: (selection: TSelection) => any;
  renderItem: (item: TItem, isSelected: boolean) => ReactNode;
  isSelected: (item: TItem, selection: TSelection | null) => boolean;
  getItemId: (item: TItem) => string;
  /** The provider saves several pages of one login (multiAdd). */
  multiple?: boolean;
  titleMultipleKey?: string;
  titleMultipleDefault?: string;
}

export function withContinueProvider<TItem, TSelection>(
  config: ContinueProviderConfig<TItem, TSelection>
): FC<ContinueProviderProps> {
  const {
    endpoint,
    swrKey,
    titleKey,
    titleDefault,
    note,
    emptyStateMessages = [],
    wrongAccount,
    getSelectionValue,
    transformSaveData,
    renderItem,
    isSelected,
    getItemId,
    multiple,
    titleMultipleKey,
    titleMultipleDefault,
  } = config;

  return function ContinueProviderComponent(props: ContinueProviderProps) {
    const {
      onSave,
      initialData,
      isSaving,
      onDiscard,
      onRetry,
      accountName,
      loadFailed,
      allowMultiple,
      maxNew,
      connectedIds,
    } = props;
    const call = useCustomProviderFunction();
    const t = useT();
    const isMultiple = !!multiple && !!allowMultiple;
    const [selections, setSelections] = useState<TSelection[]>([]);
    const [isDiscarding, setIsDiscarding] = useState(false);

    const loadData = useCallback(async () => {
      // Skip fetch if initial data was provided
      if (initialData) {
        return initialData;
      }
      try {
        return await call.get(endpoint);
      } catch (e) {
        // Handle error silently
      }
    }, [initialData]);

    const { data, isLoading } = useSWR(
      initialData ? null : swrKey,
      loadData,
      SWR_OPTIONS
    );

    const resolvedData = initialData || data;

    const isNew = useCallback(
      (item: TItem) => !connectedIds?.includes(getItemId(item)),
      [connectedIds]
    );
    const itemSelected = useCallback(
      (item: TItem) => selections.some((value) => isSelected(item, value)),
      [selections]
    );

    const handleSelect = useCallback(
      (item: TItem) => () => {
        if (!isMultiple) {
          setSelections([getSelectionValue(item)]);
          return;
        }
        setSelections((current) => {
          if (current.some((value) => isSelected(item, value))) {
            return current.filter((value) => !isSelected(item, value));
          }
          const picked = (resolvedData as TItem[] | undefined)?.filter(
            (other) =>
              isNew(other) && current.some((value) => isSelected(other, value))
          ).length;
          if (isNew(item) && maxNew !== undefined && (picked || 0) >= maxNew) {
            return current;
          }
          return [...current, getSelectionValue(item)];
        });
      },
      [isMultiple, maxNew, isNew, resolvedData]
    );

    const handleSave = useCallback(async () => {
      if (!selections.length) {
        return;
      }
      await onSave(
        isMultiple
          ? { pages: selections.map(transformSaveData) }
          : transformSaveData(selections[0])
      );
    }, [onSave, selections, isMultiple]);

    const items = useMemo(
      () => (resolvedData as TItem[]) || [],
      [resolvedData]
    );
    const newSelected = items.filter(
      (item) => isNew(item) && itemSelected(item)
    ).length;

    const discard = (action: () => Promise<void>) => async () => {
      setIsDiscarding(true);
      try {
        await action();
      } finally {
        setIsDiscarding(false);
      }
    };

    if (!isLoading && !resolvedData?.length && wrongAccount) {
      // An answer that is not a list is an error too: the server gives
      // `false` when the platform refused the question.
      const failed = !!loadFailed || !Array.isArray(resolvedData);
      const say = (message: EmptyStateMessage) => t(message.key, message.text);
      const retry = onRetry || onDiscard;
      return (
        <div className="flex flex-col justify-center items-center gap-[16px] text-center text-[15px] leading-[24px] min-h-[220px] py-[20px]">
          <h2 className="text-[20px] leading-[28px] font-semibold">
            {say(failed ? wrongAccount.failedTitle : wrongAccount.title)}
          </h2>
          <p>
            {failed ? (
              say(wrongAccount.failedAdvice)
            ) : (
              <>
                {!!accountName && (
                  <>
                    {t(
                      wrongAccount.signedInAs.key,
                      wrongAccount.signedInAs.text,
                      { name: accountName, interpolation: { escapeValue: false } }
                    )}{' '}
                  </>
                )}
                {say(wrongAccount.advice)}
              </>
            )}
          </p>
          {!!retry && (
            <Button
              className="mt-[4px]"
              loading={isDiscarding}
              disabled={isDiscarding}
              onClick={discard(retry)}
            >
              {onRetry
                ? say(failed ? wrongAccount.failedRetry : wrongAccount.retry)
                : t('remove_unfinished_channel', 'Remove the unfinished channel')}
            </Button>
          )}
        </div>
      );
    }

    if (!isLoading && !resolvedData?.length) {
      return (
        <div className="flex flex-col justify-center items-center gap-[16px] text-center text-[15px] leading-[24px] min-h-[300px] py-[20px]">
          {emptyStateMessages.map((msg) => (
            <span key={msg.key}>{t(msg.key, msg.text)}</span>
          ))}
          {/* The OAuth step already created a channel row. Nothing here can
              complete it, so offer the cleanup instead of telling the user to
              go and find the half-connected channel themselves — that entry
              shows up in their sidebar with an error badge and their own
              profile name on it. */}
          {!!onDiscard && (
            <Button
              className="mt-[4px]"
              loading={isDiscarding}
              disabled={isDiscarding}
              onClick={discard(onDiscard)}
            >
              {t('remove_unfinished_channel', 'Remove the unfinished channel')}
            </Button>
          )}
        </div>
      );
    }

    return (
      <div className="flex flex-col gap-[20px]">
        <div className="flex flex-col gap-[6px]">
          <div>
            {isMultiple && titleMultipleKey
              ? t(titleMultipleKey, titleMultipleDefault || titleDefault)
              : t(titleKey, titleDefault)}
          </div>
          {!!note && (
            <div className="text-[12px] leading-[18px] text-customColor18">
              {t(note.key, note.text)}
            </div>
          )}
        </div>
        <div className="grid grid-cols-3 justify-items-center select-none cursor-pointer gap-[10px]">
          {items.map((item) => {
            const selected = itemSelected(item);
            // No slot left on the plan for another new page.
            const full =
              isMultiple &&
              !selected &&
              isNew(item) &&
              maxNew !== undefined &&
              newSelected >= maxNew;
            return (
              <div
                key={getItemId(item)}
                aria-selected={selected}
                aria-disabled={full || undefined}
                className={clsx(
                  'flex flex-col w-full text-center gap-[10px] border border-input p-[10px] rounded-[8px]',
                  full ? 'opacity-50 cursor-not-allowed' : 'hover:bg-seventh',
                  selected && 'bg-seventh border-primary'
                )}
                onClick={full ? undefined : handleSelect(item)}
                {...(full
                  ? {
                      'data-tooltip-id': 'tooltip',
                      'data-tooltip-place': 'bottom',
                      'data-tooltip-content': t(
                        'no_channels_left_in_plan',
                        'There are no channels left in your plan for another page'
                      ),
                    }
                  : {})}
              >
                {renderItem(item, selected)}
              </div>
            );
          })}
        </div>
        <div>
          <Button disabled={!selections.length || isSaving} loading={isSaving} onClick={handleSave}>
            {t('save', 'Save')}
          </Button>
        </div>
      </div>
    );
  };
}

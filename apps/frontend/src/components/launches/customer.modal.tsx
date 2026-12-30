'use client';

import React, { FC, FormEvent, useCallback, useState } from 'react';
import { useModals } from '@gitroom/frontend/components/layout/new-modal';
import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { Button } from '@gitroom/frontend/components/ui/button';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useToaster } from '@gitroom/react/toaster/toaster';

const fieldClass =
  'w-full h-[44px] px-[14px] rounded-[12px] border border-white/10 bg-[rgba(15,23,42,0.82)] text-textColor text-[14px] outline-none focus:border-[#38bdf8]/45';

/**
 * Puts a channel in a group. The groups are listed, one click each, and a new
 * one has its own field: a single field that both searched and created made
 * people guess that a new name could be typed into it.
 *
 * In the database and the API a group is a "customer".
 */
export const CustomerModal: FC<{
  integration: { id: string; customer?: { id?: string; name?: string } };
  onClose: () => void;
}> = ({ integration, onClose }) => {
  const t = useT();
  const fetch = useFetch();
  const modal = useModals();
  const toast = useToaster();
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const loadGroups = useCallback(
    async () => (await fetch('/integrations/customers')).json(),
    []
  );
  const { data: groups } = useSWR<{ id: string; name: string }[]>(
    '/customers',
    loadGroups
  );

  const save = async (group: string) => {
    setSaving(true);
    try {
      const res = await fetch(`/integrations/${integration.id}/customer-name`, {
        method: 'PUT',
        body: JSON.stringify({ name: group }),
      });
      if (!res.ok) {
        throw new Error();
      }
    } catch {
      setSaving(false);
      toast.show(
        t('group_not_saved', 'The group was not saved. Please try again.'),
        'warning'
      );
      return;
    }
    modal.closeAll();
    onClose();
  };

  const create = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim()) {
      save(name.trim());
    }
  };

  return (
    <div className="w-full flex flex-col gap-[20px] text-textColor">
      {!!groups?.length && (
        <div
          role="group"
          aria-label={t('select_customer_label', 'Choose a group')}
          className="flex flex-col gap-[8px]"
        >
          <div className="text-[14px] font-semibold">
            {t('select_customer_label', 'Choose a group')}
          </div>
          <div className="flex flex-col gap-[6px] max-h-[240px] overflow-auto scrollbar scrollbar-thumb-fifth scrollbar-track-transparent">
            {groups.map((group) => {
              const current = group.id === integration.customer?.id;
              return (
                <button
                  key={group.id}
                  type="button"
                  disabled={saving || current}
                  aria-pressed={current}
                  onClick={() => save(group.name)}
                  className={
                    'shrink-0 min-h-[44px] px-[14px] py-[10px] rounded-[12px] border text-start text-[14px] font-medium break-words transition-colors ' +
                    (current
                      ? 'border-sky-400/50 text-sky-300'
                      : 'border-white/10 hover:border-white/25 hover:bg-white/[0.06]')
                  }
                >
                  {group.name}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <form onSubmit={create} className="flex flex-col gap-[8px]">
        <label className="flex flex-col gap-[8px] text-[14px] font-semibold">
          {t('new_group', 'New group')}
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={100}
            placeholder={t(
              'group_name_placeholder',
              'For example a client, a brand or a country'
            )}
            className={`${fieldClass} font-normal`}
          />
        </label>
        <Button
          type="submit"
          className="rounded-[12px]"
          disabled={saving || !name.trim()}
        >
          {t('create_group', 'Create group')}
        </Button>
      </form>

      {!!integration.customer?.name && (
        <button
          type="button"
          disabled={saving}
          onClick={() => save('')}
          className="self-start min-h-[32px] text-[14px] text-rose-400 hover:underline"
        >
          {t('remove_from_customer', 'Remove from group')}
        </button>
      )}
    </div>
  );
};

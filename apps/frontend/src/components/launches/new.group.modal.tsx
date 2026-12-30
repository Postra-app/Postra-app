'use client';

import React, { FC, FormEvent, useState } from 'react';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { Button } from '@gitroom/frontend/components/ui/button';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { Integrations } from '@gitroom/frontend/components/launches/calendar.context';

/** A new group from the calendar: its name and the channels that go in it. */
export const NewGroupModal: FC<{
  integrations: Integrations[];
  close: () => void;
  onSaved: () => void;
}> = ({ integrations, close, onSaved }) => {
  const t = useT();
  const fetch = useFetch();
  const toast = useToaster();
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const toggle = (id: string) =>
    setChosen((ids) =>
      ids.includes(id) ? ids.filter((one) => one !== id) : [...ids, id]
    );

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || !chosen.length) {
      return;
    }
    setSaving(true);
    const waiting = [...chosen];
    try {
      // One after another: the first request creates the group and the rest
      // find it by name. Sent together they would each create their own.
      for (const id of chosen) {
        const res = await fetch(`/integrations/${id}/customer-name`, {
          method: 'PUT',
          body: JSON.stringify({ name: name.trim() }),
        });
        if (!res.ok) {
          throw new Error();
        }
        waiting.shift();
      }
    } catch {
      setSaving(false);
      onSaved();
      // Channels saved before the failure are in the group already: say so,
      // and leave ticked only the ones Save still has to add.
      setChosen(waiting);
      toast.show(
        waiting.length < chosen.length
          ? t(
              'group_partly_saved',
              'Some channels were not added to the group. Press Save to try again.'
            )
          : t('group_not_saved', 'The group was not saved. Please try again.'),
        'warning'
      );
      return;
    }
    onSaved();
    toast.show(t('customer_updated', 'Group saved'), 'success');
    close();
  };

  return (
    <form
      onSubmit={save}
      className="w-full flex flex-col gap-[20px] text-textColor"
    >
      <label className="flex flex-col gap-[8px] text-[14px] font-semibold">
        {t('group_name', 'Group name')}
        <input
          autoFocus
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={100}
          placeholder={t(
            'group_name_placeholder',
            'For example a client, a brand or a country'
          )}
          className="w-full h-[44px] px-[14px] rounded-[12px] border border-white/10 bg-[rgba(15,23,42,0.82)] text-textColor text-[14px] font-normal outline-none focus:border-[#38bdf8]/45"
        />
      </label>
      <fieldset className="flex flex-col gap-[8px] min-w-0">
        <legend className="text-[14px] font-semibold mb-[8px]">
          {t('group_channels', 'Channels in this group')}
        </legend>
        <div className="flex flex-col gap-[6px] max-h-[300px] overflow-auto scrollbar scrollbar-thumb-fifth scrollbar-track-transparent">
          {integrations.map((channel) => (
            <label
              key={channel.id}
              className="shrink-0 min-h-[44px] px-[12px] py-[8px] rounded-[12px] border border-white/10 hover:border-white/25 flex items-center gap-[10px] cursor-pointer text-[14px]"
            >
              <input
                type="checkbox"
                checked={chosen.includes(channel.id)}
                onChange={() => toggle(channel.id)}
                className="w-[18px] h-[18px] shrink-0 accent-sky-500"
              />
              <img
                src={`/icons/platforms/${channel.identifier}.png`}
                alt=""
                width={20}
                height={20}
                className="w-[20px] h-[20px] rounded-[4px] shrink-0"
              />
              <span className="flex-1 min-w-0 truncate">{channel.name}</span>
              {!!channel.customer?.name && (
                <span className="text-[12px] opacity-70 max-w-[40%] truncate">
                  {channel.customer.name}
                </span>
              )}
            </label>
          ))}
        </div>
      </fieldset>
      <Button
        type="submit"
        className="rounded-[12px]"
        disabled={saving || !name.trim() || !chosen.length}
      >
        {t('save', 'Save')}
      </Button>
    </form>
  );
};

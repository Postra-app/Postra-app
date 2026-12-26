'use client';

import React, { FC, FormEvent, useCallback, useState } from 'react';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { deleteDialog } from '@gitroom/react/helpers/delete.dialog';
import { CopyButton } from '@gitroom/frontend/components/ui/copy-button';
import { useVariables } from '@gitroom/react/helpers/variable.context';
import {
  COMPABLE_TIERS,
  COMP_MONTHS,
  OFFER_VALID_DAYS,
} from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';
import {
  AdminButton as Button,
  adminInput,
  adminSelect,
  tierName,
  withReason,
} from './admin-ui';

import { OfferRow, offerLastDay, offerLink, offerState } from './offer-links';

export type { OfferRow };

const day = (iso: string) => new Date(iso).toLocaleDateString();

/**
 * A section of the Comps tab (admin-comps.component.tsx), under its heading.
 * Offer links: a link for one company. Whoever signs up through it before
 * its last day gets the plan free for the months chosen, without a card;
 * after that the organization goes back to the plan page like any ended comp.
 */
export const AdminOffers: FC<{ offers: OfferRow[]; onChange: () => void }> = ({
  offers,
  onChange,
}) => {
  const fetch = useFetch();
  const toaster = useToaster();
  const t = useT();
  const { frontEndUrl } = useVariables();

  const [tier, setTier] = useState<string>('ULTIMATE');
  const [months, setMonths] = useState('3');
  const [days, setDays] = useState('7');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const create = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (busy) return;
      setBusy(true);
      try {
        const res = await fetch('/admin/signup-offers', {
          method: 'POST',
          body: JSON.stringify({
            subscription: tier,
            months: Number(months),
            days: Number(days),
            note: note.trim() || null,
          }),
        });
        if (!res.ok) {
          toaster.show(
            await withReason(
              res,
              t('admin_offer_failed', 'Could not make the offer link')
            ),
            'warning'
          );
          return;
        }
        toaster.show(
          t('admin_offer_done', 'Offer link made: copy it from the list'),
          'success'
        );
        setNote('');
        onChange();
      } finally {
        setBusy(false);
      }
    },
    [tier, months, days, note, busy, fetch, toaster, t, onChange]
  );

  const remove = useCallback(
    (row: OfferRow) => async () => {
      if (
        !(await deleteDialog(
          t(
            'admin_offer_delete_confirm',
            'Delete this offer link? It stops working at once.'
          ),
          t('admin_delete', 'Delete')
        ))
      ) {
        return;
      }
      const res = await fetch(`/admin/signup-offers/${row.id}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        toaster.show(
          await withReason(
            res,
            t('admin_offer_delete_failed', 'Could not delete the offer link')
          ),
          'warning'
        );
        return;
      }
      onChange();
    },
    [fetch, toaster, t, onChange]
  );

  return (
    <>
      <form
        onSubmit={create}
        className="border border-white/10 rounded-[12px] bg-white/3 p-[16px] flex flex-col gap-[12px]"
        aria-label={t('admin_offer_form', 'Make an offer link')}
      >
        <div className="text-[14px] font-medium text-newTextColor/60">
          {t('admin_offer_form', 'Make an offer link')}
        </div>
        <div className="text-[13px] text-newTextColor/70">
          {t(
            'admin_offer_help',
            'A link for one company. Whoever signs up through it before its last day gets the plan free for the months chosen, without a card. It works once. When the months end the organization goes back to the plan page.'
          )}
        </div>
        <div className="flex flex-wrap gap-[8px] items-center">
          <select
            className={adminSelect}
            aria-label={t('admin_plan', 'Plan')}
            value={tier}
            onChange={(e) => setTier(e.target.value)}
          >
            {COMPABLE_TIERS.map((key) => (
              <option key={key} value={key}>
                {tierName(key)}
              </option>
            ))}
          </select>
          <select
            className={adminSelect}
            aria-label={t('admin_offer_months', 'Free months')}
            value={months}
            onChange={(e) => setMonths(e.target.value)}
          >
            {COMP_MONTHS.map((m) => (
              <option key={m} value={String(m)}>
                {m === 1
                  ? t('admin_offer_month_one', '1 month free')
                  : `${m} ${t('admin_offer_months_free', 'months free')}`}
              </option>
            ))}
          </select>
          <select
            className={adminSelect}
            aria-label={t('admin_offer_days', 'Link works for')}
            value={days}
            onChange={(e) => setDays(e.target.value)}
          >
            {OFFER_VALID_DAYS.map((d) => (
              <option key={d} value={String(d)}>
                {`${t('admin_offer_days_prefix', 'works for')} ${d} ${t(
                  'admin_offer_days_unit',
                  'days'
                )}`}
              </option>
            ))}
          </select>
          <input
            className={`${adminInput} min-w-[200px] flex-1`}
            placeholder={t('admin_offer_note_hint', 'Company it goes to')}
            aria-label={t('admin_offer_note', 'Company')}
            maxLength={120}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <Button type="submit" disabled={busy} className="rounded-[8px]">
            {t('admin_offer_save', 'Make link')}
          </Button>
        </div>
      </form>

      <div className="border border-white/10 rounded-[12px] bg-white/3 overflow-x-auto">
        <table className="w-full text-[13px]" data-testid="admin-offers">
          <caption className="text-start p-[12px] text-[14px] font-medium text-newTextColor/60">
            {t('admin_offers', 'Offer links')} ({offers.length})
          </caption>
          <thead>
            <tr className="text-newTextColor/60">
              <th className="p-[12px] text-start">{t('admin_offer_note', 'Company')}</th>
              <th className="p-[12px] text-start">{t('admin_plan', 'Plan')}</th>
              <th className="p-[12px] text-start">{t('admin_comp_length', 'Length')}</th>
              <th className="p-[12px] text-start">{t('admin_offer_last_day', 'Last day')}</th>
              <th className="p-[12px] text-start">{t('admin_status', 'Status')}</th>
              <th className="p-[12px]" />
            </tr>
          </thead>
          <tbody>
            {offers.map((o) => {
              const state = offerState(o);
              return (
                <tr key={o.id} className="border-t border-white/10">
                  <td className="p-[12px]">{o.note ?? '—'}</td>
                  <td className="p-[12px]">{tierName(o.tier)}</td>
                  <td className="p-[12px]">{o.months} mo</td>
                  <td className="p-[12px]">{offerLastDay(o.expiresAt)}</td>
                  <td className="p-[12px]">
                    {state === 'used'
                      ? `${t('admin_offer_used', 'Used')} ${day(o.consumedAt!)}${
                          o.organization ? ` · ${o.organization.name}` : ''
                        }`
                      : state === 'expired'
                      ? t('admin_offer_expired', 'Expired, not used')
                      : t('admin_pending_grant_waiting', 'Waiting for sign-up')}
                  </td>
                  <td className="p-[12px] text-end">
                    {state === 'waiting' && (
                      <div className="flex gap-[8px] justify-end items-center">
                        <CopyButton
                          text={offerLink(frontEndUrl, o.code)}
                          label={t('admin_copy_link', 'Copy link')}
                        />
                        <button
                          type="button"
                          onClick={remove(o)}
                          className="px-[12px] h-[30px] rounded-[8px] text-[12px] border border-[rgba(248,113,113,0.4)] text-[#f87171] hover:bg-[rgba(248,113,113,0.1)] cursor-pointer transition-colors"
                        >
                          {t('admin_delete', 'Delete')}
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
};

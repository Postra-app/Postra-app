'use client';

import { FC, MouseEvent, useCallback } from 'react';
import {
  goToPlatform,
  waitsAfterTap,
} from '@gitroom/frontend/components/launches/helpers/go.to.platform';
import { buttonClass } from '@gitroom/frontend/components/ui/button';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useVariables } from '@gitroom/react/helpers/variable.context';
import {
  hasMetaChecklist,
  MetaConnectChecklist,
} from '@gitroom/frontend/components/launches/meta.connect.checklist';

/**
 * The client end of an invite link. Whoever opens this has never seen Postra —
 * they were sent a link by the agency or freelancer who manages their channels —
 * so this is the only chance to tell them what the platform expects before the
 * platform refuses them without explanation.
 */
export const ConnectInviteClient: FC<{
  provider: string;
  providerName: string;
  token: string;
}> = ({ provider, providerName, token }) => {
  const t = useT();
  const { backendUrl } = useVariables();
  // Through the backend, not straight to the provider: that hop marks this
  // browser as the one the invite was opened in, which is what lets the
  // callback finish without a Postra account.
  const goUrl = `${backendUrl}/integrations/invite/${encodeURIComponent(
    token
  )}/go?provider=${encodeURIComponent(provider)}`;
  const go = useCallback(
    (event?: MouseEvent) => {
      // The link does the same by itself; on an iPhone the tap has to pass
      // first, or the Instagram app opens instead of the consent page.
      if (!waitsAfterTap(provider)) {
        return;
      }
      event?.preventDefault();
      goToPlatform(provider, goUrl);
    },
    [goUrl, provider]
  );

  if (hasMetaChecklist(provider)) {
    return (
      <MetaConnectChecklist
        provider={provider}
        onConfirm={go}
        confirmHref={goUrl}
      />
    );
  }

  return (
    <div className="flex flex-col gap-[16px] pt-[8px]">
      <p className="text-[14px] text-textColor/80">
        {t(
          'connect_invite_generic',
          'You are about to sign in to {{provider}} so this channel can be managed from Postra. You can disconnect it at any time from the platform itself.',
          { provider: providerName }
        )}
      </p>
      {/* A link, not a button: a client tapping it on a slow phone before
          the page has hydrated still gets to the platform. */}
      <a href={goUrl} onClick={go} className={buttonClass()}>
        {t('connect_invite_continue', 'Continue to {{provider}}', {
          provider: providerName,
        })}
      </a>
    </div>
  );
};

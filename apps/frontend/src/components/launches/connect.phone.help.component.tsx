'use client';

import { FC, useCallback, useEffect, useState } from 'react';
import copy from 'copy-to-clipboard';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { reportFeature } from '@gitroom/react/helpers/report.feature';
import {
  chromeIntentUrl,
  PhoneHelp,
  phoneHelpFor,
} from '@gitroom/frontend/components/launches/connect.phone.help';

const ANDROID_APP =
  'https://play.google.com/store/apps/details?id=uk.co.postra.app';

/**
 * Above the list of platforms, on a phone: where a channel connects without
 * a password (connect.phone.help.ts has the reasons). Nothing on a computer.
 */
export const ConnectPhoneHelp: FC = () => {
  const t = useT();
  // Read after mounting: the server renders without a User-Agent of ours.
  const [help, setHelp] = useState<PhoneHelp>({ kind: 'none' });
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    setHelp(phoneHelpFor(window.navigator.userAgent));
  }, []);

  const copyLink = useCallback(() => {
    copy(window.location.href);
    setCopied(true);
    reportFeature('channels.add.browser', 'ok', { code: 'copy_link' });
  }, []);

  if (help.kind === 'none') return null;

  const chrome =
    help.kind === 'in-app' && help.system === 'android'
      ? chromeIntentUrl(window.location.href)
      : null;

  return (
    <div
      role="note"
      data-testid="connect-phone-help"
      className="flex flex-col gap-[10px] rounded-[8px] border border-[#38bdf8]/40 bg-[#38bdf8]/10 p-[14px] text-[14px] text-textColor"
    >
      {help.kind === 'in-app' && (
        <>
          <div className="font-semibold" data-testid="connect-phone-help-title">
            {t('connect_help_in_app_title', 'Open Postra in {{browser}} first', {
              browser: help.browser,
            })}
          </div>
          <div className="text-textColor/80">
            {t(
              'connect_help_in_app_text',
              "This is a browser inside another app, so each platform will ask for your password here. In {{browser}} you are usually signed in already. You will sign in to Postra there once more.",
              { browser: help.browser }
            )}
          </div>
          {help.system === 'ios' && (
            <div className="text-textColor/80">
              {t(
                'connect_help_in_app_ios_steps',
                'Copy the link, open Safari and paste it in the address bar.'
              )}
            </div>
          )}
          <div className="flex flex-wrap gap-[10px]">
            {chrome && (
              <a
                href={chrome}
                data-testid="connect-phone-help-chrome"
                onClick={() =>
                  reportFeature('channels.add.browser', 'ok', {
                    code: 'open_chrome',
                  })
                }
                className="flex min-h-[44px] items-center justify-center rounded-[8px] bg-[#38bdf8] px-[16px] font-semibold text-[#06222e]"
              >
                {t('connect_help_open_chrome', 'Open in Chrome')}
              </a>
            )}
            <button
              type="button"
              onClick={copyLink}
              data-testid="connect-phone-help-copy"
              className="flex min-h-[44px] cursor-pointer items-center justify-center rounded-[8px] border border-[#38bdf8]/60 px-[16px] font-semibold"
            >
              <span aria-live="polite">
                {copied
                  ? t('connect_help_link_copied', 'Link copied')
                  : t('connect_help_copy_link', 'Copy link')}
              </span>
            </button>
          </div>
        </>
      )}
      <div className="text-textColor/80" data-testid="connect-phone-help-password">
        {t(
          'connect_help_password',
          "Forgot your password? Reset it in that platform's app on this phone first, then come back and connect."
        )}
      </div>
      {help.system === 'android' && (
        <div className="text-textColor/80">
          {t(
            'connect_help_android_app',
            'With the Facebook app on this phone, the Postra app for Android connects Facebook and Instagram without a password.'
          )}{' '}
          <a
            href={ANDROID_APP}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="connect-phone-help-app"
            className="font-semibold text-[#38bdf8] underline"
          >
            {t('connect_help_get_app', 'Get the Postra app')}
          </a>
        </div>
      )}
    </div>
  );
};

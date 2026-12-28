'use client';

import {
  createContext,
  FC,
  ReactNode,
  useContext,
  useEffect,
  useState,
} from 'react';
import i18next from '@gitroom/react/translation/i18next';
import type { MarketCode } from '@gitroom/helpers/market/market';
import { LanguageContext } from '@gitroom/react/translation/language.context';
interface VariableContextInterface {
  stripeClient: string;
  // The country this deployment sells in (MARKET).
  market: MarketCode;
  billingEnabled: boolean;
  isGeneral: boolean;
  genericOauth: boolean;
  oauthLogoUrl: string;
  oauthDisplayName: string;
  mcpUrl?: string;
  cloudflareUrl: string;
  mainUrl: string;
  frontEndUrl: string;
  storageProvider: 'local' | 'cloudflare' | 's3';
  backendUrl: string;
  environment: string;
  discordUrl: string;
  uploadDirectory: string;
  telegramBotName: string;
  isSecured: boolean;
  disableImageCompression: boolean;
  disableXAnalytics: boolean;
  language: string;
  dub: boolean;
  transloadit: string[];
  sentryDsn: string;
  extensionId: string;
  googleAdsId?: string;
  googleAdsTrialTracking?: string;
  disableRegistration?: boolean;
  // The assistant in the corner of the composer; a way to switch it off
  // without a release.
  disableComposerChat?: boolean;
}
const VariableContext = createContext({
  stripeClient: '',
  market: 'uk',
  billingEnabled: false,
  isGeneral: true,
  genericOauth: false,
  oauthLogoUrl: '',
  googleAdsId: '',
  googleAdsTrialTracking: '',
  oauthDisplayName: '',
  mcpUrl: '',
  cloudflareUrl: '',
  mainUrl: '',
  frontEndUrl: '',
  storageProvider: 'local',
  backendUrl: '',
  discordUrl: '',
  uploadDirectory: '',
  isSecured: false,
  telegramBotName: '',
  disableImageCompression: false,
  disableXAnalytics: false,
  language: '',
  dub: false,
  transloadit: [],
  sentryDsn: '',
  extensionId: '',
  disableRegistration: false,
  disableComposerChat: false,
} as VariableContextInterface);
export const VariableContextComponent: FC<
  VariableContextInterface & {
    children: ReactNode;
  }
> = (props) => {
  const { children, ...otherProps } = props;
  // Before the first render: the browser has to start on the language the
  // server rendered (useT), not on what it detects itself, or hydration finds
  // different text.
  useState(() => {
    if (
      typeof window !== 'undefined' &&
      otherProps.language &&
      i18next.language !== otherProps.language
    ) {
      i18next.changeLanguage(otherProps.language);
    }
  });
  useEffect(() => {
    if (typeof window !== 'undefined') {
      // @ts-ignore
      window.vars = otherProps;
    }
  }, []);
  return (
    <VariableContext.Provider value={otherProps}>
      <LanguageContext.Provider value={otherProps.language}>
        {children}
      </LanguageContext.Provider>
    </VariableContext.Provider>
  );
};
export const useVariables = () => {
  return useContext(VariableContext);
};
export const loadVars = () => {
  // @ts-ignore
  return window.vars as VariableContextInterface;
};

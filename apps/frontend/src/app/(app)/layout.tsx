import { currentMarket } from '@gitroom/helpers/market/market';
import { SentryComponent } from '@gitroom/frontend/components/layout/sentry.component';
import type { Viewport } from 'next';

export const dynamic = 'force-dynamic';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  themeColor: '#0a0e1a',
};
// Layer order first: it is fixed where a layer first appears (layers.css).
import '../layers.css';
// Mantine 9, layered (@layer mantine): Tailwind utilities and the unlayered
// rules of global.css win over it. Only what the date picker and the customer
// autocomplete use; the first three are required, in this order
// (https://mantine.dev/styles/css-files-list/).
import '@mantine/core/styles/baseline.layer.css';
import '@mantine/core/styles/default-css-variables.layer.css';
import '@mantine/core/styles/global.layer.css';
import '@mantine/core/styles/UnstyledButton.layer.css';
import '@mantine/core/styles/VisuallyHidden.layer.css';
import '@mantine/core/styles/Popover.layer.css';
import '@mantine/core/styles/ScrollArea.layer.css';
import '@mantine/core/styles/Input.layer.css';
import '@mantine/core/styles/Combobox.layer.css';
import '@mantine/dates/styles.layer.css';
import '../global.css';
import 'react-tooltip/dist/react-tooltip.css';
import LayoutContext from '@gitroom/frontend/components/layout/layout.context';
import { ReactNode } from 'react';
import { GeistSans } from 'geist/font/sans';
import clsx from 'clsx';
import { VariableContextComponent } from '@gitroom/react/helpers/variable.context';
import UtmSaver from '@gitroom/helpers/utils/utm.saver';
import { DubAnalytics } from '@gitroom/frontend/components/layout/dubAnalytics';
import { GoogleTagManagerComponent } from '@gitroom/frontend/components/layout/gtm.component';
import { requestLanguage } from '@gitroom/frontend/components/layout/request.language';
import { HtmlComponent } from '@gitroom/frontend/components/layout/html.component';
import Script from 'next/script';
import { PLAUSIBLE_INIT } from '@gitroom/frontend/components/layout/plausible.init';
import { headers } from 'next/headers';
import { NONCE_HEADER } from '@gitroom/frontend/csp';
import { ChangeDirClient } from '@gitroom/frontend/components/new-layout/change.dir.client';
import { GlobalErrorLogger } from '@gitroom/frontend/components/layout/global-error-logger.client';
import { SwrProvider } from '@gitroom/frontend/components/layout/swr.provider';
import { ConnectionStatus } from '@gitroom/frontend/components/layout/connection.status';
import { FeatureReporter } from '@gitroom/frontend/components/layout/feature.reporter';
import { PostraMantineProvider } from '@gitroom/frontend/components/layout/mantine.provider';

export default async function AppLayout({ children }: { children: ReactNode }) {
  const language = await requestLanguage();
  // Plausible (no cookies, no personal data): on only where the site's own
  // script id is set, e.g. pa-xxxx for app.postra.co.uk. It used to follow the
  // Stripe key and report to the old .pl site.
  const plausibleScript = process.env.PLAUSIBLE_SCRIPT_ID;
  // The page's nonce (proxy.ts, csp.ts): every <Script> carries it, so the
  // nonce policy lets them run.
  const nonce = (await headers()).get(NONCE_HEADER) ?? undefined;
  return (
    // lang: screen readers pick their voice from it, and it was missing.
    <html lang={language}>
      <head>
        <link rel="icon" href="/postra-icon.webp" type="image/webp" />
        {!!process.env.DATAFAST_WEBSITE_ID && (
          <Script
            nonce={nonce}
            data-website-id={process.env.DATAFAST_WEBSITE_ID}
            data-domain="postra.co.uk"
            src="https://datafa.st/js/script.js"
            strategy="afterInteractive"
          />
        )}
        {!!plausibleScript && (
          <>
            <Script
              nonce={nonce}
              src={`https://plausible.io/js/${plausibleScript}.js`}
              strategy="afterInteractive"
            />
            <Script id="plausible-init" nonce={nonce} strategy="afterInteractive">
              {PLAUSIBLE_INIT}
            </Script>
          </>
        )}
      </head>
      <ChangeDirClient />
      <body className={clsx(GeistSans.className, 'text-primary bg-primary!')}>
        <VariableContextComponent
          storageProvider={
            process.env.STORAGE_PROVIDER! as 'local' | 'cloudflare' | 's3'
          }
          environment={process.env.NODE_ENV!}
          backendUrl={process.env.NEXT_PUBLIC_BACKEND_URL!}
          stripeClient={process.env.STRIPE_PUBLISHABLE_KEY!}
          market={currentMarket().code}
          billingEnabled={!!process.env.STRIPE_PUBLISHABLE_KEY}
          discordUrl={process.env.NEXT_PUBLIC_DISCORD_SUPPORT!}
          frontEndUrl={process.env.FRONTEND_URL!}
          isGeneral={!!process.env.IS_GENERAL}
          genericOauth={process.env.POSTRA_GENERIC_OAUTH === 'true'}
          oauthLogoUrl={process.env.NEXT_PUBLIC_POSTRA_OAUTH_LOGO_URL!}
          oauthDisplayName={process.env.NEXT_PUBLIC_POSTRA_OAUTH_DISPLAY_NAME!}
          uploadDirectory={process.env.NEXT_PUBLIC_UPLOAD_STATIC_DIRECTORY!}
          cloudflareUrl={process.env.CLOUDFLARE_BUCKET_URL || ''}
          mainUrl={process.env.MAIN_URL || ''}
          mcpUrl={process.env.MCP_URL}
          // Dub's partner analytics loads a script from dubcdn.com on every
          // page, so like every upstream tracker it stays off until it is
          // switched on with a Dub account and consent behind it.
          dub={process.env.DUB_ANALYTICS === 'true'}
          telegramBotName={process.env.TELEGRAM_BOT_NAME!}
          isSecured={!process.env.NOT_SECURED}
          disableImageCompression={!!process.env.DISABLE_IMAGE_COMPRESSION}
          disableXAnalytics={!!process.env.DISABLE_X_ANALYTICS}
          sentryDsn={process.env.NEXT_PUBLIC_SENTRY_DSN!}
          extensionId={process.env.EXTENSION_ID || ''}
          disableRegistration={process.env.DISABLE_REGISTRATION === 'true'}
          disableComposerChat={process.env.DISABLE_COMPOSER_CHAT === 'true'}
          googleAdsId={process.env.NEXT_PUBLIC_GTM_ID}
          googleAdsTrialTracking={process.env.NEXT_PUBLIC_TRACKING_TRIAL}
          language={language}
          transloadit={
            process.env.TRANSLOADIT_AUTH && process.env.TRANSLOADIT_TEMPLATE
              ? [
                  process.env.TRANSLOADIT_AUTH!,
                  process.env.TRANSLOADIT_TEMPLATE!,
                ]
              : []
          }
        >
          <SentryComponent>
            <GlobalErrorLogger />
            <HtmlComponent />
            <DubAnalytics />
            <GoogleTagManagerComponent
              gtmId={process.env.NEXT_PUBLIC_GTM_ID}
              nonce={nonce}
            />
            <PostraMantineProvider>
              <LayoutContext>
                <UtmSaver />
                <ConnectionStatus />
                <FeatureReporter />
                <SwrProvider>{children}</SwrProvider>
              </LayoutContext>
            </PostraMantineProvider>
          </SentryComponent>
        </VariableContextComponent>
      </body>
    </html>
  );
}

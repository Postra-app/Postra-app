'use client';

import { FC, ReactNode, useEffect, useMemo, useState } from 'react';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useUser } from '@gitroom/frontend/components/layout/user.context';
import { SOON_PLATFORMS } from '@gitroom/frontend/components/billing/plan.features';
import {
  appTabs,
  channelGuides as localChannelGuides,
  ChannelConnectType,
  faqItems,
  HelpTranslate,
  mobileApp,
  plugsGuide,
  settingsSections,
  studioGraphicsTools,
  studioVideoTools,
  studioPhotoGuide,
} from '@gitroom/frontend/components/help/help.data';
import {
  helpEntries,
  helpToc,
  searchHelp,
} from '@gitroom/frontend/components/help/help.search';

const CONNECT_LABELS: Record<ChannelConnectType, [string, string]> = {
  oauth: ['help_connect_oauth', 'One-click connect'],
  credentials: ['help_connect_credentials', 'Connects with login details'],
  bot: ['help_connect_bot', 'Connects through a bot'],
};

const ComingSoon = () => {
  const t = useT();
  return (
    <div className="text-[13px] italic text-newTextColor/40">
      {t('help_content_soon', 'Content coming soon.')}
    </div>
  );
};

// The full step-by-step user guide on postra.co.uk. Help keeps the short
// answers next to the work; each section links to its page there.
export const GUIDE_URL = 'https://postra.co.uk/docs/guide/';

const Section: FC<{
  id: string;
  title: string;
  guide?: string;
  children: ReactNode;
}> = ({ id, title, guide, children }) => {
  const t = useT();
  return (
    <div id={id} className="flex flex-col gap-[16px]">
      <h2 className="text-[20px] font-[600]">{title}</h2>
      {children}
      {guide && (
        <a
          href={`${GUIDE_URL}${guide}/`}
          target="_blank"
          rel="noopener noreferrer"
          className="text-[14px] text-[#38bdf8] hover:underline self-start"
        >
          {t('help_read_more_guide', 'Read more in the guide')}
        </a>
      )}
    </div>
  );
};

export const HelpComponent = () => {
  const t = useT();
  // Every text of the page in the reader's language (help.data.ts).
  const ht: HelpTranslate = (key, fallback, values) =>
    values ? t(key, fallback, values) : t(key, fallback);
  const photoGuide = studioPhotoGuide(ht);
  const tabs = appTabs(ht);
  const mobile = mobileApp(ht);
  const graphicsTools = studioGraphicsTools(ht);
  const videoTools = studioVideoTools(ht);
  const settings = settingsSections(ht);
  const faq = faqItems(ht);
  const allChannelGuides = localChannelGuides(ht);
  const plugs = plugsGuide(ht);
  const [filter, setFilter] = useState('');

  // The sections render on the client, after the browser has already tried
  // and failed to scroll to the #anchor in the URL. Links into a section from
  // elsewhere (the Meta checklist, the channel picker) landed at the top of a
  // long page; jump there once the section exists.
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (id) document.getElementById(id)?.scrollIntoView();
  }, []);

  const toc = helpToc(t);

  // The search goes through every card of the page (help.search.ts): a
  // customer who does not know which section owns "plugs" or "webhooks" types
  // the word and gets the card itself. Empty, the sidebar is the contents list.
  const query = filter.trim();
  // The same platforms the Add Channel window shows: a "Soon" platform has no
  // tile for a customer, so no guide either; a super admin sees both.
  const user = useUser();
  const channelGuides = useMemo(
    () =>
      allChannelGuides.filter(
        (c) => !SOON_PLATFORMS.has(c.identifier) || !!user?.isSuperAdmin
      ),
    // allChannelGuides changes only with the language, and t with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [user?.isSuperAdmin, t]
  );
  const entries = helpEntries(ht, toc, channelGuides);
  const results = query ? searchHelp(entries, query) : [];

  return (
    <>
      <div className="bg-white/[0.03] p-[20px] flex flex-col gap-[12px] w-[260px] phone:w-full">
        <h2 className="text-[20px] font-[500]">{t('help', 'Help')}</h2>
        <a
          href={GUIDE_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="h-[36px] px-[12px] rounded-[8px] bg-[#38bdf8] text-[#06222e] text-[14px] font-[600] flex items-center justify-center hover:opacity-90"
        >
          {t('help_user_guide', 'User guide')}
        </a>
        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={t('help_filter_ph', 'Filter topics…')}
          className="h-[36px] px-[10px] rounded-[8px] bg-white/[0.03] border border-newColColor text-[13px] outline-none focus:border-[#38bdf8]"
        />
        {query ? (
          <div className="flex flex-col gap-[4px]" data-testid="help-results">
            {results.length === 0 && (
              <div className="text-[13px] text-newTextColor/50 px-[8px] py-[6px]">
                {t('help_filter_none', 'Nothing matches - scroll the page or ask us.')}
              </div>
            )}
            {results.map((hit) => (
              <a
                key={hit.anchor}
                href={`#${hit.anchor}`}
                className="flex flex-col py-[6px] px-[8px] rounded-[8px] hover:bg-white/[0.05] transition-colors"
              >
                <span className="text-[14px]">{hit.title}</span>
                {!!hit.section && hit.section !== hit.title && (
                  <span className="text-[12px] text-newTextColor/50">
                    {hit.section}
                  </span>
                )}
              </a>
            ))}
          </div>
        ) : (
          <div className="flex flex-col gap-[4px]">
            {toc.map((item) => (
              <div key={item.id} className="flex flex-col">
                <a
                  href={`#${item.id}`}
                  className="py-[6px] px-[8px] rounded-[8px] text-[14px] hover:bg-white/[0.05] transition-colors"
                >
                  {item.label}
                </a>
                {item.id === 'channels' && (
                  <div className="flex flex-col ps-[16px]">
                    {channelGuides.map((channel) => (
                      <a
                        key={channel.identifier}
                        href={`#channel-${channel.identifier}`}
                        className="flex items-center gap-[8px] py-[4px] px-[8px] rounded-[8px] text-[13px] text-newTextColor/70 hover:bg-white/[0.05] hover:text-newTextColor transition-colors"
                      >
                        <img
                          src={`/icons/platforms/${channel.identifier}.png`}
                          alt={channel.name}
                          className="w-[16px] h-[16px] rounded-[4px]"
                        />
                        {channel.name}
                      </a>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="bg-white/[0.03] flex-1 flex flex-col p-[20px] gap-[40px]">
        <Section
          id="getting-started"
          guide="first-post"
          title={t('help_getting_started', 'Getting started')}
        >
          <ol className="flex flex-col gap-[8px] text-[14px] list-decimal ps-[20px]">
            <li>{t('help_start_step_0', 'Add a channel from the Calendar page ("Add Channel").')}</li>
            <li>{t('help_start_step_1', 'Create a post yourself, or let the Agent draft one for you.')}</li>
            <li>{t('help_start_step_2', 'Schedule it - it appears on the calendar and publishes automatically.')}</li>
          </ol>
        </Section>

        <Section
          id="channels"
          guide="channels"
          title={t('help_connecting_channels', 'Connecting channels')}
        >
          <div className="flex flex-col gap-[12px]">
            {channelGuides.map((channel) => (
              <div
                key={channel.identifier}
                id={`channel-${channel.identifier}`}
                className="flex flex-col gap-[12px] rounded-[12px] border border-white/10 bg-white/[0.02] p-[16px]"
              >
                <div className="flex items-center gap-[12px] phone:flex-wrap">
                  <img
                    src={`/icons/platforms/${channel.identifier}.png`}
                    alt={channel.name}
                    className="w-[32px] h-[32px] rounded-[8px]"
                  />
                  <div className="flex-1 text-[16px] font-[600]">
                    {channel.name}
                  </div>
                  <div className="text-[11px] px-[10px] py-[3px] rounded-full border border-sky-300/25 text-sky-300 whitespace-nowrap">
                    {t(...CONNECT_LABELS[channel.connectType])}
                  </div>
                </div>
                {channel.steps.length ? (
                  <ol className="flex flex-col gap-[6px] text-[14px] list-decimal ps-[20px]">
                    {channel.steps.map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ol>
                ) : (
                  <ComingSoon />
                )}
                {!!channel.gotchas.length && (
                  <ul className="flex flex-col gap-[6px] text-[13px] text-newTextColor/70 list-disc ps-[20px]">
                    {channel.gotchas.map((gotcha) => (
                      <li key={gotcha}>{gotcha}</li>
                    ))}
                  </ul>
                )}
                {!!channel.composer?.length && (
                  <div className="flex flex-col gap-[6px]">
                    <div className="text-[13px] font-[600] text-newTextColor/80">
                      {t('help_in_the_composer', 'In the composer')}
                    </div>
                    <ul className="flex flex-col gap-[6px] text-[13px] text-newTextColor/70 list-disc ps-[20px]">
                      {channel.composer.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ))}
          </div>
        </Section>

        <Section id="tabs" title={t('help_app_tabs', 'App tabs')} guide="app-map">
          <div className="grid grid-cols-2 phone:grid-cols-1 gap-[12px]">
            {tabs.map((tab) => (
              <div
                key={tab.id}
                id={`tab-${tab.id}`}
                className="flex flex-col gap-[8px] rounded-[12px] border border-white/10 bg-white/[0.02] p-[16px]"
              >
                <div className="text-[16px] font-[600]">{tab.name}</div>
                {tab.description ? (
                  <div className="text-[14px] text-newTextColor/70">
                    {tab.description}
                  </div>
                ) : (
                  <ComingSoon />
                )}
              </div>
            ))}
          </div>
        </Section>

        <Section id="plugs" guide="plugs" title={t('help_plugs', 'Plugs')}>
          <div className="text-[14px] text-newTextColor/70">{plugs.intro}</div>
          <div className="grid grid-cols-2 phone:grid-cols-1 gap-[12px]">
            {plugs.plugs.map((plug, i) => (
              <div
                key={plug.name}
                id={`plug-${i}`}
                className="flex flex-col gap-[8px] rounded-[12px] border border-white/10 bg-white/[0.02] p-[16px]"
              >
                <div className="flex items-center gap-[12px] phone:flex-wrap">
                  <div className="flex-1 text-[16px] font-[600]">{plug.name}</div>
                  <div className="text-[11px] px-[10px] py-[3px] rounded-full border border-sky-300/25 text-sky-300 whitespace-nowrap">
                    {plug.channels}
                  </div>
                </div>
                <div className="text-[14px] text-newTextColor/70">
                  {plug.description}
                </div>
              </div>
            ))}
          </div>
          <div id="plugs-setup" className="flex flex-col gap-[8px]">
            <div className="text-[16px] font-[600]">
              {t('help_plugs_setup', 'Set up a plug')}
            </div>
            <ol className="flex flex-col gap-[6px] list-decimal ps-[20px] text-[14px] text-newTextColor/80">
              {plugs.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            <ul className="flex flex-col gap-[6px] list-disc ps-[20px] text-[13px] text-newTextColor/70">
              {plugs.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </div>
        </Section>

        <Section
          id="studio"
          guide="media-and-ai"
          title={t('help_studio_graphics', 'Studio - Graphics')}
        >
          <div className="text-[13px] text-newTextColor/70">
            {t(
              'help_studio_intro',
              'Studio designs branded graphics for your posts. Start from a ready-made template or a free stock photo - both included on every plan - or let AI draft one for you; either way every element stays editable. Tool by tool:'
            )}
          </div>
          <div className="flex flex-col gap-[12px]">
            {graphicsTools.map((tool, i) => (
              <div
                key={tool.name}
                id={`studio-tool-${i}`}
                className="flex flex-col gap-[8px] rounded-[12px] border border-white/10 bg-white/[0.02] p-[16px]"
              >
                <div className="text-[16px] font-[600]">{tool.name}</div>
                <div className="text-[14px] text-newTextColor/70">
                  {tool.description}
                </div>
              </div>
            ))}
          </div>
        </Section>

        <Section
          id="studio-video"
          guide="media-and-ai"
          title={t('help_studio_video', 'Studio - Video')}
        >
          <div className="text-[13px] text-newTextColor/70">
            {t(
              'help_studio_video_intro',
              'Short-form video editing that runs entirely in your browser - trim, reframe, caption and assemble clips without leaving Postra. Tool by tool:'
            )}
          </div>
          <div className="flex flex-col gap-[12px]">
            {videoTools.map((tool, i) => (
              <div
                key={tool.name}
                id={`video-tool-${i}`}
                className="flex flex-col gap-[8px] rounded-[12px] border border-white/10 bg-white/[0.02] p-[16px]"
              >
                <div className="text-[16px] font-[600]">{tool.name}</div>
                <div className="text-[14px] text-newTextColor/70">
                  {tool.description}
                </div>
              </div>
            ))}
          </div>
        </Section>

        <Section
          id="studio-photos"
          guide="media-and-ai"
          title={t('help_studio_photos', 'Studio - Photos')}
        >
          <div className="text-[13px] text-newTextColor/70">
            {t(
              'help_studio_photos_intro',
              'An automatic retouch for your own photos, like the light pass a photographer gives every frame: pick how far to go and Postra does the rest.'
            )}
          </div>
          <div className="text-[16px] font-[600]">
            {t('help_photos_steps_title', 'How to use it, step by step')}
          </div>
          <ol className="flex flex-col gap-[8px] list-decimal ps-[20px] text-[14px] text-newTextColor/80">
            {photoGuide.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <div className="text-[16px] font-[600]">
            {t('help_photos_about_title', 'Good to know')}
          </div>
          <div className="flex flex-col gap-[12px]">
            {photoGuide.about.map((tool) => (
              <div
                key={tool.name}
                className="flex flex-col gap-[8px] rounded-[12px] border border-white/10 bg-white/[0.02] p-[16px]"
              >
                <div className="text-[16px] font-[600]">{tool.name}</div>
                <div className="text-[14px] text-newTextColor/70">
                  {tool.description}
                </div>
              </div>
            ))}
          </div>
        </Section>

        <Section id="mobile-app" title={t('help_mobile_app', 'Mobile app')} guide="mobile-app">
          <div className="text-[14px] text-newTextColor/70">{mobile.intro}</div>
          {(
            [
              ['help_mobile_can', 'On your phone', mobile.canDo],
              ['help_mobile_web_only', 'On the web only', mobile.webOnly],
              ['help_mobile_limits', 'Limits on the phone', mobile.limits],
            ] as const
          ).map(([key, title, items]) => (
            <div
              key={key}
              className="flex flex-col gap-[8px] rounded-[12px] border border-white/10 bg-white/[0.02] p-[16px]"
            >
              <div className="text-[16px] font-[600]">{t(key, title)}</div>
              <ul className="list-disc ps-[20px] flex flex-col gap-[4px] text-[14px] text-newTextColor/70">
                {items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          ))}
        </Section>

        <Section
          id="settings"
          guide="settings"
          title={t('help_settings_explained', 'Settings explained')}
        >
          <div className="text-[13px] text-newTextColor/70">
            {t('help_settings_intro', 'Which sections you see depends on your plan.')}
          </div>
          <div className="flex flex-col gap-[12px]">
            {settings.map((section, i) => (
              <div
                key={section.name}
                id={`setting-${i}`}
                className="flex flex-col gap-[8px] rounded-[12px] border border-white/10 bg-white/[0.02] p-[16px]"
              >
                <div className="flex items-center gap-[12px] phone:flex-wrap">
                  <div className="flex-1 text-[16px] font-[600]">
                    {section.name}
                  </div>
                  <div className="text-[11px] px-[10px] py-[3px] rounded-full border border-white/15 text-newTextColor/70 whitespace-nowrap">
                    {section.availability}
                  </div>
                </div>
                {section.description ? (
                  <div className="text-[14px] text-newTextColor/70">
                    {section.description}
                  </div>
                ) : (
                  <ComingSoon />
                )}
              </div>
            ))}
          </div>
        </Section>

        <Section id="faq" title={t('help_faq', 'FAQ')} guide="troubleshooting">
          <div className="flex flex-col gap-[12px]">
            {faq.map((item, i) => (
              <div
                key={item.question}
                id={`faq-${i}`}
                className="flex flex-col gap-[8px] rounded-[12px] border border-white/10 bg-white/[0.02] p-[16px]"
              >
                <div className="text-[16px] font-[600]">{item.question}</div>
                {item.answer ? (
                  <div className="text-[14px] text-newTextColor/70">
                    {item.answer}
                  </div>
                ) : (
                  <ComingSoon />
                )}
              </div>
            ))}
          </div>
        </Section>

        <Section id="contact" title={t('help_contact', 'Contact')}>
          <div className="flex flex-col gap-[8px] text-[14px]">
            <div>
              {t('help_contact_email', "Can't find what you need? Email us at")}{' '}
              <a
                href="mailto:hello@postra.co.uk"
                className="text-sky-300 hover:underline"
              >
                hello@postra.co.uk
              </a>{' '}
              {t('help_contact_reply', '- we usually reply within one business day.')}
            </div>
            <div>
              {t('help_contact_status', 'Service status:')}{' '}
              <a
                href="https://status.postra.co.uk"
                target="_blank"
                rel="noopener noreferrer"
                className="text-sky-300 hover:underline"
              >
                status.postra.co.uk
              </a>
            </div>
          </div>
        </Section>
      </div>
    </>
  );
};

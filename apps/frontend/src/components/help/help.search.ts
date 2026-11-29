import {
  appTabs,
  ChannelGuide,
  faqItems,
  HelpTranslate,
  mobileApp,
  plugsGuide,
  settingsSections,
  studioGraphicsTools,
  studioPhotoGuide,
  studioVideoTools,
} from '@gitroom/frontend/components/help/help.data';

// Search over every card of the Help page, not only the contents list.
// The filter used to match section titles and platform names, so a customer
// typing "plugs", "sets", "webhooks" or "signatures" got "Nothing matches"
// although Help has a card for each.

export interface HelpEntry {
  /** The element id the result links to (#anchor). */
  anchor: string;
  /** The section the card sits in, shown under the result. */
  section: string;
  title: string;
  /** Everything else the card says. */
  text: string;
}

// Lower case without accents, so "wtyczke" finds "wtyczkę" and "WEBHOOKS"
// finds "Webhooks". Polish "ł" has no combining form, so it is mapped by hand.
export const normalise = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .toLowerCase();

/**
 * Entries whose title and text hold every word of the query, best first:
 * a match in the title ranks above a match only in the text, then the page
 * order. An empty query finds nothing (the page shows its contents list).
 */
export const searchHelp = (
  entries: HelpEntry[],
  query: string,
  limit = 8
): HelpEntry[] => {
  const words = normalise(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return entries
    .map((entry, order) => {
      const title = normalise(entry.title);
      const all = `${title} ${normalise(entry.text)}`;
      if (!words.every((w) => all.includes(w))) return null;
      const inTitle = words.filter((w) => title.includes(w)).length;
      return { entry, order, inTitle };
    })
    .filter((hit): hit is NonNullable<typeof hit> => !!hit)
    .sort((a, b) => b.inTitle - a.inTitle || a.order - b.order)
    .slice(0, limit)
    .map((hit) => hit.entry);
};

/** The sections of the Help page, in order: the sidebar's contents list. */
export const helpToc = (t: (key: string, fallback: string) => string) => [
  { id: 'getting-started', label: t('help_getting_started', 'Getting started') },
  { id: 'channels', label: t('help_connecting_channels', 'Connecting channels') },
  { id: 'tabs', label: t('help_app_tabs', 'App tabs') },
  { id: 'plugs', label: t('help_plugs', 'Plugs') },
  { id: 'studio', label: t('help_studio_graphics', 'Studio - Graphics') },
  { id: 'studio-video', label: t('help_studio_video', 'Studio - Video') },
  { id: 'studio-photos', label: t('help_studio_photos', 'Studio - Photos') },
  { id: 'mobile-app', label: t('help_mobile_app', 'Mobile app') },
  { id: 'settings', label: t('help_settings_explained', 'Settings explained') },
  { id: 'faq', label: t('help_faq', 'FAQ') },
  { id: 'contact', label: t('help_contact', 'Contact') },
];

/**
 * One entry per card of the Help page, in page order, in the reader's
 * language. `toc` is the page's contents list (section ids and titles) and
 * `channels` the channel guides the reader can see. Anchors match the ids in
 * help.component.tsx.
 */
export const helpEntries = (
  t: HelpTranslate,
  toc: { id: string; label: string }[],
  channels: ChannelGuide[]
): HelpEntry[] => {
  const label = (id: string) => toc.find((item) => item.id === id)?.label || '';
  const photo = studioPhotoGuide(t);
  const mobile = mobileApp(t);
  const plugs = plugsGuide(t);
  const all: HelpEntry[] = [
    ...toc.map((item) => ({ anchor: item.id, section: '', title: item.label, text: '' })),
    {
      anchor: 'getting-started',
      section: label('getting-started'),
      title: label('getting-started'),
      text: [
        t('help_start_step_0', 'Add a channel from the Calendar page ("Add Channel").'),
        t('help_start_step_1', 'Create a post yourself, or let the Agent draft one for you.'),
        t('help_start_step_2', 'Schedule it - it appears on the calendar and publishes automatically.'),
      ].join(' '),
    },
    ...channels.map((c) => ({
      anchor: `channel-${c.identifier}`,
      section: label('channels'),
      title: c.name,
      text: [...c.steps, ...c.gotchas, ...(c.composer || [])].join(' '),
    })),
    ...appTabs(t).map((tab) => ({
      anchor: `tab-${tab.id}`,
      section: label('tabs'),
      title: tab.name,
      text: tab.description,
    })),
    ...plugs.plugs.map((plug, i) => ({
      anchor: `plug-${i}`,
      section: label('plugs'),
      title: plug.name,
      text: `${plug.channels} ${plug.description}`,
    })),
    {
      anchor: 'plugs-setup',
      section: label('plugs'),
      title: t('help_plugs_setup', 'Set up a plug'),
      text: [plugs.intro, ...plugs.steps, ...plugs.notes].join(' '),
    },
    ...studioGraphicsTools(t).map((tool, i) => ({
      anchor: `studio-tool-${i}`,
      section: label('studio'),
      title: tool.name,
      text: tool.description,
    })),
    ...studioVideoTools(t).map((tool, i) => ({
      anchor: `video-tool-${i}`,
      section: label('studio-video'),
      title: tool.name,
      text: tool.description,
    })),
    {
      anchor: 'studio-photos',
      section: label('studio-photos'),
      title: label('studio-photos'),
      text: [...photo.steps, ...photo.about.map((a) => `${a.name} ${a.description}`)].join(' '),
    },
    {
      anchor: 'mobile-app',
      section: label('mobile-app'),
      title: label('mobile-app'),
      text: [mobile.intro, ...mobile.canDo, ...mobile.webOnly, ...mobile.limits].join(' '),
    },
    ...settingsSections(t).map((section, i) => ({
      anchor: `setting-${i}`,
      section: label('settings'),
      title: section.name,
      text: `${section.availability} ${section.description}`,
    })),
    ...faqItems(t).map((item, i) => ({
      anchor: `faq-${i}`,
      section: label('faq'),
      title: item.question,
      text: item.answer,
    })),
  ];
  // A section that is also a card (Getting started, Photos, Mobile app) is
  // one result: its title from the contents list, its text from the card.
  const byAnchor = new Map<string, HelpEntry>();
  for (const entry of all) {
    const seen = byAnchor.get(entry.anchor);
    if (seen) seen.text = `${seen.text} ${entry.text}`.trim();
    else byAnchor.set(entry.anchor, { ...entry });
  }
  return [...byAnchor.values()];
};

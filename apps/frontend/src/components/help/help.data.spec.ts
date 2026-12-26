import * as fs from 'fs';
import * as path from 'path';
import * as help from './help.data';
import { APP_TABS, FAQ_ITEMS, MOBILE_APP } from './help.data';
import en from '@gitroom/react/translation/locales/en/translation.json';
import pl from '@gitroom/react/translation/locales/pl/translation.json';

// Help told customers things the app does not do: a failed post's error
// shows on the red "!" of its calendar tile, not inside the opened post.
// And it left out what the app does: every platform whose provider defines a
// plug is named in the Plugs tab and section, and the platforms with analytics
// are named in the Analytics tab.
describe('Help text matches the app', () => {
  const tab = (id: string) => APP_TABS.find((t) => t.id === id)!;
  const social = path.join(
    __dirname,
    '../../../../../libraries/nestjs-libraries/src/integrations/social'
  );
  const NAMES: Record<string, string> = {
    x: 'X',
    bluesky: 'Bluesky',
    threads: 'Threads',
    'linkedin.page': 'LinkedIn Page',
  };

  it('names every platform that has plugs', () => {
    const withPlugs = fs
      .readdirSync(social)
      .filter((f) => f.endsWith('.provider.ts'))
      .filter((f) => fs.readFileSync(path.join(social, f), 'utf8').includes('@Plug('))
      .map((f) => f.replace('.provider.ts', ''));
    expect(withPlugs.sort()).toEqual(Object.keys(NAMES).sort());
    const plugsText = JSON.stringify(help.PLUGS_GUIDE);
    for (const name of Object.values(NAMES)) {
      expect(tab('plugs').description).toContain(name);
      expect(plugsText).toContain(name);
    }
  });

  it('names Google Business Profile and LinkedIn Pages among the analytics platforms', () => {
    // Both have channel analytics (platform.analytics.tsx, up to 90 days).
    expect(tab('analytics').description).toContain('Google Business Profile');
    expect(tab('analytics').description).toContain('LinkedIn Pages');
  });

  // Link shortening is not in Settings.
  it('does not promise link shortening in Settings', () => {
    expect(JSON.stringify(help.settingsSections(help.english))).not.toContain('link shortening');
    expect(JSON.stringify(en)).not.toContain('link shortening');
  });

  it('says where a failed post shows its error', () => {
    const failed = FAQ_ITEMS.find((f) => f.question.startsWith('A post failed to publish'))!;
    expect(failed.answer).not.toContain('Open the post from the Calendar to see the error');
    expect(failed.answer).toContain('red !');
  });
});

// The customer has to learn the media storage and the
// phone's limits from Help, not from a refused upload.
describe('Help tells the limits', () => {
  it('Media names the storage of every plan and the trial', () => {
    const media = APP_TABS.find((t) => t.id === 'media')!.description;
    for (const part of ['20 GB on Starter', '50 GB on Pro', '100 GB on Business', '2 GB during the free trial']) {
      expect(media).toContain(part);
    }
  });

  it('the FAQ answers how much storage there is', () => {
    const faq = FAQ_ITEMS.find((f) => /storage/.test(f.question))!;
    expect(faq.answer).toContain('20 GB on Starter');
  });

  it('the mobile app section has the 10 minute / 1 GB video limit and what stays on the web', () => {
    expect(MOBILE_APP.limits.join(' ')).toContain('10 minutes and 1 GB');
    expect(MOBILE_APP.webOnly.join(' ')).toContain('Studio');
  });
});

// Help said "3, 6 or 12" channels while Business has 15: the numbers were
// typed in by hand. Every plan number in these answers is the plan's own.
describe('Help numbers are the plans', () => {
  const { pricing, TRIAL_LIMITS, TRIAL_CHANNEL_CAP } = jest.requireActual<
    typeof import('@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing')
  >('@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing');
  const answer = (q: RegExp) => FAQ_ITEMS.find((f) => q.test(f.question))!.answer;

  it('names the channels of every plan and the trial', () => {
    expect(answer(/more channels/)).toContain(
      `${pricing.STANDARD.channel}, ${pricing.PRO.channel} or ${pricing.ULTIMATE.channel}, depending on the plan; trials are capped at ${TRIAL_CHANNEL_CAP}`
    );
  });

  it('names the storage of every plan and the trial', () => {
    const storage = answer(/storage/);
    for (const part of [
      `${pricing.STANDARD.media_storage_gb} GB on Starter`,
      `${pricing.PRO.media_storage_gb} GB on Pro`,
      `${pricing.ULTIMATE.media_storage_gb} GB on Business`,
      `${TRIAL_LIMITS.media_storage_gb} GB during the free trial`,
    ]) {
      expect(storage).toContain(part);
    }
  });

  it("names the trial's limits", () => {
    const trial = answer(/trial work/);
    for (const part of [
      `up to ${TRIAL_CHANNEL_CAP} channels`,
      `up to ${TRIAL_LIMITS.posts_per_month} posts`,
      `${TRIAL_LIMITS.webhooks} webhook`,
      `${TRIAL_LIMITS.autoPostLimit} Auto Post feed`,
      `up to ${TRIAL_LIMITS.media_storage_gb} GB`,
    ]) {
      expect(trial).toContain(part);
    }
  });
});

// Help against the code: the guards below fail when
// Help names a platform customers cannot connect, a price that is not a plan's,
// or a button label the composer does not show.
describe('Help names only what the app has', () => {
  const { pricing, TRIAL_VIDEO_CLIPS } = jest.requireActual<
    typeof import('@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing')
  >('@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing');

  const social = path.join(
    __dirname,
    '../../../../../libraries/nestjs-libraries/src/integrations'
  );
  const manager = fs.readFileSync(path.join(social, 'integration.manager.ts'), 'utf8');
  const enabled = new Set<string>(
    [...manager.match(/const enabledProviders = new Set\(\[([\s\S]*?)\]\)/)![1]
      .replace(/\/\/.*$/gm, '')
      .matchAll(/'([a-z-]+)'/g)].map((m) => m[1])
  );
  // Every provider the code knows, with the name it shows.
  const providers: { identifier: string; name: string }[] = fs
    .readdirSync(path.join(social, 'social'))
    .filter((f: string) => f.endsWith('.provider.ts'))
    .map((f: string) => {
      const src = fs.readFileSync(path.join(social, 'social', f), 'utf8');
      return {
        identifier: src.match(/identifier = '([^']+)'/)?.[1] || '',
        name: src.match(/name = '([^']+)'/)?.[1] || '',
      };
    });
  const text = JSON.stringify([
    help.CHANNEL_GUIDES,
    help.APP_TABS,
    help.MOBILE_APP,
    help.STUDIO_GRAPHICS_TOOLS,
    help.STUDIO_VIDEO_TOOLS,
    help.SETTINGS_SECTIONS,
    help.FAQ_ITEMS,
    help.studioPhotoGuide((_k: string, f: string) => f),
  ]);

  it('has a channel guide for every enabled platform and none for the others', () => {
    const guides = help.CHANNEL_GUIDES.map((c: { identifier: string }) => c.identifier);
    expect(enabled.size).toBeGreaterThan(10);
    expect([...guides].sort()).toEqual([...enabled].sort());
  });

  it('does not name a platform customers cannot connect', () => {
    const offered = new Set([...enabled, 'linkedin-page', 'mastodon-custom']);
    const names = providers
      .filter((p) => !offered.has(p.identifier) && p.name)
      .flatMap((p) => [p.name, p.name.replace(/ My /, ' ')]);
    expect(names.length).toBeGreaterThan(10);
    for (const name of names) {
      expect({ name, found: new RegExp(`\\b${name.replace('.', '\\.')}\\b`).test(text) }).toEqual({
        name,
        found: false,
      });
    }
  });

  it('every price it names is a plan price', () => {
    const prices = new Set(
      Object.values(pricing).flatMap((p) => [p.month_price, p.year_price])
    );
    for (const m of text.matchAll(/£(\d+)/g)) {
      expect(prices).toContain(Number(m[1]));
    }
  });

  it('the AI video credits are the plans', () => {
    const video = FAQ_ITEMS.find((f) => /AI videos/.test(f.question))!.answer;
    expect(video).toContain(
      `${pricing.STANDARD.generate_videos} a month on Starter, ${pricing.PRO.generate_videos} on Pro and ${pricing.ULTIMATE.generate_videos} on Business, and ${TRIAL_VIDEO_CLIPS} during the trial`
    );
  });

  it('the webhook allowance is the plans', () => {
    const webhooks = help.SETTINGS_SECTIONS.find(
      (s: { name: string }) => s.name === 'Webhooks'
    ).availability;
    expect(webhooks).toContain(
      `Starter ${pricing.STANDARD.webhooks}, Pro ${pricing.PRO.webhooks}`
    );
  });

  it('calls the thread button what the composer calls it', () => {
    // add.post.button.tsx: t('add_post', ...) for thread channels,
    // t('add_comment', ...) for comment channels such as Slack.
    expect(text).not.toContain('\\"Add post\\"');
    expect(text).toContain(`\\"${en.add_post}\\"`);
    expect(text).not.toContain('Add comment / post');
    expect(en.approved_apps).toBe('Approved apps');
    expect(text).not.toContain('Approved Apps');
  });

  it('first comments: names every channel that takes them, Slack included', () => {
    const comments = FAQ_ITEMS.find((f) => /first comments and threads/.test(f.question))!.answer;
    expect(comments).toContain('Slack');
    expect(comments).toContain('Pinterest');
  });

  it('first comments: names every channel without them, Google Business Profile included', () => {
    // gmb.provider.ts and dev.to.provider.ts have no comment support.
    const without = /Pinterest, WordPress, Dev\.to and Google Business Profile don't support first comments\./;
    const comments = FAQ_ITEMS.find((f) => /first comments and threads/.test(f.question))!.answer;
    expect(comments).toMatch(without);
    expect(en.help_faq_7_a).toMatch(without);
    expect(pl.help_faq_7_a).toContain('Pinterest, WordPress, Dev.to i Google Business Profile nie obsługują pierwszych komentarzy.');
  });

  // Help said the phone had no Agent, no posting to YouTube, Pinterest, Discord
  // or Slack and no reconnecting, long after the app could do all of it.
  it('the phone app: sign-in, the Agent, and which channels it connects and posts to', () => {
    expect(MOBILE_APP.intro).toContain('with Google');
    expect(MOBILE_APP.intro).toContain('sign in with Apple');
    expect(MOBILE_APP.canDo.some((l) => l.startsWith('Agent:'))).toBe(true);
    const channels = MOBILE_APP.canDo.find((l) => l.startsWith('Channels'))!;
    for (const name of [
      'Facebook', 'Instagram', 'TikTok', 'LinkedIn', 'LinkedIn Page', 'Pinterest', 'YouTube',
      'Threads', 'Google Business Profile', 'X', 'Bluesky', 'Mastodon', 'Discord', 'Slack', 'Telegram',
    ]) {
      expect(channels).toContain(name);
    }
    expect(channels).toContain('reconnect');
    const webOnly = MOBILE_APP.webOnly.join(' ');
    for (const name of ['Agent', 'YouTube', 'Pinterest', 'Discord', 'Slack']) {
      expect(webOnly).not.toContain(name);
    }
    // Since app 1.2.0 these three work on the phone.
    for (const words of [en, pl]) {
      const phone = [0, 1, 2, 3, 4].map((i) => words[`help_mobile_web_${i}`] ?? '').join(' ');
      expect(phone).not.toContain(words.how_you_write);
      expect(words.help_mobile_can_4).toMatch(/Mastodon, Telegram, Discord (and|i) Slack\.$/);
      expect(words.help_mobile_can_5).toContain(words.how_you_write);
    }
    expect(MOBILE_APP.canDo.find((l) => l.startsWith('Agent:'))).toContain('speak your message');
    expect(webOnly).not.toContain('How you write');
    // The phone app's fifth tab is Account (strings.ts 'tabs.account').
    expect(MOBILE_APP.canDo.some((l) => l.startsWith('Account:'))).toBe(true);
  });

  // "How you write" shipped without a word in Help.
  it('How you write: in Settings explained and in the FAQ, with the labels of its screen', () => {
    const section = help.SETTINGS_SECTIONS.find((s: { name: string }) => s.name === en.how_you_write)!;
    const faq = FAQ_ITEMS.find((f) => /write in my style/.test(f.question))!;
    expect(section.description).toContain(faq.question);
    for (const label of [en.how_you_write, en.hyw_show_style, en.hyw_delete, en.hyw_file_types.split(',')[0]]) {
      expect(faq.answer).toContain(label);
    }
    const polish = Object.entries(pl).find(([k, v]) => /^help_faq_\d+_q$/.test(k) && v === 'Czy AI może pisać moim stylem?')!;
    const answer = (pl as Record<string, string>)[polish[0].replace(/_q$/, '_a')];
    for (const label of [pl.how_you_write, pl.hyw_show_style, pl.hyw_delete]) {
      expect(answer).toContain(label);
    }
  });

  it('MCP: names the remote connectors the Developers tab offers', () => {
    // public.component.tsx: "Remote servers (ChatGPT, Claude)" sign in by OAuth.
    const mcp = FAQ_ITEMS.find((f) => /AI assistant \(MCP\)/.test(f.question))!.answer;
    expect(mcp).toContain('ChatGPT and Claude');
    // The directory versions (ChatGPT plugin, Claude directory) need no
    // configuration and can move or delete a post; only the full server
    // cannot. Help said "Through MCP the assistant does not move or delete
    // posts" for all of them.
    expect(mcp).toContain('install Postra from the ChatGPT plugin directory or the Claude directory');
    expect(mcp).toContain('it can move or delete a post');
    expect(mcp).not.toContain('Through MCP the assistant does not move or delete posts');
    expect(en.remote_servers ?? 'Remote servers (ChatGPT, Claude)').toContain('Remote servers');
  });

  it('Settings does not promise the profile shows on comments or in Teams', () => {
    // Teams lists members by email and the client preview shows comments as
    // "User 1", "User 2": the profile is only the name and picture.
    expect(en.profile_description).toBe('Your name and picture.');
  });
});

// Help was English only, so a Polish customer read every card in English.
// Each sentence now goes through t()
// with a key built from its place; the catalogues must keep up with the
// sources, and the plan numbers stay placeholders filled from the plans.
describe('Help in every loaded language', () => {
  const { pricing } = jest.requireActual<
    typeof import('@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing')
  >('@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing');
  const read = (lang: string): Record<string, string> =>
    JSON.parse(
      fs.readFileSync(
        path.join(
          __dirname,
          '../../../../../libraries/react-shared-libraries/src/translation/locales',
          lang,
          'translation.json'
        ),
        'utf8'
      )
    );
  const catalogue = { en: read('en'), pl: read('pl') };
  const sources = new Map<string, string>();
  const record: help.HelpTranslate = (key, fallback) => {
    sources.set(key, fallback);
    return fallback;
  };
  for (const section of [
    help.channelGuides,
    help.appTabs,
    help.mobileApp,
    help.studioGraphicsTools,
    help.studioVideoTools,
    help.settingsSections,
    help.faqItems,
    help.studioPhotoGuide,
    help.plugsGuide,
  ]) {
    section(record);
  }
  // Names that are the same in Polish: the platform's, the tab's, the tool's.
  const sameInPolish = new Set(['Agent', 'Studio', 'Media', 'Brand Kit', 'Stock B-roll']);

  it('covers every card of the page', () => {
    expect(sources.size).toBeGreaterThan(280);
  });

  it('the English catalogue holds each source word for word', () => {
    const stale = [...sources].filter(([key, text]) => catalogue.en[key] !== text);
    expect(stale.map(([key]) => key)).toEqual([]);
  });

  it('Polish has every sentence, translated', () => {
    const missing = [...sources.keys()].filter((key) => !catalogue.pl[key]);
    expect(missing).toEqual([]);
    const english = [...sources].filter(
      ([key, text]) => catalogue.pl[key] === text && !sameInPolish.has(text)
    );
    expect(english.map(([key]) => key)).toEqual([]);
  });

  it('Polish fills the plan numbers from the plans', () => {
    const polish: help.HelpTranslate = (key, fallback, values) =>
      help.english(key, catalogue.pl[key] ?? fallback, values);
    const storage = help.faqItems(polish)[0].answer;
    expect(storage).toContain(`${pricing.STANDARD.media_storage_gb} GB w Starter`);
    expect(storage).toContain(`${pricing.ULTIMATE.media_storage_gb} GB w Business`);
    expect(storage).not.toContain('{{');
    const webhooks = help.settingsSections(polish).find((s) => s.name === 'Webhooki')!;
    expect(webhooks.availability).toContain(`Starter ${pricing.STANDARD.webhooks}`);
  });
});

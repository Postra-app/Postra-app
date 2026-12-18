import { readFileSync } from 'fs';
import { join } from 'path';
import { metricLabelKey } from './analytics.label';
import { analyticsTotal } from './analytics.total';

const locale = (lang: string): Record<string, string> =>
  JSON.parse(
    readFileSync(
      join(__dirname, '../../../../../libraries/react-shared-libraries/src/translation/locales', lang, 'translation.json'),
      'utf8'
    )
  );

// What the channels call their numbers today (facebook, instagram, threads,
// x, linkedin page, youtube, tiktok, pinterest, google business). The Polish
// walk-through on 2026-12-17 found them in English on a Polish screen.
const CHANNEL_LABELS = [
  'Page Impressions', 'Posts Engagement', 'Page followers', 'Media views',
  'Reach', 'Likes', 'Comments', 'Followers', 'New Followers', 'Replies', 'Saves',
  'Shares', 'Views', 'Reposts', 'Quotes', 'IMPRESSION', 'BOOKMARK', 'LIKE',
  'QUOTE', 'REPLY', 'RETWEET', 'Page Views', 'Clicks', 'Engagement',
  'Organic Followers', 'Paid Followers', 'Average View Duration',
  'Average View Percentage', 'Estimated Minutes Watched', 'Subscribers Gained',
  'Subscribers Lost', 'Total Likes', 'Videos', 'Favorites', 'Following',
  'Impressions', 'Outbound Clicks', 'Pin Clicks', 'Pin click rate',
  'Desktop Map Views', 'Mobile Map Views', 'Direction Requests', 'Phone Calls',
  'Website Clicks', 'Bookmarks', 'Retweets',
];

describe('analytics in the app language', () => {
  it('names every channel number in English and in Polish', () => {
    const en = locale('en');
    const pl = locale('pl');
    const missing = CHANNEL_LABELS.filter(
      (label) => !en[metricLabelKey(label)] || !pl[metricLabelKey(label)]
    );
    expect(missing).toEqual([]);
    expect(pl[metricLabelKey('Page Impressions')]).toBe('Wyświetlenia strony');
    expect(en[metricLabelKey('IMPRESSION')]).toBe('Impressions');
  });

  it('writes totals the way the app language does, not the browser', () => {
    const data = [{ total: 2000 }, { total: 656 }];
    expect(analyticsTotal({ data }, 'pl').replace(/\s/g, ' ')).toBe('2 656');
    expect(analyticsTotal({ data }, 'en')).toBe('2,656');
    expect(
      analyticsTotal({ unit: 'percent', summary: 12.5, data: [] }, 'pl')
    ).toBe('12,5%');
  });
});

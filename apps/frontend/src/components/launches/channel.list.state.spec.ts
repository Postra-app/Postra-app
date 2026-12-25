import { readFileSync } from 'fs';
import { join } from 'path';
import {
  CHANNEL_LIST_RETRY_MS,
  channelListNotLoaded,
} from './helpers/channel.list.state';

describe('a channel list that could not be loaded', () => {
  it('is not an account without channels', () => {
    expect(channelListNotLoaded(new Error('500'), [])).toBe(true);
    expect(channelListNotLoaded(new Error('500'), undefined)).toBe(true);
  });

  it('keeps the channels of an earlier load on screen', () => {
    expect(channelListNotLoaded(new Error('500'), [{ id: 'a' }])).toBe(false);
  });

  it('leaves a loaded, empty list alone', () => {
    expect(channelListNotLoaded(undefined, [])).toBe(false);
    expect(channelListNotLoaded(null, [])).toBe(false);
  });

  it('asks again no more often than every ten seconds', () => {
    expect(CHANNEL_LIST_RETRY_MS).toBeGreaterThanOrEqual(10_000);
  });
});

// Read as source: the calendar shell pulls SWR, the user context and drag and
// drop, and jsdom does not start it in this repo.
describe('the calendar while the channel list is not loaded', () => {
  const src = readFileSync(join(__dirname, 'launches.component.tsx'), 'utf8');

  it('reads the error of the list request', () => {
    expect(src).toMatch(
      /error: listError,?\s*\} = useIntegrationList\(\);\s*const listNotLoaded = channelListNotLoaded\(listError, integrations\);/
    );
  });

  it('stays on the loading screen instead of "No channels yet"', () => {
    expect(src).toMatch(
      /if \(isLoading \|\| reload \|\| listNotLoaded\) \{\s*return <CalendarSkeleton \/>;/
    );
  });

  it('asks again while the page is on screen, and stops once loaded', () => {
    expect(src).toMatch(
      /if \(!listNotLoaded\) \{\s*return;\s*\}\s*const timer = setInterval\(\(\) => \{\s*if \(document\.visibilityState === 'visible'\) \{\s*mutate\(\);\s*\}\s*\}, CHANNEL_LIST_RETRY_MS\);\s*return \(\) => clearInterval\(timer\);/
    );
  });

  it('does not treat a failed load as "no channel for this design"', () => {
    expect(src).toMatch(/if \(isLoading \|\| listNotLoaded\) \{\s*return;/);
  });
});

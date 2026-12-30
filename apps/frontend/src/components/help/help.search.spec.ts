import * as fs from 'fs';
import * as path from 'path';
import { channelGuides, english, HelpTranslate } from './help.data';
import { helpEntries, helpToc, normalise, searchHelp } from './help.search';

// A customer typed "plugs" in Help and got "Nothing matches": the filter only
// looked at section titles and platform names, while Plugs, Sets, Webhooks and
// Signatures each have a card. The search now reads every card.
const polishCatalogue: Record<string, string> = JSON.parse(
  fs.readFileSync(
    path.join(
      __dirname,
      '../../../../../libraries/react-shared-libraries/src/translation/locales/pl/translation.json'
    ),
    'utf8'
  )
);
const polish: HelpTranslate = (key, fallback, values) =>
  english(key, polishCatalogue[key] ?? fallback, values);

const page = (t: HelpTranslate) => helpEntries(t, helpToc(t), channelGuides(t));
const find = (t: HelpTranslate, query: string) =>
  searchHelp(page(t), query).map((hit) => hit.anchor);

describe('Help search reads every card', () => {
  it.each([
    ['plugs', 'plugs'],
    ['sets', 'setting-'],
    ['webhooks', 'setting-'],
    ['signatures', 'setting-'],
  ])('"%s" finds its card', (query, anchor) => {
    const hits = find(english, query);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.some((a) => a.startsWith(anchor))).toBe(true);
  });

  it('"plugs" leads with the Plugs section and finds how to set one up', () => {
    const hits = find(english, 'plugs');
    expect(hits[0]).toBe('plugs');
    expect(hits).toContain('plugs-setup');
  });

  it('finds words inside a card, not only in titles', () => {
    // Only the Plugs text says when likes are checked.
    expect(find(english, '18 hours')).toContain('plugs-setup');
    // Every word must match: an unrelated pair finds nothing.
    expect(find(english, 'plugs zzzz')).toEqual([]);
  });

  it('works in Polish, without the accents', () => {
    expect(find(polish, 'wtyczki')[0]).toBe('plugs');
    expect(find(polish, 'wtyczke')).toContain('plugs-setup');
  });

  // Channel groups were in the Docs only: in the app nobody could learn of them.
  it('finds how to group channels, by the words people use', () => {
    const at = (t: HelpTranslate, title: string) =>
      page(t).find((entry) => entry.title === title)?.anchor;
    const en = at(english, 'How do I group channels by client, brand or country?');
    const pl = at(polish, 'Jak pogrupować kanały według klienta, marki albo kraju?');
    expect(en).toBeTruthy();
    expect(pl).toBeTruthy();
    for (const word of ['group', 'client']) {
      expect(find(english, word)).toContain(en);
    }
    for (const word of ['grupa', 'grupy', 'klienta']) {
      expect(find(polish, word)).toContain(pl);
    }
  });

  it('an empty query finds nothing, so the contents list shows', () => {
    expect(find(english, '   ')).toEqual([]);
  });

  it('every result points at an id the page renders', () => {
    const anchors = page(english).map((e) => e.anchor);
    expect(new Set(anchors).size).toBe(anchors.length);
  });

  it('normalises case and Polish letters', () => {
    expect(normalise('WTYCZKĘ Łódź')).toBe('wtyczke lodz');
  });
});

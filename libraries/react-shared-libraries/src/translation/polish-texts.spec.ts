import { readFileSync } from 'fs';
import { join } from 'path';

// Polish as good as English (2026-12-17): the Polish interface guessed the
// customer's gender ("Wyczerpałeś…", "zezwoliłeś") and left English words in
// Polish sentences ("draft", "workspace", "canvas"). The customer is "ty",
// without a gender, and Polish texts use Polish words.
const pl: Record<string, string> = JSON.parse(
  readFileSync(join(__dirname, 'locales/pl/translation.json'), 'utf8')
);

describe('Polish interface texts', () => {
  it('never guess whether the customer is a man or a woman', () => {
    const gendered = Object.entries(pl).filter(([, text]) =>
      /\p{L}(łeś|łaś|łbyś|łabyś)(?!\p{L})/u.test(text)
    );
    expect(gendered).toEqual([]);
  });

  it('use Polish words where the English ones crept in', () => {
    const english = /\b(draft|workspace|canvas|thread finisher|brand consistency|layout|Carousel)\b/;
    const found = Object.entries(pl).filter(
      ([key, text]) => key !== 'assistant_instructions' && english.test(text)
    );
    expect(found).toEqual([]);
  });

  it('capitalise only the first word of a short label', () => {
    expect(pl.select_channels).toBe('Wybierz kanały');
  });
});

import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';

// The row button and the confirm button of the revoke dialog do the same
// thing, so they say the same thing. In Polish the row said "Odbierz dostęp"
// while the dialog said "Cofnij dostęp".
const LOCALES = join(
  __dirname,
  '../../../../../libraries/react-shared-libraries/src/translation/locales'
);
const component = readFileSync(
  join(__dirname, 'approved-apps.component.tsx'),
  'utf8'
);

const load = (lang: string) =>
  JSON.parse(readFileSync(join(LOCALES, lang, 'translation.json'), 'utf8'));

const withBoth = readdirSync(LOCALES).filter((lang) => {
  const tr = load(lang);
  return tr.revoke !== undefined && tr.revoke_access_confirm !== undefined;
});

describe('approved apps revoke texts', () => {
  it('uses both keys with the same English default', () => {
    expect(component).toContain("t('revoke', 'Revoke access')");
    expect(component.replace(/\s+/g, ' ')).toContain(
      "t('revoke_access_confirm', 'Revoke access')"
    );
  });

  it('covers English and Polish', () => {
    expect(withBoth).toEqual(expect.arrayContaining(['en', 'pl']));
  });

  it.each(withBoth)('%s: row button matches the dialog button', (lang) => {
    const tr = load(lang);
    expect(tr.revoke).toBe(tr.revoke_access_confirm);
  });

  it('Polish says "Cofnij dostęp"', () => {
    expect(load('pl').revoke).toBe('Cofnij dostęp');
  });
});

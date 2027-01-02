import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { LanguageDto } from '@gitroom/nestjs-libraries/dtos/users/language.dto';
import { LANGUAGES } from '@gitroom/helpers/market/market';
import { languages } from '@gitroom/react/translation/i18n.config';
import { accountLang, pickEmailLang } from './auth.emails';

const english = { headers: { 'accept-language': 'en-GB,en;q=0.9' } };
const polish = { headers: { 'accept-language': 'pl-PL,pl;q=0.9' } };

describe('the language of account mails', () => {
  const market = process.env.MARKET;
  afterEach(() => {
    if (market === undefined) delete process.env.MARKET;
    else process.env.MARKET = market;
  });

  it('follows the browser in the UK', () => {
    delete process.env.MARKET;
    expect(pickEmailLang(english)).toBe('en');
    expect(pickEmailLang(polish)).toBe('pl');
    expect(pickEmailLang()).toBe('en');
  });

  // The sign-up page reads these in Polish, so the mail does too.
  it.each([
    ['fr,pl;q=0.9,en;q=0.8', 'pl'],
    ['en;q=0.3,pl;q=0.7', 'pl'],
    ['pl;q=0,en', 'en'],
    ['de-DE,de;q=0.9', 'en'],
  ])('reads %s as the page does: %s', (header, language) => {
    delete process.env.MARKET;
    expect(pickEmailLang({ headers: { 'accept-language': header } })).toBe(
      language
    );
  });

  it('is Polish in Poland whatever the browser asks for', () => {
    process.env.MARKET = 'pl';
    expect(pickEmailLang(english)).toBe('pl');
    expect(pickEmailLang()).toBe('pl');
  });

  it('a picked language wins over the market', () => {
    process.env.MARKET = 'pl';
    expect(pickEmailLang({ ...english, cookies: { i18next: 'en' } })).toBe('en');
  });

  it('the one saved on the account wins over the request', () => {
    expect(accountLang({ language: 'pl' }, 'en')).toBe('pl');
    expect(accountLang({ language: null }, 'pl')).toBe('pl');
    expect(accountLang({ language: 'de' }, 'en')).toBe('en');
  });

  it('a mail sent without a request starts from the market', () => {
    delete process.env.MARKET;
    expect(accountLang({ language: null })).toBe('en');
    process.env.MARKET = 'pl';
    expect(accountLang({ language: null })).toBe('pl');
  });
});

describe('the language saved on the account', () => {
  it.each([['en', 0], ['pl', 0], ['de', 1], ['', 1], [null, 1], [['pl'], 1]])(
    '%p',
    async (language, errors) => {
      expect(
        (await validate(plainToInstance(LanguageDto, { language }))).length
      ).toBe(errors);
    }
  );

  it('is one the screens are translated into', () => {
    expect([...LANGUAGES]).toEqual(languages);
  });
});

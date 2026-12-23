import {
  clock,
  problemOf,
  recogniserOf,
  spokenLanguages,
  withSpoken,
} from './dictation.utils';

const results = (...said: string[]) =>
  Object.assign(
    said.map((transcript) => [{ transcript }]),
    { length: said.length }
  ) as any;

describe('speaking instead of typing', () => {
  it('adds what was said after what was already in the field', () => {
    expect(withSpoken('', results('Write a post'))).toBe('Write a post');
    expect(withSpoken('Hello.', results('Write a post', ' about tea'))).toBe(
      'Hello. Write a post about tea'
    );
    expect(withSpoken('Hello.\n', results('Write'))).toBe('Hello.\nWrite');
  });

  // Chrome's first result is often empty (measured in Chrome 159).
  it('leaves the field alone while nothing has been understood', () => {
    expect(withSpoken('Hello', results())).toBe('Hello');
    expect(withSpoken('Hello', results('', ' '))).toBe('Hello');
  });

  it('offers the interface language, the other one of Postra, then the browser ones, once each', () => {
    expect(spokenLanguages('en', ['en-GB', 'en-US', 'en', 'pl'])).toEqual([
      'en-GB',
      'pl-PL',
    ]);
    expect(spokenLanguages('pl', ['en-US', 'en'])).toEqual(['pl-PL', 'en-US']);
    expect(spokenLanguages('en', ['fr-FR', 'fr'])).toEqual([
      'en-GB',
      'pl-PL',
      'fr-FR',
    ]);
  });

  // An English Postra in a browser without Polish: there was no way to say
  // "I speak Polish", and Polish came out as English words.
  it('offers English and Polish whatever the browser is set to', () => {
    expect(spokenLanguages('en', ['en-GB', 'pt'])).toEqual([
      'en-GB',
      'pl-PL',
      'pt-PT',
    ]);
    expect(spokenLanguages('pl', [])).toEqual(['pl-PL', 'en-GB']);
  });

  // Some browsers name a language with the region of the device, so Polish in
  // the UK is "pl-GB". No recogniser knows it, and Polish never listened.
  it('gives the recogniser a region it knows', () => {
    expect(spokenLanguages('en', ['en-GB', 'pl-GB'])).toEqual([
      'en-GB',
      'pl-PL',
    ]);
    expect(spokenLanguages('pl', ['pl-PL', 'en-PL'])).toEqual([
      'pl-PL',
      'en-GB',
    ]);
    expect(spokenLanguages('en', ['uk-GB', 'pt-GB'])).toEqual([
      'en-GB',
      'pl-PL',
      'uk-UA',
      'pt-PT',
    ]);
    expect(spokenLanguages('en', ['en-IE', 'fr-CA', 'pt-BR'])).toEqual([
      'en-IE',
      'pl-PL',
      'fr-CA',
      'pt-BR',
    ]);
    expect(spokenLanguages('en', ['zh-Hant-GB', 'cy-GB'])).toEqual([
      'en-GB',
      'pl-PL',
      'zh-TW',
      'cy-GB',
    ]);
  });

  it('keeps the regions only Google knows', () => {
    expect(spokenLanguages('en', ['es-AR', 'ar-EG', 'en-NG'])).toEqual([
      'en-NG',
      'pl-PL',
      'es-AR',
      'ar-EG',
    ]);
  });

  it('finds the recogniser under either name, and none in Firefox', () => {
    class A {}
    expect(recogniserOf({ SpeechRecognition: A })).toBe(A);
    expect(recogniserOf({ webkitSpeechRecognition: A })).toBe(A);
    expect(recogniserOf({})).toBeUndefined();
    expect(recogniserOf(undefined)).toBeUndefined();
  });

  it('tells a stop from a problem', () => {
    expect(problemOf('aborted')).toBeUndefined();
    expect(problemOf('not-allowed')).toBe('blocked');
    expect(problemOf('no-speech')).toBe('silence');
    expect(problemOf('something-new')).toBe('failed');
  });

  it('shows minutes and seconds', () => {
    expect([clock(0), clock(9), clock(75), clock(120)]).toEqual([
      '0:00',
      '0:09',
      '1:15',
      '2:00',
    ]);
  });
});

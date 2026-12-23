// Speaking instead of typing, with the recogniser built into the browser (Web
// Speech API). TypeScript's DOM library has no types for it: the parts used.

import { languages as postraLanguages } from '@gitroom/react/translation/i18n.config';

export interface SpeechResults {
  length: number;
  [index: number]: { [index: number]: { transcript: string } | undefined };
}

export interface Recogniser {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onresult: ((event: { results: SpeechResults }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

/** A microphone nobody turned off stops by itself. */
export const DICTATION_MAX_SECONDS = 120;

/** Chrome and Edge, or Safari's prefixed name; undefined where there is none. */
export const recogniserOf = (
  scope: unknown
): (new () => Recogniser) | undefined => {
  const w = scope as Record<string, new () => Recogniser> | undefined;
  return w?.SpeechRecognition || w?.webkitSpeechRecognition;
};

/** What was in the field, then what was said. */
export const withSpoken = (before: string, results: SpeechResults) => {
  const said: string[] = [];
  for (let i = 0; i < results.length; i++) {
    const part = results[i][0]?.transcript.trim();
    if (part) said.push(part);
  }
  if (!said.length) return before;
  const gap = before && !/\s$/.test(before) ? ' ' : '';
  return before + gap + said.join(' ');
};

/**
 * The regions the recognisers know for a language, the usual one first
 * (Apple's `SFSpeechRecognizer.supportedLocales()`, read 23 Dec 2026, and the
 * home region of the languages only Google's service has). Some browsers name
 * a language with the device's region, so Polish on a device in the UK can be
 * "pl-GB", which no recogniser knows.
 */
const REGIONS: Record<string, readonly string[]> = {
  en: [
    'GB',
    'US',
    'AU',
    'CA',
    'IE',
    'IN',
    'NZ',
    'ZA',
    'SG',
    'PH',
    'ID',
    'SA',
    'AE',
  ],
  pl: ['PL'],
  de: ['DE', 'AT', 'CH'],
  fr: ['FR', 'BE', 'CA', 'CH'],
  es: ['ES', 'MX', 'US', 'CO', 'CL'],
  it: ['IT', 'CH'],
  pt: ['PT', 'BR'],
  nl: ['NL', 'BE'],
  uk: ['UA'],
  cs: ['CZ'],
  sk: ['SK'],
  ro: ['RO'],
  hu: ['HU'],
  lt: ['LT'],
  sv: ['SE'],
  da: ['DK'],
  nb: ['NO'],
  fi: ['FI'],
  el: ['GR'],
  tr: ['TR'],
  ru: ['RU'],
  ar: ['SA'],
  hi: ['IN'],
  zh: ['CN', 'TW', 'HK'],
  ja: ['JP'],
  ko: ['KR'],
  ca: ['ES'],
  he: ['IL'],
  hr: ['HR'],
  id: ['ID'],
  ms: ['MY'],
  th: ['TH'],
  vi: ['VN'],
};

/** Regions only Google's service has, not Apple's. */
const GOOGLE_REGIONS: Record<string, readonly string[]> = {
  en: ['GH', 'HK', 'KE', 'NG', 'PK', 'TZ'],
  es: [
    'AR',
    'BO',
    'CR',
    'DO',
    'EC',
    'GT',
    'HN',
    'NI',
    'PA',
    'PE',
    'PR',
    'PY',
    'SV',
    'UY',
    'VE',
  ],
  ar: [
    'AE',
    'BH',
    'DZ',
    'EG',
    'IL',
    'IQ',
    'JO',
    'KW',
    'LB',
    'MA',
    'OM',
    'PS',
    'QA',
    'TN',
    'YE',
  ],
};

/** The tag to give the recogniser for a language the browser or Postra names. */
const recogniserTag = (tag: string) => {
  const [language, ...rest] = tag.split('-');
  const key = language.toLowerCase();
  const regions = REGIONS[key];
  if (!regions) return tag;
  const region = rest.find((part) => /^[a-z]{2}$/i.test(part))?.toUpperCase();
  if (region && [...regions, ...(GOOGLE_REGIONS[key] || [])].includes(region))
    return `${key}-${region}`;
  // Traditional Chinese outside Hong Kong is Taiwan's.
  if (key === 'zh' && rest.some((part) => part.toLowerCase() === 'hant'))
    return 'zh-TW';
  return `${key}-${regions[0]}`;
};

/**
 * The recogniser does not detect the language, it has to be told, and turns
 * any other language into words of the one it was given. The interface
 * language first, then Postra's other languages, always: someone with an
 * English Postra and an English browser may well speak Polish to it. Then
 * the others the browser is set to. One entry per language, with the region
 * the browser names when a recogniser knows it.
 */
export const spokenLanguages = (
  interfaceLanguage: string,
  browserLanguages: readonly string[]
) => {
  const base = (tag: string) => tag.toLowerCase().split('-')[0];
  const found = new Map<string, string>();
  for (const tag of [
    interfaceLanguage,
    ...postraLanguages,
    ...browserLanguages,
  ]) {
    const key = base(tag);
    if (!key || found.has(key)) continue;
    const regional = browserLanguages.find(
      (other) => base(other) === key && other.includes('-')
    );
    found.set(key, recogniserTag(regional || tag));
  }
  return [...found.values()];
};

export type DictationProblem =
  | 'blocked'
  | 'unavailable'
  | 'silence'
  | 'microphone'
  | 'network'
  | 'language'
  | 'failed';

/** The specification's error codes; `aborted` is a stop, not a problem. */
export const problemOf = (code: string): DictationProblem | undefined => {
  switch (code) {
    case 'aborted':
      return undefined;
    case 'not-allowed':
      return 'blocked';
    case 'service-not-allowed':
      return 'unavailable';
    case 'no-speech':
      return 'silence';
    case 'audio-capture':
      return 'microphone';
    case 'network':
      return 'network';
    case 'language-not-supported':
      return 'language';
    default:
      return 'failed';
  }
};

export const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

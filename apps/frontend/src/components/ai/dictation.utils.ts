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

const REGION: Record<string, string> = { en: 'en-GB', pl: 'pl-PL' };

/**
 * The recogniser does not detect the language, it has to be told, and turns
 * any other language into words of the one it was given. The interface
 * language first, then Postra's other languages, always: someone with an
 * English Postra and an English browser may well speak Polish to it. Then
 * the others the browser is set to. One entry per language, with the region
 * the browser names.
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
    found.set(key, regional || REGION[key] || tag);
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

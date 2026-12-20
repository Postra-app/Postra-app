import { useCallback, useEffect, useRef, useState } from 'react';
import i18next from 'i18next';
import { reportFeature } from '@gitroom/react/helpers/report.feature';
import {
  DICTATION_MAX_SECONDS,
  DictationProblem,
  problemOf,
  Recogniser,
  recogniserOf,
  spokenLanguages,
  withSpoken,
} from '@gitroom/frontend/components/ai/dictation.utils';

const interfaceLanguage = () => i18next.resolvedLanguage || 'en';

// Kept for each interface language: English picked while Postra was in English
// must not be what the recogniser hears after a switch to Polish.
const remembered = () => `postra-spoken-language:${interfaceLanguage()}`;

const rememberedLanguage = () => {
  try {
    return window.localStorage.getItem(remembered());
  } catch {
    // storage switched off in the browser: the choice lasts until a reload
    return null;
  }
};

/**
 * Speech to text into a field the customer then reads and sends. It never
 * sends anything itself: the assistant schedules posts, and a misheard word
 * must not do that.
 */
export const useDictation = (
  value: string,
  onText: (text: string) => void
) => {
  // Known only in the browser; the first render has to match the server's.
  const [languages, setLanguages] = useState<string[]>([]);
  const [language, setLanguage] = useState('');
  const [listening, setListening] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [problem, setProblem] = useState<DictationProblem | undefined>();

  const active = useRef<Recogniser | null>(null);
  const restartIn = useRef<string | null>(null);
  const startedWith = useRef('');
  const latest = useRef({ value, onText });
  latest.current = { value, onText };

  /** Listen again, in another language, without the words heard in this one. */
  const restart = useCallback((next: string) => {
    if (!active.current) return;
    restartIn.current = next;
    const { onText } = latest.current;
    latest.current = { value: startedWith.current, onText };
    onText(startedWith.current);
    active.current.abort();
  }, []);

  useEffect(() => {
    if (!recogniserOf(window)) return;
    const follow = () => {
      const found = spokenLanguages(
        interfaceLanguage(),
        navigator.languages || []
      );
      const kept = rememberedLanguage();
      const next = kept && found.includes(kept) ? kept : found[0];
      setLanguages(found);
      setLanguage(next);
      if (active.current && active.current.lang !== next) restart(next);
    };
    follow();
    // The language menu changes the texts in place, without a new page.
    i18next.on('languageChanged', follow);
    return () => i18next.off('languageChanged', follow);
  }, [restart]);

  const start = useCallback((spoken: string) => {
    const Recognition = recogniserOf(window);
    if (!Recognition || active.current) return;
    const recogniser = new Recognition();
    const before = latest.current.value;
    const startedAt = Date.now();
    startedWith.current = before;
    let code = '';
    let heard = false;

    recogniser.lang = spoken;
    recogniser.interimResults = true;
    // Chrome on Android ignores `continuous` and ends at the first pause.
    recogniser.continuous = !/Android/i.test(navigator.userAgent);
    recogniser.onresult = ({ results }) => {
      // A late result of a language just left must not bring its words back.
      if (active.current !== recogniser || restartIn.current) return;
      const text = withSpoken(before, results);
      if (text === before && !heard) return;
      heard = true;
      latest.current.onText(text);
    };
    recogniser.onerror = ({ error }) => {
      code = error;
    };
    recogniser.onend = () => {
      const found = code ? problemOf(code) : undefined;
      if (heard) {
        reportFeature('assistant.voice', 'ok', { startedAt });
      } else if (found) {
        reportFeature(
          'assistant.voice',
          found === 'network' || found === 'failed' ? 'failed' : 'rejected',
          { code, startedAt }
        );
      }
      if (active.current !== recogniser) return;
      active.current = null;
      setListening(false);
      // Silence after a sentence is how a sentence ends.
      if (found && !(heard && found === 'silence')) setProblem(found);
      const next = restartIn.current;
      restartIn.current = null;
      if (next) start(next);
    };

    active.current = recogniser;
    setProblem(undefined);
    setSeconds(0);
    setListening(true);
    try {
      recogniser.start();
    } catch {
      code = 'start';
      recogniser.onend();
    }
  }, []);

  /** Ends at once: what is in the field stays, nothing more is written. */
  const cancel = useCallback(() => {
    const recogniser = active.current;
    if (!recogniser) return;
    active.current = null;
    restartIn.current = null;
    setListening(false);
    recogniser.abort();
  }, []);

  /** The button: start, or finish the sentence being recognised and end. */
  const toggle = useCallback(() => {
    if (active.current) {
      active.current.stop();
      return;
    }
    start(language);
  }, [start, language]);

  const speak = useCallback((next: string) => {
    setLanguage(next);
    try {
      window.localStorage.setItem(remembered(), next);
    } catch {
      // as above
    }
    restart(next);
  }, [restart]);

  useEffect(() => {
    if (!listening) return;
    const timer = setInterval(() => setSeconds((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [listening]);

  useEffect(() => {
    if (seconds >= DICTATION_MAX_SECONDS) active.current?.stop();
  }, [seconds]);

  useEffect(() => cancel, [cancel]);

  return {
    supported: languages.length > 0,
    languages,
    language,
    listening,
    seconds,
    problem,
    toggle,
    cancel,
    speak,
  };
};

export type Dictation = ReturnType<typeof useDictation>;

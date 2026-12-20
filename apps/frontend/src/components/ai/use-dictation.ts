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

const REMEMBERED = 'postra-spoken-language';

const remembered = () => {
  try {
    return window.localStorage.getItem(REMEMBERED);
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
  const latest = useRef({ value, onText });
  latest.current = { value, onText };

  useEffect(() => {
    if (!recogniserOf(window)) return;
    const found = spokenLanguages(
      i18next.resolvedLanguage || 'en',
      navigator.languages || []
    );
    const kept = remembered();
    setLanguages(found);
    setLanguage(kept && found.includes(kept) ? kept : found[0]);
  }, []);

  const start = useCallback((spoken: string) => {
    const Recognition = recogniserOf(window);
    if (!Recognition || active.current) return;
    const recogniser = new Recognition();
    const before = latest.current.value;
    const startedAt = Date.now();
    let code = '';
    let heard = false;

    recogniser.lang = spoken;
    recogniser.interimResults = true;
    // Chrome on Android ignores `continuous` and ends at the first pause.
    recogniser.continuous = !/Android/i.test(navigator.userAgent);
    recogniser.onresult = ({ results }) => {
      if (active.current !== recogniser) return;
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
      window.localStorage.setItem(REMEMBERED, next);
    } catch {
      // as above
    }
    if (active.current) {
      restartIn.current = next;
      active.current.abort();
    }
  }, []);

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

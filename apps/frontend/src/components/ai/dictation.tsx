import { FC } from 'react';
import clsx from 'clsx';
import i18next from 'i18next';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { Dictation } from '@gitroom/frontend/components/ai/use-dictation';
import { clock } from '@gitroom/frontend/components/ai/dictation.utils';

/** Nothing at all in a browser without speech recognition. */
export const DictationButton: FC<{
  dictation: Dictation;
  className?: string;
}> = ({ dictation, className }) => {
  const t = useT();
  if (!dictation.supported) return null;
  const label = dictation.listening
    ? t('dictation_stop', 'Stop listening')
    : t('dictation_start', 'Speak instead of typing');
  return (
    <button
      type="button"
      onClick={dictation.toggle}
      aria-label={label}
      data-listening={dictation.listening}
      title={label}
      className={clsx('dictation-button', className)}
    >
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        {dictation.listening ? (
          <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" />
        ) : (
          <>
            <rect x="9" y="3" width="6" height="11" rx="3" />
            <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" />
          </>
        )}
      </svg>
    </button>
  );
};

const nameOf = (tag: string) => {
  try {
    return (
      new Intl.DisplayNames([i18next.resolvedLanguage || 'en'], {
        type: 'language',
      }).of(tag.split('-')[0]) || tag
    );
  } catch {
    return tag;
  }
};

/** Under the field: that it listens, for how long, or why it did not work. */
export const DictationStatus: FC<{
  dictation: Dictation;
  className?: string;
}> = ({ dictation, className }) => {
  const t = useT();
  const { listening, seconds, problem, languages, language, speak } = dictation;
  if (!dictation.supported) return null;

  const problems = {
    blocked: t(
      'dictation_blocked',
      'Postra cannot use the microphone. Allow it for this page in your browser, then try again.'
    ),
    // Safari refuses while Siri and Dictation are both off (WebKit 225298).
    unavailable: t(
      'dictation_unavailable',
      'Speech recognition is off in this browser. On an iPhone, iPad or Mac, turn on Dictation in the keyboard settings. You can also type your message.'
    ),
    silence: t(
      'dictation_silence',
      'I did not hear anything. Check your microphone and try again.'
    ),
    microphone: t(
      'dictation_no_microphone',
      'No microphone found. Connect one and try again.'
    ),
    network: t(
      'dictation_network',
      'Speech recognition needs an internet connection. Check it and try again.'
    ),
    language: t(
      'dictation_language_unsupported',
      'Your browser does not recognise this language. Choose another one or type your message.'
    ),
    failed: t(
      'dictation_failed',
      'Speech recognition stopped. Try again or type your message.'
    ),
  };
  const choice = listening || problem === 'language';

  return (
    <div
      className={clsx(
        'flex flex-wrap items-center gap-x-[10px] gap-y-[4px] text-[12px] text-newTextColor/80',
        (listening || problem) && className
      )}
    >
      {listening && (
        <span aria-hidden className="flex items-center gap-[6px] tabular-nums">
          <span className="w-[8px] h-[8px] rounded-full bg-rose-500 motion-safe:animate-pulse" />
          {clock(seconds)}
        </span>
      )}
      {choice && (
        <select
          aria-label={t('dictation_language', 'Language you speak')}
          value={language}
          onChange={(event) => speak(event.target.value)}
          className="min-h-[24px] rounded-[6px] bg-newColColor border border-newBorder px-[6px] text-newTextColor outline-hidden focus:border-newAccent"
        >
          {languages.map((tag) => (
            <option key={tag} value={tag}>
              {nameOf(tag)}
            </option>
          ))}
        </select>
      )}
      <span role="status">
        {listening
          ? t('dictation_listening', 'Listening… Wrong words? Change the language. Check the text before you send it.')
          : problem
          ? problems[problem]
          : ''}
      </span>
    </div>
  );
};

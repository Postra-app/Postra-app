/**
 * One language rule for every AI surface.
 *
 * There used to be eight of them: Studio hard-coded Polish or English from the
 * UI locale, the ribbon said "keep the same language", the Creator said "use
 * simple english", AutoPost followed the article, and three prompts in
 * OpenaiService each wrote their own paragraph. A user writing in a fourth
 * language got a different answer from every one of them.
 *
 * The rule: an explicit target wins; otherwise follow the language of the
 * user's own words; never assume English.
 */

export interface LanguageRuleOptions {
  /** What the output covers, e.g. 'ALL text fields (headline, subtext, cta)'. */
  scope?: string;
  /** Where an explicit target language will be named, if the caller sends one. */
  targetNamedIn?: string;
  /** Whose language to copy when no target is named. */
  follow?: string;
  /**
   * Brand kits carry a tone written in one language and used for posts in
   * another — the tone must not decide the output language.
   */
  ignoreBrandLanguage?: boolean;
}

/**
 * Whether a prompt is too short for anyone — model or human — to tell what
 * language it is in. Measured, not asked: naming a fallback language in the
 * prompt and trusting the model to use it "only if unclear" does not work.
 * Live check: an eight-word English prompt with "Fallback language: Polish"
 * came back in Polish. So the caller decides, and the model only ever sees a
 * target it must obey.
 */
export function tooShortToDetectLanguage(text?: string | null): boolean {
  const words = (text ?? '').trim().split(/\s+/).filter(Boolean);
  const letters = (text ?? '').replace(/[^\p{L}]/gu, '').length;
  return words.length < 3 || letters < 12;
}

export const PUNCTUATION_RULE =
  'PUNCTUATION: Never use em dashes (—) or en dashes (–). Use a comma, a full stop or a plain hyphen (-) instead.';

// Postra is made for the UK and the models default to American spelling
// ("favorite", "color"). A writer who uses American spelling keeps it.
export const SPELLING_RULE =
  "SPELLING: when the output is in English, use British spelling (colour, favourite, organise), unless the user's own text uses American spelling. Leave names and hashtags as the user wrote them.";

// Polish was measured on the real model on 2026-12-17: good already, except
// English dates and amounts in a translation ("do 12 January", "£13.50 za
// godzinę"), guessing the reader's gender ("Czy już go wypróbowałaś?") and
// stray English capitals and quotes. Only what failed is here.
export const POLISH_RULE =
  'POLISH: when the output is in Polish, write dates, months and amounts the Polish way (12 stycznia, 13,50 £, 2 656 zł) and use Polish letters, „Polish quotation marks” and a capital letter only at the start of a sentence and in names. Speak to the user as "ty". In a post keep "Państwo" when the user writes that way; where "ty" would show whether the reader is a man or a woman (the past tense does: "próbowałeś"), use "wy", the present tense or a form without gender, never "byłeś/byłaś". About yourself too, write without gender ("Gotowe, oto krótsza wersja"), never "zrobiłem/zrobiłam". Say things the way a Polish shop would, not as a calque from English: "napisz do nas", "zadzwoń", "wpadnij" rather than "skontaktuj się z nami".';

// A Polish customer who asks in Polish for a post in English still gets the
// answer in Polish (3 of 4 tries answered in English on 2026-12-17), and an
// English request next to a Polish draft gets an English answer (E2E-11-624).
export const REPLY_LANGUAGE_RULE =
  "What you say to the user is always in the language of the user's latest message, also when the post is in another language.";

export function languageRule(options: LanguageRuleOptions = {}): string {
  const {
    scope = 'the result',
    targetNamedIn,
    follow = "the user's own text",
    ignoreBrandLanguage,
  } = options;

  // "Never assume English" reads as "avoid English": an English prompt with
  // that wording and no target came back in FRENCH on a live run. The rule
  // has to be positive — match the input, English included.
  const match = `match the language of ${follow} exactly: detect it from the text itself and answer in that language, English included`;

  const sentences = [
    targetNamedIn
      ? `LANGUAGE: write ${scope} in the target language named in ${targetNamedIn}. When no target is given, ${match}.`
      : `LANGUAGE: when writing ${scope}, ${match}.`,
    'Never mix languages in one piece of output.',
    SPELLING_RULE,
    POLISH_RULE,
    // The posts customers publish carry no long dashes; every
    // text surface goes through this rule (ai-surfaces.wiring.spec.ts).
    PUNCTUATION_RULE,
    ignoreBrandLanguage &&
      'The language of the brand constraints never decides the output language.',
  ];

  return sentences.filter(Boolean).join(' ');
}

const ENGLISH: Partial<Record<Intl.LDMLPluralRule, string>> = {
  one: 'st',
  two: 'nd',
  few: 'rd',
};

/** 9th, 9. (Polish, German), 9.ª (Spanish, a publicación), 9e (French). */
export const ordinal = (n: number, language: string) => {
  const code = language.toLowerCase().split('-')[0];
  if (code === 'pl' || code === 'de') return `${n}.`;
  if (code === 'es') return `${n}.ª`;
  if (code === 'fr') return n === 1 ? '1er' : `${n}e`;
  const rule = new Intl.PluralRules('en', { type: 'ordinal' }).select(n);
  return `${n}${ENGLISH[rule] || 'th'}`;
};

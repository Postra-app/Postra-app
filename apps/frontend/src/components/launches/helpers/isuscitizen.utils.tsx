import i18next from 'i18next';

export const isUSCitizen = () => {
  const userLanguage = localStorage.getItem('isUS') || ((navigator.language || navigator.languages[0]).startsWith('en-US') ? 'US' : 'GLOBAL');
  return userLanguage === 'US';
};

/**
 * The date and time in the post window, the way the calendar writes it: in
 * Polish "17.12.2026 09:00" (the calendar's dayjs "L"), not "17/12/2026".
 */
export const dateTimeFormat = (language = i18next.resolvedLanguage) =>
  isUSCitizen()
    ? 'MM/DD/YYYY hh:mm A'
    : (language || '').startsWith('pl')
    ? 'DD.MM.YYYY HH:mm'
    : 'DD/MM/YYYY HH:mm';

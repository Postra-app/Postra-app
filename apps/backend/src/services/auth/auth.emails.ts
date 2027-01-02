import {
  currentMarket,
  firstLanguage,
  isLanguage,
  Language,
} from '@gitroom/helpers/market/market';

/**
 * Transactional auth emails in the user's language: the one saved on the
 * account, else the one this browser shows Postra in (the i18next cookie),
 * else the language the market starts in.
 */
export type EmailLang = Language;

export const pickEmailLang = (req?: {
  cookies?: Record<string, string>;
  headers?: Record<string, unknown>;
}): EmailLang => {
  const cookie = req?.cookies?.i18next;
  if (isLanguage(cookie)) {
    return cookie;
  }
  const header = String(req?.headers?.['accept-language'] || '');
  return firstLanguage(
    currentMarket(),
    header.toLowerCase().startsWith('pl') ? 'pl' : 'en'
  );
};

// `requested` is what the request says; a mail sent without one starts from
// the market.
export const accountLang = (
  user: { language?: string | null },
  requested: EmailLang = currentMarket().language
): EmailLang => (isLanguage(user.language) ? user.language : requested);

// A button and the link written out: a mail that is only "click here" reads
// as spam (Yahoo, 18 Oct), and some clients drop the button.
const button = (url: string, label: string) =>
  `<a href="${url}" style="display:inline-block;background:#0a0e1a;color:#ffffff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:6px">${label}</a>`;

const linkLine = (url: string, text: string) =>
  `${text}<br /><a href="${url}" style="word-break:break-all;font-size:12px;line-height:1.4;color:#64748b">${url}</a>`;

// Who sends these mails, in place of the notification-settings line.
export const authEmailFooter: Record<EmailLang, string> = {
  en: 'Postra is operated by B K Company, Suite RA01, 195-197 Wood Street, London E17 3NU.',
  pl: 'Postrę prowadzi B K Company, Suite RA01, 195-197 Wood Street, London E17 3NU.',
};

export const authEmails = {
  // Google or Apple was connected to an account with a password, at its
  // first sign-in with that provider. The person learns of it even when it
  // was not them.
  signInConnected: {
    en: {
      subject: (provider: string) =>
        `${provider} was connected to your Postra account`,
      html: (provider: string, url: string) =>
        `You signed in to Postra with ${provider} for the first time, so ${provider} is now a way to sign in to your account, next to your password.<br /><br />${button(url, 'Open Settings')}<br /><br />${linkLine(url, 'If the button does not work, paste this link into your browser:')}<br /><br />If this was not you, change your password and write to hello@postra.co.uk.`,
    },
    pl: {
      subject: (provider: string) =>
        `${provider} połączono z Twoim kontem w Postrze`,
      html: (provider: string, url: string) =>
        `Po raz pierwszy zalogowałeś się do Postry przez ${provider}, więc ${provider} jest teraz kolejnym sposobem logowania do Twojego konta, obok hasła.<br /><br />${button(url, 'Otwórz Ustawienia')}<br /><br />${linkLine(url, 'Jeśli przycisk nie działa, wklej ten link do przeglądarki:')}<br /><br />Jeśli to nie Ty, zmień hasło i napisz na hello@postra.co.uk.`,
    },
  },
  // The owner connected Google from Settings while signed in. Told anyway: a
  // new way in to an account is news its owner should get even when a
  // session was taken over.
  signInConnectedFromSettings: {
    en: {
      subject: (provider: string) =>
        `${provider} was connected to your Postra account`,
      html: (provider: string, url: string) =>
        `${provider} was connected to your Postra account from Settings, so you can now sign in with ${provider} as well.<br /><br />${button(url, 'Open Settings')}<br /><br />${linkLine(url, 'If the button does not work, paste this link into your browser:')}<br /><br />If this was not you, remove ${provider} in Settings, change your password and write to hello@postra.co.uk.`,
    },
    pl: {
      subject: (provider: string) =>
        `${provider} połączono z Twoim kontem w Postrze`,
      html: (provider: string, url: string) =>
        `${provider} połączono z Twoim kontem w Postrze w Ustawieniach, więc możesz teraz logować się także przez ${provider}.<br /><br />${button(url, 'Otwórz Ustawienia')}<br /><br />${linkLine(url, 'Jeśli przycisk nie działa, wklej ten link do przeglądarki:')}<br /><br />Jeśli to nie Ty, usuń ${provider} w Ustawieniach, zmień hasło i napisz na hello@postra.co.uk.`,
    },
  },
  // An account made with Google or Apple asked for a password from Settings.
  // The link goes to the address, which proves it, and opens the same page
  // as a password reset.
  setPassword: {
    en: {
      subject: 'Set a password for your Postra account',
      html: (url: string) =>
        `You asked to add a password to your Postra account, so you can also sign in with your email address. The link expires in 20 minutes.<br /><br />${button(url, 'Set a password')}<br /><br />${linkLine(url, 'If the button does not work, paste this link into your browser:')}<br /><br />If you did not ask for this, you can ignore this email. Nothing changes.`,
    },
    pl: {
      subject: 'Ustaw hasło do konta w Postrze',
      html: (url: string) =>
        `Poprosiłeś o dodanie hasła do konta w Postrze, żeby logować się także adresem e-mail. Link wygaśnie za 20 minut.<br /><br />${button(url, 'Ustaw hasło')}<br /><br />${linkLine(url, 'Jeśli przycisk nie działa, wklej ten link do przeglądarki:')}<br /><br />Jeśli to nie Ty, zignoruj tę wiadomość. Nic się nie zmieni.`,
    },
  },
  activation: {
    en: {
      subject: 'Confirm your email address for Postra',
      html: (url: string) =>
        `Hi, thanks for signing up to Postra. Please confirm your email address to finish creating your account.<br /><br />${button(url, 'Confirm email address')}<br /><br />${linkLine(url, 'If the button does not work, paste this link into your browser:')}<br /><br />If you did not create a Postra account, you can ignore this email.`,
    },
    pl: {
      subject: 'Potwierdź swój adres e-mail w Postrze',
      html: (url: string) =>
        `Cześć, dziękujemy za rejestrację w Postrze. Potwierdź swój adres e-mail, aby dokończyć zakładanie konta.<br /><br />${button(url, 'Potwierdź adres e-mail')}<br /><br />${linkLine(url, 'Jeśli przycisk nie działa, wklej ten link do przeglądarki:')}<br /><br />Jeśli nie zakładałeś konta w Postrze, zignoruj tę wiadomość.`,
    },
  },
  resetPassword: {
    en: {
      subject: 'Reset your Postra password',
      html: (url: string) =>
        `We received a request to reset the password for your Postra account. The link expires in 20 minutes.<br /><br />${button(url, 'Set a new password')}<br /><br />${linkLine(url, 'If the button does not work, paste this link into your browser:')}<br /><br />If you did not ask to reset your password, you can ignore this email. Your password stays the same.`,
    },
    pl: {
      subject: 'Zresetuj hasło do Postry',
      html: (url: string) =>
        `Otrzymaliśmy prośbę o zresetowanie hasła do Twojego konta w Postrze. Link wygaśnie za 20 minut.<br /><br />${button(url, 'Ustaw nowe hasło')}<br /><br />${linkLine(url, 'Jeśli przycisk nie działa, wklej ten link do przeglądarki:')}<br /><br />Jeśli nie prosiłeś o reset hasła, zignoruj tę wiadomość. Twoje hasło się nie zmieni.`,
    },
  },
  // The second step of deleting an account without its password (Google or
  // Apple accounts, the mobile app). The page the link opens asks once more.
  deleteAccount: {
    en: {
      subject: 'Confirm deleting your Postra account',
      html: (url: string) =>
        `We received a request to delete your Postra account. Deleting it erases your data, connected channels, scheduled posts and media, and cancels a subscription paid on the Postra website. A subscription bought in the App Store is not cancelled: cancel it in Settings on your iPhone. It cannot be undone. The link expires in 1 hour.<br /><br />${button(url, 'Delete my account')}<br /><br />${linkLine(url, 'If the button does not work, paste this link into your browser:')}<br /><br />If you did not ask for this, ignore this email and your account stays as it is. Someone signed in to your account made the request, so sign out of devices you do not recognise.`,
    },
    pl: {
      subject: 'Potwierdź usunięcie konta w Postrze',
      html: (url: string) =>
        `Otrzymaliśmy prośbę o usunięcie Twojego konta w Postrze. Usunięcie kasuje Twoje dane, podłączone kanały, zaplanowane posty i media oraz anuluje subskrypcję opłaconą na stronie Postry. Subskrypcji kupionej w App Store to nie anuluje: anuluj ją w Ustawieniach iPhone’a. Nie da się tego cofnąć. Link wygaśnie za 1 godzinę.<br /><br />${button(url, 'Usuń moje konto')}<br /><br />${linkLine(url, 'Jeśli przycisk nie działa, wklej ten link do przeglądarki:')}<br /><br />Jeśli to nie Ty, zignoruj tę wiadomość, a konto zostanie bez zmian. Prośbę wysłał ktoś zalogowany na Twoje konto, więc wyloguj urządzenia, których nie znasz.`,
    },
  },
};

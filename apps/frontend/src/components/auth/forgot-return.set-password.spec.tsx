/**
 * @jest-environment jsdom
 */
jest.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, text: string) => text,
}));
jest.mock('@gitroom/helpers/utils/custom.fetch', () => ({
  useFetch: () => jest.fn(),
}));

import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'fs';
import { join } from 'path';
import en from '@gitroom/react/translation/locales/en/translation.json';
import pl from '@gitroom/react/translation/locales/pl/translation.json';
import { ForgotReturn } from './forgot-return';

// E2E-11-543: someone who signed up with Google or Apple asks for a password
// in Settings and lands on this page from the mail. Nothing was forgotten,
// so the page does not say "Forgot Password".
describe('the page from the "Set a password" mail', () => {
  it('says what it is for', () => {
    const html = renderToStaticMarkup(<ForgotReturn token="t" firstPassword />);
    expect(html).toContain('Set a password');
    expect(html).toContain('Choose a password so you can also sign in with your email address.');
    expect(html).not.toContain('Forgot Password');
  });

  it('stays a reset page for a reset link', () => {
    const html = renderToStaticMarkup(<ForgotReturn token="t" />);
    expect(html).toContain('Forgot Password');
    expect(html).not.toContain('Set a password');
  });

  it('has its words in both languages', () => {
    for (const locale of [en, pl] as Record<string, string>[]) {
      expect(locale.set_password_title).toBeTruthy();
      expect(locale.set_password_subtitle).toBeTruthy();
    }
  });

  it('is what the route shows for ?set=1', () => {
    const page = readFileSync(join(__dirname, '../../app/(app)/auth/forgot/[token]/page.tsx'), 'utf8');
    expect(page).toMatch(/set\s*===\s*'1'/);
    expect(page).toContain('firstPassword=');
  });
});

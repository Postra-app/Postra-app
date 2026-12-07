/**
 * @jest-environment jsdom
 */
// The sign-up page says what a new account gets: a trial. Its heading was a
// bare "Sign Up", and the company field looked required although the
// workspace can do without a name.
let query = new URLSearchParams();

jest.mock('next/navigation', () => ({
  useSearchParams: () => query,
  useRouter: () => ({ push: jest.fn() }),
}));
jest.mock('@gitroom/react/helpers/variable.context', () => ({
  useVariables: () => ({
    isGeneral: true,
    genericOauth: false,
    disableRegistration: false,
    billingEnabled: true,
  }),
}));
jest.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT:
    () =>
    (_key: string, text: string, values?: Record<string, unknown>) =>
      text.replace(/{{(\w+)}}/g, (_m, name) => String(values?.[name] ?? '')),
}));
jest.mock('@gitroom/helpers/utils/custom.fetch', () => ({ useFetch: () => jest.fn() }));
jest.mock('@gitroom/helpers/utils/use.fire.events', () => ({ useFireEvents: () => jest.fn() }));
jest.mock('react-use-cookie', () => () => ['', jest.fn()]);
jest.mock('@gitroom/frontend/components/auth/providers/google.provider', () => ({
  GoogleProvider: () => <span>Google</span>,
}));
jest.mock('@gitroom/frontend/components/auth/providers/github.provider', () => ({
  GithubProvider: () => <span>GitHub</span>,
}));
jest.mock('@gitroom/frontend/components/auth/providers/oauth.provider', () => ({
  OauthProvider: () => <span>OAuth</span>,
}));

import { render, screen, cleanup } from '@testing-library/react';
import { Register } from './register';
import { TRIAL_DAYS } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';

afterEach(cleanup);

describe('sign-up page heading and company field', () => {
  it('a new account is invited to start the trial', () => {
    query = new URLSearchParams();
    render(<Register />);
    expect(
      screen.getByRole('heading', { level: 1 }).textContent
    ).toBe(`Start your ${TRIAL_DAYS}-day Postra trial`);
  });

  it('an invitation, which comes with a plan, keeps "Sign Up"', () => {
    query = new URLSearchParams('invite');
    render(<Register />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Sign Up');
  });

  it('the company field says it is optional', () => {
    query = new URLSearchParams();
    render(<Register />);
    const company = document.querySelector('input[name="company"]') as HTMLInputElement;
    expect(company.placeholder).toBe('Company (optional)');
  });
});

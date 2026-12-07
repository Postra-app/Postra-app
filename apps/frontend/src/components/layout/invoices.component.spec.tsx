/**
 * @jest-environment jsdom
 */
jest.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, text: string) => text,
}));
jest.mock('@gitroom/react/helpers/variable.context', () => ({
  useVariables: () => ({ billingEnabled: true, isGeneral: true }),
}));
jest.mock('@gitroom/frontend/components/layout/new-modal', () => ({
  useModals: () => ({ openModal: jest.fn() }),
}));
const role = { current: 'ADMIN' };
jest.mock('@gitroom/frontend/components/layout/user.context', () => ({
  useUser: () => ({ role: role.current }),
}));
const invoices: { current: { amount: number }[] | undefined } = { current: undefined };
jest.mock('@gitroom/frontend/components/billing/billing.history.component', () => ({
  BillingHistory: () => null,
  MIN_AMOUNT: 1,
  useInvoices: () => ({ data: invoices.current }),
}));

import { render, screen, cleanup } from '@testing-library/react';
import { InvoicesComponent } from './invoices.component';

afterEach(cleanup);

// The invoices icon on the paywall opened an empty list for a trial that
// ended without a payment (upstream 241cecdad).
describe('the invoices icon on the paywall', () => {
  it('is not there while the list loads, without invoices, or with only the £0 trial one', () => {
    for (const list of [undefined, [], [{ amount: 0 }]]) {
      invoices.current = list;
      render(<InvoicesComponent />);
      expect(screen.queryByTestId('invoices-icon')).toBeNull();
      cleanup();
    }
  });

  it('is there when the organisation was invoiced', () => {
    invoices.current = [{ amount: 0 }, { amount: 1900 }];
    render(<InvoicesComponent />);
    expect(screen.getByTestId('invoices-icon')).toBeTruthy();
  });

  it('is not there for a member who cannot see billing', () => {
    role.current = 'USER';
    invoices.current = [{ amount: 1900 }];
    render(<InvoicesComponent />);
    expect(screen.queryByTestId('invoices-icon')).toBeNull();
    role.current = 'ADMIN';
  });
});

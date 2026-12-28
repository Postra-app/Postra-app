import { readFileSync } from 'fs';
import { join } from 'path';

// Read as source, like the other admin wiring specs (jsdom does not start in
// this repo). A free trial has the plan's subscription row, so the list
// showed a trial exactly like a paid plan. The row now says when the
// organisation is on a trial.
const component = readFileSync(
  join(__dirname, 'admin-subscriptions.component.tsx'),
  'utf8'
);
const controller = readFileSync(
  join(__dirname, '../../../../backend/src/api/routes/admin.controller.ts'),
  'utf8'
);

describe('admin subscriptions: a trial is marked', () => {
  it('the list is read with the trial flag of each organisation', () => {
    expect(controller).toMatch(
      /select: \{ id: true, name: true, paymentId: true, isTrailing: true \}/
    );
  });

  it('a row of an organisation on a trial shows "Trial" next to the plan', () => {
    expect(component).toMatch(
      /sub\.organization\.isTrailing \? \(\s*<span\s+data-testid="subscription-trial"/
    );
    expect(component).toContain("t('admin_trial', 'Trial')");
  });

  it('a cancelled plan shows "Cancelled" next to the plan, and the day it ends', () => {
    expect(component).toMatch(
      /sub\.cancelAt \? \(\s*<span\s+data-testid="subscription-cancelled"/
    );
    expect(component).toContain("t('admin_cancelled', 'Cancelled')");
    expect(component).toContain("t('admin_ends_on', 'Ends on')");
  });
});

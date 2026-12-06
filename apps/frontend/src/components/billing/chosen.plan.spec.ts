/**
 * @jest-environment jsdom
 */
import { planFromParam, readChosenPlan, rememberChosenPlan } from './chosen.plan';

// "Start Pro trial" on the landing page opened the plan screen on Starter,
// and a reload of the plan screen put a chosen Pro back to Starter.
describe('the plan chosen before the plan screen', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState({}, '', '/auth/register');
  });

  it('reads the landing page names', () => {
    expect(planFromParam('starter')).toBe('STANDARD');
    expect(planFromParam('Pro')).toBe('PRO');
    expect(planFromParam('business')).toBe('ULTIMATE');
    expect(planFromParam('team')).toBeUndefined();
    expect(planFromParam(null)).toBeUndefined();
  });

  it('keeps ?plan=pro from the sign-up link for the plan screen', () => {
    window.history.replaceState({}, '', '/auth/register?region=uk&plan=pro');
    expect(readChosenPlan()).toBe('PRO');
    window.history.replaceState({}, '', '/billing');
    expect(readChosenPlan()).toBe('PRO');
  });

  it('keeps a plan picked on the plan screen across a reload', () => {
    expect(readChosenPlan()).toBeUndefined();
    rememberChosenPlan('ULTIMATE');
    expect(readChosenPlan()).toBe('ULTIMATE');
  });

  it('ignores a plan that is not on sale', () => {
    rememberChosenPlan('TEAM');
    window.localStorage.setItem('postra-chosen-plan', 'FREE');
    expect(readChosenPlan()).toBeUndefined();
  });
});

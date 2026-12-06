// The plan a new customer picked before the plan screen: on the landing page
// ("Start Pro trial" links to /auth/register?plan=pro) or on the plan screen
// itself before a reload. Kept in the browser only, until the plan is
// confirmed (forgetChosenPlan in check.payment), so another workspace opened
// later in the same browser starts on the default again.
const KEY = 'postra-chosen-plan';

const PLANS: Record<string, string> = {
  starter: 'STANDARD',
  standard: 'STANDARD',
  pro: 'PRO',
  business: 'ULTIMATE',
  ultimate: 'ULTIMATE',
};

/** The tier a `?plan=` value names, or undefined for anything else. */
export const planFromParam = (value: string | null | undefined) =>
  value ? PLANS[value.trim().toLowerCase()] : undefined;

export const rememberChosenPlan = (tier: string) => {
  try {
    if (Object.values(PLANS).includes(tier)) {
      window.localStorage.setItem(KEY, tier);
    }
  } catch {
    // Storage is off in some private windows: the choice is then not kept.
  }
};

export const readChosenPlan = (): string | undefined => {
  try {
    const fromUrl = planFromParam(
      new URLSearchParams(window.location.search).get('plan')
    );
    if (fromUrl) {
      rememberChosenPlan(fromUrl);
      // Read once: a plan picked on the screen afterwards must win over the
      // link after a reload.
      const url = new URL(window.location.href);
      url.searchParams.delete('plan');
      window.history.replaceState(window.history.state, '', url.toString());
      return fromUrl;
    }
    const stored = window.localStorage.getItem(KEY);
    return stored && Object.values(PLANS).includes(stored) ? stored : undefined;
  } catch {
    return undefined;
  }
};

export const forgetChosenPlan = () => {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // Nothing was kept.
  }
};

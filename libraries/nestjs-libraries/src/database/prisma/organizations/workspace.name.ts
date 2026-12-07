// The name a new workspace gets. The company field of the sign-up is
// optional: without it the workspace is named after the part of the address
// before the @. The name shows in the workspace switcher, in the data export
// and as the customer name in Stripe.
export const WORKSPACE_NAME_MAX = 128;

export function workspaceName(company?: string | null, email?: string | null) {
  const named = (company || '').trim();
  if (named) {
    return named.slice(0, WORKSPACE_NAME_MAX);
  }
  const local = (email || '').split('@')[0].trim();
  return local ? local.slice(0, WORKSPACE_NAME_MAX) : 'My workspace';
}

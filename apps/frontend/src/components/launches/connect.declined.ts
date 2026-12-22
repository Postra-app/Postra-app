/**
 * Did the customer press Cancel at the platform? Then the return page says
 * so in our words: the platform's own description is jargon ("The resource
 * owner or authorization server denied the request", "The user cancelled
 * LinkedIn login").
 *
 * - `access_denied`: OAuth 2.0 (RFC 6749, 4.1.2.1), most platforms.
 * - `user_cancelled_login`, `user_cancelled_authorize`: LinkedIn's own codes
 *   for Cancel on its sign-in page and on its consent page
 *   (learn.microsoft.com/linkedin/shared/authentication/authorization-code-flow).
 * - `denied=<request token>` and no error: X (OAuth 1.0a).
 */
const DECLINE_CODES = [
  'access_denied',
  'user_cancelled_login',
  'user_cancelled_authorize',
];

export const declinedAtPlatform = (params: {
  error?: string;
  denied?: string;
}): boolean => DECLINE_CODES.includes(params?.error || '') || !!params?.denied;

/**
 * A visit to the return address that brings nothing back from a platform:
 * no code, no state, no error. It happens when a browser opens the address
 * again on its own (a tab restored from the background or from history after
 * the answer was already used). There is nothing to finish, and posting the
 * empty answer showed the customer our validator's words ("state should not
 * be null or undefinedstate must be a string...").
 *
 * `onboarding` and `refresh` are ours: they say where the flow started, not
 * what the platform answered.
 */
const OUR_OWN_PARAMS = ['onboarding', 'refresh'];

export const returnedWithNothing = (
  params: Record<string, unknown> | undefined | null
): boolean =>
  Object.keys(params || {}).filter((key) => !OUR_OWN_PARAMS.includes(key))
    .length === 0;

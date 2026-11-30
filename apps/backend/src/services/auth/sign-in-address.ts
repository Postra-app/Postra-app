import { Provider } from '@prisma/client';

/** Who Google or Apple says signed in, as the providers hand it over. */
export type ProviderIdentity = {
  id: string;
  email: string;
  verified: boolean;
  // Google's `hd`: the Google Workspace domain, absent for a personal account.
  hostedDomain?: string;
};

const APPLE_RELAY = '@privaterelay.appleid.com';

/**
 * Whether the provider's word that this person owns the address is enough to
 * sign them in to an account with a password at that address.
 *
 * Google is authoritative for an address only when it ends in @gmail.com, or
 * when it is verified and the account belongs to a Google Workspace domain
 * (`hd`). Anyone can make a Google account on another address, and the
 * address may have changed hands since it was checked, so Google recommends
 * the password there (developers.google.com/identity/gsi/web/guides/
 * verify-google-id-token, "Authenticate with a backend server").
 *
 * Apple only hands over addresses it verified, except for some
 * "Work & School" accounts, which say so with email_verified false. A
 * "Hide My Email" relay address is never the address of a password account.
 */
export const providerOwnsAddress = (
  provider: Provider | string,
  identity: ProviderIdentity
): boolean => {
  const email = identity.email?.toLowerCase().trim();
  if (!identity.verified || !email) {
    return false;
  }
  if (provider === Provider.GOOGLE) {
    return email.endsWith('@gmail.com') || !!identity.hostedDomain;
  }
  if (provider === Provider.APPLE) {
    return !email.endsWith(APPLE_RELAY);
  }
  return false;
};

/** The provider's name as people know it, for messages and mails. */
export const providerLabel = (provider: Provider | string) =>
  provider === Provider.APPLE ? 'Apple' : provider === Provider.GOOGLE ? 'Google' : String(provider);

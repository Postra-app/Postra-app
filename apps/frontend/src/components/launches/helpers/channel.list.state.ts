// The channel list could not be loaded and nothing from an earlier load is
// on screen. The list hook falls back to an empty list, so without this the
// calendar told a customer "No channels yet" while their channels were fine:
// seen for 15 s while the database switched to its standby. Until an answer
// comes the calendar stays on its loading screen (the toast already says the
// server is unavailable) and asks again.
export const channelListNotLoaded = (
  error: unknown,
  integrations: unknown
): boolean =>
  !!error && !(Array.isArray(integrations) && integrations.length > 0);

// SWR gives up after three tries (SwrProvider); the calendar keeps asking
// while it is the page on screen, slowly enough not to add load to a server
// that is in trouble.
export const CHANNEL_LIST_RETRY_MS = 10_000;

// The Postra web apps the extension answers, each with the API it sends the
// refreshed cookies to (upstream 6e0a37db9). A page of another site, or of
// another postra.co.uk subdomain, can neither read the cookies nor have them
// sent to a server of its own. localhost is for local installs: whatever
// runs on the user's own machine is trusted as before.
export const ALLOWED_APPS = [
  {
    origin: /^https?:\/\/localhost(:\d+)?$/,
    backend: /^https?:\/\/localhost(:\d+)?(\/[^?#]*)?$/,
  },
  {
    origin: /^https:\/\/app\.postra\.co\.uk$/,
    backend: /^https:\/\/app\.postra\.co\.uk\/api\/?$/,
  },
];

export type AllowedApp = (typeof ALLOWED_APPS)[number];

export function findApp(origin: string | undefined): AllowedApp | undefined {
  if (!origin) return undefined;
  return ALLOWED_APPS.find((app) => app.origin.test(origin));
}

// The sender of an external message: its origin, never the whole URL (a
// path or query could be written to look like an allowed origin).
export function senderOrigin(sender: {
  origin?: string;
  url?: string;
}): string | undefined {
  if (sender.origin) return sender.origin;
  try {
    return sender.url ? new URL(sender.url).origin : undefined;
  } catch {
    return undefined;
  }
}

export function isBackendAllowed(
  backendUrl: unknown,
  apps: AllowedApp[] = ALLOWED_APPS
): boolean {
  return (
    typeof backendUrl === 'string' &&
    apps.some((app) => app.backend.test(backendUrl))
  );
}

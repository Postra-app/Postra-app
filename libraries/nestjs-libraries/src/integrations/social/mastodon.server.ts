// Mastodon is many servers. A channel on the server Postra has its own keys for
// (mastodon.social) keeps the plain account id; on any other server the id is
// `<account id>@<server>`. Two servers may give the same number to different
// people, and the id alone then says where the channel lives.

export const defaultMastodonUrl = () =>
  process.env.MASTODON_URL || 'https://mastodon.social';

const HOST =
  /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;

// The server in what a person types: `fosstodon.org`,
// `https://fosstodon.org/@name` or `@name@fosstodon.org`. Null when it is not
// the public name of a server: an IP address, a port, a name without a dot, or
// not one piece of text (`?externalUrl=a&externalUrl=b` arrives as a list).
export function mastodonServer(typed: unknown): string | null {
  if (typeof typed !== 'string') {
    return null;
  }
  const text = typed.trim();
  const address = /^https?:\/\//i.test(text)
    ? text
    : `https://${text.slice(text.lastIndexOf('@') + 1)}`;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (url.port || url.username || url.password) {
    return null;
  }
  return HOST.test(url.hostname) ? url.hostname : null;
}

export const isDefaultMastodon = (server: string) =>
  new URL(defaultMastodonUrl()).hostname === server;

// The address of the server a channel lives on, from its account id.
// Reconnecting takes that id from the address of the page, so it may be a list.
export function mastodonUrlOf(accountId: unknown): string {
  if (typeof accountId !== 'string') {
    return defaultMastodonUrl();
  }
  const at = accountId.lastIndexOf('@');
  const server = at > 0 ? mastodonServer(accountId.slice(at + 1)) : null;
  return server ? `https://${server}` : defaultMastodonUrl();
}

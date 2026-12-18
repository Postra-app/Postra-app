import { splitText } from '@gitroom/helpers/utils/split.text';
import { providerTextLength } from '@gitroom/helpers/utils/count.length';
import { platformName } from '@gitroom/helpers/utils/platform.name';
import { aiPlainText, aiTextToHtml } from '@gitroom/frontend/components/new-launch/ai-text.utils';
import { ComposerValue } from '@gitroom/frontend/components/new-launch/composer-chat.utils';

// Channels where the posts after the first are a thread by the same author,
// rather than comments under the post.
const THREAD_CHANNELS = ['x', 'threads', 'bluesky', 'mastodon'];
export const isThreadChannel = (identifier?: string) =>
  THREAD_CHANNELS.includes(identifier || '');

/** What a channel is called in the hint: its platform, and the account's own
 *  name too when the post goes to two accounts of the same platform. */
export const threadChannelLabel = (
  channel: { name: string; identifier: string },
  channels: { identifier: string }[]
): string => {
  const platform = platformName(channel.identifier);
  const same = channels.filter((item) => item.identifier === channel.identifier);
  return same.length > 1 ? `${platform} (${channel.name})` : platform;
};

const TRAILING_TAGS = /(?:^|\s)(#[^\s#]+(?:\s+#[^\s#]+)*)\s*$/;

/** The text and the hashtags it ends with. */
export const trailingHashtags = (text: string): { body: string; tags: string } => {
  const match = text.match(TRAILING_TAGS);
  const body = match ? text.slice(0, match.index).trim() : '';
  return match && body ? { body, tags: match[1].trim() } : { body: text.trim(), tags: '' };
};

// The server cuts by plain length; the platform counts its own way (an emoji
// is 2 on X, a link 23), so a part can still be over. Cut it shorter until it
// is not.
const fit = (text: string, identifier: string, limit: number): string[] => {
  const size = providerTextLength(identifier, text);
  if (size <= limit || text.length < 2) return [text];
  const max = Math.min(text.length - 1, Math.floor((text.length * limit) / size));
  return splitText(text, Math.max(1, max)).flatMap((part) => fit(part, identifier, limit));
};

/** The thread for one channel: every part within its limit, the hashtags the
 *  post ended with on the first part. */
export const threadParts = (
  parts: string[],
  tags: string,
  identifier: string,
  limit: number
): string[] => {
  const [first, ...rest] = parts.flatMap((part) => fit(part.trim(), identifier, limit)).filter(Boolean);
  if (!tags || !first) return [first, ...rest].filter(Boolean);
  const room = limit - providerTextLength(identifier, `\n\n${tags}`);
  // More hashtags than fit beside any text: they stay where they were, last.
  if (room < limit / 3) return [first, ...rest, ...fit(tags, identifier, limit)];
  const [head, ...moved] = fit(first, identifier, room);
  const next = [moved.join(' '), rest[0]].filter(Boolean).join(' ');
  const joins = moved.length > 0 && providerTextLength(identifier, next) <= limit;
  return [
    `${head}\n\n${tags}`,
    ...(joins ? [next, ...rest.slice(1)] : [...moved, ...rest]),
  ];
};

/** The channel's posts with one of them replaced by its thread. The pictures
 *  and the delay stay with the first part. */
export const withThread = (
  values: ComposerValue[],
  index: number,
  parts: string[],
  makeId: () => string
): ComposerValue[] => [
  ...values.slice(0, index),
  { ...values[index], content: aiTextToHtml(parts[0]) },
  ...parts.slice(1).map((part) => ({
    id: makeId(),
    content: aiTextToHtml(part),
    delay: 0,
    media: [] as ComposerValue['media'],
  })),
  ...values.slice(index + 1),
];

export const plainPost = (value?: ComposerValue) => aiPlainText(value?.content ?? '');

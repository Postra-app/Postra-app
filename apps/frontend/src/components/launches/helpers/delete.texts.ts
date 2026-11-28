import type { TFunction } from 'i18next';
import { platformName } from '@gitroom/helpers/utils/platform.name';

// Deleting in Postra never deletes anything on the platform: a channel's or a
// post's rows leave the Postra calendar, and what was published stays where
// it is. The questions say so in words, naming the platform, so nobody reads
// "delete" as "delete from Threads".
type T = TFunction<string, any>;

export const deleteChannelQuestion = (t: T, identifier?: string) =>
  t(
    'delete_channel_postra_only',
    'Delete this channel from Postra? Its posts are removed from your Postra calendar, scheduled and past, and scheduled ones will not go out. Nothing is deleted on {{platform}}: posts already published stay there. This cannot be undone.',
    { platform: platformName(identifier || '') || t('the_platform', 'the platform') }
  );

export const deletePostQuestion = (
  t: T,
  post: { state?: string | null; identifier?: string }
) =>
  post.state === 'PUBLISHED'
    ? t(
        'delete_published_post_postra_only',
        'Delete this post from your Postra calendar? It stays on {{platform}}: to remove it there, delete it in {{platform}}.',
        { platform: platformName(post.identifier || '') || t('the_platform', 'the platform') }
      )
    : t(
        'delete_post_postra_only',
        'Delete this post from your Postra calendar? It will not be published.'
      );

export const deleteFromAllChannelsNote = (t: T) =>
  t(
    'delete_post_channels_postra_only',
    'It is removed from your Postra calendar only: posts already published stay on their platforms.'
  );

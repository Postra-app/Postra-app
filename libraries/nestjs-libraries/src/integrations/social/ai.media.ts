import { hasExtension } from '@gitroom/helpers/utils/has.extension';
import { PostDetails } from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';

/**
 * Does this post carry media that came out of a generative model?
 *
 * YouTube (status.containsSyntheticMedia) and TikTok (post_info.is_aigc) both
 * require the uploader to declare it. Their own detection reads the C2PA
 * marker the model embeds — which every render path we have strips — so the
 * declaration has to come from what we recorded when the file was created.
 *
 * Under-declaring is a policy violation; over-declaring is not. When the user
 * has ticked the platform's own "made with AI" switch, that stands on its own.
 */
export const hasAiGeneratedMedia = (post: PostDetails): boolean =>
  (post?.media ?? []).some((media) => !!media?.aiGenerated);

/**
 * Facebook, Instagram and Threads. Meta requires the label on realistic video
 * made with AI and shows unlabelled posts to fewer people, so a video from a
 * model is always declared. A picture is the author's call: the label is public
 * and Instagram does not take it back once the post is out.
 */
export const needsMetaAiLabel = (post: PostDetails<any>): boolean =>
  post?.settings?.made_with_ai === true ||
  (post?.media ?? []).some(
    (media) => !!media?.aiGenerated && hasExtension(media.path, 'mp4')
  );

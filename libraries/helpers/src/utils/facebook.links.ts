import { urlRegex } from '@gitroom/helpers/utils/strip.links';

// Facebook lets some Pages publish 8 posts, reels and comments with a link a
// month, unless they pay for Meta One. What counts is on Facebook's own page,
// read on 29 December 2026: https://www.facebook.com/help/1929252614431792
export const FACEBOOK_FREE_LINK_POSTS = 8;

// "Links to Meta technologies" do not count.
const META =
  /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)*(?:facebook\.com|fb\.com|fb\.me|fb\.watch|messenger\.com|m\.me|instagram\.com|instagr\.am|threads\.net|threads\.com|whatsapp\.com|wa\.me|meta\.com)(?![a-z0-9.-]*[a-z0-9])/i;

export const hasCountedLink = (text?: string | null) =>
  (text?.match(urlRegex()) || []).some((link) => !META.test(link));

export interface FacebookPart {
  id: string;
  parentPostId: string | null;
  content: string;
  settings?: string | null;
}

const settingsOf = (part: FacebookPart) => {
  try {
    return JSON.parse(part.settings || '{}') || {};
  } catch {
    return {};
  }
};

/**
 * How many of these posts use up the Page's links: one for a post with a link,
 * whatever its comments hold, and one for each comment with a link under a
 * post without one. Stories carry no text.
 */
export const countFacebookLinks = (parts: FacebookPart[]) => {
  const parents = parts.filter((p) => !p.parentPostId);
  const byId = new Map(parts.map((p) => [p.id, p]));
  const rootOf = (part: FacebookPart) => {
    let at = part;
    for (let i = 0; at.parentPostId && i < parts.length; i++) {
      const above = byId.get(at.parentPostId);
      if (!above) break;
      at = above;
    }
    return at.id;
  };
  return parents.reduce((total, post) => {
    const settings = settingsOf(post);
    if (settings.post_type === 'story') return total;
    if (hasCountedLink(post.content) || hasCountedLink(settings.url)) {
      return total + 1;
    }
    return (
      total +
      parts.filter(
        (p) =>
          p.parentPostId && rootOf(p) === post.id && hasCountedLink(p.content)
      ).length
    );
  }, 0);
};

// Static content for the in-app Help page. Steps/gotchas/descriptions are
// filled in per channel and per tab as we write them — an empty array/string
// renders as a "coming soon" placeholder, so the page structure can ship first.
// The plan numbers in the answers below come from the plans themselves: typed
// in by hand, Help said "3, 6 or 12" channels while Business has 15.
import {
  pricing,
  TRIAL_CHANNEL_CAP,
  TRIAL_LIMITS,
  TRIAL_DAYS,
  TRIAL_AI_ACTIONS_PER_DAY,
  TRIAL_AGENT_MESSAGES,
  TRIAL_AI_IMAGES,
  TRIAL_VIDEO_CLIPS,
} from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';

export type ChannelConnectType = 'oauth' | 'credentials' | 'bot';

export interface ChannelGuide {
  /** Matches /icons/platforms/<identifier>.png and the backend provider id. */
  identifier: string;
  name: string;
  connectType: ChannelConnectType;
  steps: string[];
  gotchas: string[];
  /** What the channel offers in the post composer (settings tab, limits, threads/first comment). */
  composer?: string[];
}

export interface AppTabGuide {
  id: string;
  name: string;
  description: string;
}

export interface SettingsSectionGuide {
  name: string;
  availability: string;
  description: string;
}

export interface FaqItem {
  question: string;
  answer: string;
}

// Channels with a non-standard connect flow (bot dialog, credentials form)
// come first — they generate the most confusion.
const CHANNEL_SOURCE: ChannelGuide[] = [
  {
    identifier: 'telegram',
    name: 'Telegram',
    connectType: 'bot',
    steps: [
      "Postra publishes to a Telegram channel or group, not to your personal account. If you don't have one yet, create it inside your existing Telegram app: tap the pencil (new message) icon and choose \"New Channel\" - no new account or phone number needed, and it can be private.",
      'In Postra, click "Add Channel" and pick Telegram - a dialog shows our bot name and a one-time /connect code.',
      'In Telegram, open your channel, tap its name at the top, then Administrators → Add Admin (on desktop: ⋮ → Manage Channel → Administrators). Search for the bot by the name shown in the dialog and add it with the "Post Messages" permission ("Delete Messages" too, so it can clean up the connect code).',
      'Copy the /connect code from the dialog and send it as a post in that channel or group - not in a private chat with the bot.',
      'Go back to Postra - the channel is detected automatically within a few seconds and appears in your channel list.',
      'From now on, Telegram is just another channel in the composer: tick it when creating a post and the bot publishes the post to your channel. Nothing is posted unless you select it.',
    ],
    gotchas: [
      'Bots can only be added to a channel as administrators - if you can\'t add it as a member, that\'s expected; use Administrators → Add Admin.',
      "The bot must have the \"Post Messages\" admin permission - without it the connect code isn't detected and publishing fails.",
      "Send the /connect message in the channel or group you're connecting, not in a private chat with the bot.",
      'Posts are published by the bot, so keep it in the channel - removing it stops publishing.',
      'Media size limits (set by Telegram): images up to 10 MB, videos up to 50 MB. Larger files fail with a size error on the post.',
      'Character limit: 4,096. With media attached, up to 1,024 characters go out as the media caption; longer text is sent as a separate message right after the media.',
    ],
    composer: [
      'No extra settings tab - Telegram needs no per-post options.',
      'First comments: click "Add comment" to attach messages published right under the post. You can add several, and each has a Delay option (1 min - 2 h presets or a custom gap after the previous one).',
    ],
  },
  {
    identifier: 'bluesky',
    name: 'Bluesky',
    connectType: 'credentials',
    steps: [
      'In Bluesky, open Settings → Privacy and Security → App Passwords and create a new app password.',
      'In Postra, click "Add Channel" and pick Bluesky - a form appears with three fields: Service, Identifier and Password.',
      'Service: leave https://bsky.social as it is (change it only if you run your own Bluesky server).',
      'Identifier: your full Bluesky handle, e.g. yourname.bsky.social (or your custom domain if you use one).',
      'Password: paste the app password you created in step 1 (format xxxx-xxxx-xxxx-xxxx) and click Connect.',
    ],
    gotchas: [
      'Use an app password, not your main Bluesky password - app passwords can be revoked any time without changing your login.',
      'Enter the full handle, including .bsky.social (or your custom domain).',
    ],
    composer: [
      'Character limit: 300. For longer content click "Add post in a thread" to build a thread - each follow-up post can have its own Delay (1 min - 2 h or a custom gap after the previous one).',
      'Media: up to 4 images or 1 video per post.',
    ],
  },
  {
    identifier: 'mastodon',
    name: 'Mastodon',
    connectType: 'oauth',
    steps: [
      'Click "Add Channel" and pick Mastodon.',
      'Type the server your account is on. It is the last part of your Mastodon name: for @anna@fosstodon.org, type fosstodon.org. mastodon.social is already filled in.',
      'Sign in to Mastodon and approve the requested permissions.',
    ],
    gotchas: [
      'Posts are limited to 500 characters (the standard Mastodon limit).',
      'Most Mastodon servers work. If yours does not connect, email us and we will help.',
    ],
    composer: [
      'Settings: who can see the post - Public (default), Unlisted or Followers only. Replies follow the same choice.',
      'Character limit: 500. For longer content click "Add post in a thread" to build a thread - each follow-up post can have its own Delay (1 min - 2 h or a custom gap).',
    ],
  },
  {
    identifier: 'discord',
    name: 'Discord',
    connectType: 'oauth',
    steps: [
      'Postra publishes to a Discord server you manage, not to a personal account. If you don\'t have one, create a server in the Discord app first - you need to be its admin.',
      'In Postra, click "Add Channel" and pick Discord.',
      'You are redirected to Discord - choose the server to add the Postra bot to (you must have the "Manage Server" permission), keep the requested permissions ticked, and authorise.',
      'Back in Postra the server appears in your channel list. Open the post composer, and in the Discord settings tab pick which channel of that server the post should go to.',
      'From now on Discord is just another channel: tick it when creating a post and the bot publishes to the channel you selected. Nothing is posted unless you select it.',
    ],
    gotchas: [
      'You must be an admin of the Discord server (Manage Server permission) to add the bot during authorisation.',
      'The bot needs permission to post in the target channel - if a post fails, check the bot\'s role can View Channel and Send Messages there.',
      'Always pick a channel in the Discord settings tab before publishing - without one there is nowhere to post.',
      'Keep the bot on the server - removing it stops publishing.',
      'Media size limit is set by Discord and depends on the server\'s Boost level: 10 MB with no Boost, 50 MB at Boost Level 2, 100 MB at Level 3. A larger file (typically a video) fails with a size error - use a smaller file or boost the server.',
    ],
    composer: [
      'Settings tab: choose which channel of the connected server to publish to (required).',
      'Character limit: 1,980.',
      'Media size limit: 10 MB per file on a server with no Boost (higher with server Boosts). Large videos may not fit.',
      'First comments: click "Add comment" - they are posted in a thread opened under your post; each can have its own Delay (1 min - 2 h or a custom gap).',
    ],
  },
  {
    identifier: 'facebook',
    name: 'Facebook',
    connectType: 'oauth',
    steps: [
      'Postra publishes to a Facebook Page, not to a personal profile - Meta removed API publishing to personal timelines in 2018, so no tool can do it. If you don\'t have a Page yet, create one first (free, about two minutes); Facebook can also convert an existing profile into a Page and bring your followers across.',
      'Click "Add Channel" and pick Facebook.',
      'Log in with the Facebook account that manages your Page and approve all requested permissions. When Facebook asks which Pages to use, tick every Page you may want to publish to.',
      'Choose the Page you want to publish to.',
    ],
    gotchas: [
      'The list shows Pages only - your personal profile is never there, and a single entry means everything worked. Facebook shows the profile and the Page side by side in its own account switcher, which is why people expect two.',
      'You need Facebook access with full control of the Page. With partial access the channel still connects, but publishing fails later.',
      'A Page you skipped in the Facebook permission dialog usually will not appear. Reconnect and tick all of them.',
      "Don't untick any permissions during login - missing permissions break publishing later.",
    ],
    composer: [
      'Post Type: Post or Story (a Story needs at least one image or video).',
      'Embedded URL: attach a link preview to a text-only post.',
      'First comments: supported. Meta approved the permission in September 2026, so any Page you connect from now on gets the "Add comment" button. A Page connected before that keeps the permissions it was granted at the time - reconnect it once and the button appears.',
      "Character limit: 63,206 - effectively you won't hit it.",
      'Made with AI: adds Meta\'s "AI info" label to the post or Story. Tick it when the content was made with AI. Postra never adds it for you. On a normal post the label appears shortly after the post goes live.',
      "Links: Facebook may limit a Page to 8 posts, reels and comments with a link a month. The limit is set by Facebook, not by Postra, it starts again on the first of each month, and not every Page has it. Past it, people might not be able to click the link. Posts without a link have no limit.",
      "To save your links: links to Facebook, Instagram, WhatsApp and Threads don't count, and neither do more links in the comments of a post that already has one. You can also put your website in your Page's details and keep links for the posts that need them most. Only Facebook can raise the limit, with a Meta One plan you buy from Meta.",
    ],
  },
  {
    identifier: 'instagram',
    name: 'Instagram (with Facebook Page)',
    connectType: 'oauth',
    steps: [
      'Which Instagram? Postra connects Instagram two ways. Pick "Instagram (with Facebook Page)" when your Instagram account is linked to a Facebook Page, for example because you also post to that Page. Pick "Instagram (no Facebook Page)" when it is not: you sign in to Instagram itself and need no Page at all (see that section below). Both publish the same posts with the same options; connect each Instagram account one way only.',
      'Set Instagram up on Meta\'s side FIRST - before you touch Postra. Skip this and the account list in the last step comes up empty, because Meta simply does not show us the account.',
      'Make it professional: in the Instagram app open Settings → Account type and tools → Switch to professional account, and pick Business (Creator works too). (Wording shifts slightly between app versions.)',
      'Link it to your Facebook Page: still in Instagram, Edit profile → Page → choose the Page you publish as. You can do the same from the other side: Facebook → your Page → Settings → Linked accounts → Instagram → Connect account. This link is what makes the account visible to Postra - or to any other scheduling tool.',
      'Only now, in Postra: click "Add Channel", pick "Instagram (with Facebook Page)" and log in with the Facebook account that manages that Page. Tick every Page in the Facebook dialog - a Page you skip there stays invisible to us.',
      'Choose the Instagram account.',
    ],
    gotchas: [
      'Personal Instagram accounts won\'t appear - switch to Business/Creator in the Instagram app (Settings → Account type) and link a Facebook Page first.',
      'No Facebook Page at all? You don\'t need to create one: connect the account with "Instagram (no Facebook Page)" instead.',
      'Linking your Page to Instagram (what publishing needs) is not the same thing as joining your personal Facebook profile and Instagram in Accounts Center (shared login, cross-posting - a convenience Meta offers you). If Meta prompted you into the second one during connect and you would rather keep them apart, undo it in Instagram → Settings → Accounts Center → Accounts → Remove. Publishing keeps working as long as the Page link from step 3 stays.',
      'An empty account list almost always means step 2 or step 3 above is missing, not that the connect failed. Finish them in the Instagram app, then connect again.',
      'Linking is done inside Instagram and Facebook, never by Postra: no app can connect your accounts, move them between logins or remove them. If something changed there, it was a dialog Meta showed you - Instagram → Settings → Accounts Center shows what is linked and lets you undo it.',
      'If the account list comes up empty, the connect attempt leaves an unfinished channel marked with a red badge. Remove it from the dialog (or from the channel menu) and connect again once the account is Business/Creator and linked to the Page.',
      'An account you already connected with "Instagram (no Facebook Page)" can\'t be added again this way - Postra refuses it, so your posts never go out twice. Keep the channel you have, or remove it first to switch.',
      "Feed images are automatically cropped to Instagram's allowed aspect ratios.",
    ],
    composer: [
      'Post Type: Post / Reel (a video is published as a Reel) or Story. A Story with several photos or videos goes out as separate Stories, one after another.',
      "Collaborators: invite up to 3 public accounts to co-author (not available for Stories).",
      'Trial Reel: show a Reel to non-followers first, with manual or performance-based graduation to everyone. Instagram offers it only to public accounts with at least 200 followers, so on smaller accounts the option is greyed out.',
      'First comments: click "Add comment" to publish a text comment under the post right after it goes live, each with its own Delay. It is decided per channel from what Meta granted when you connected - if the button is missing, reconnect the channel.',
      'Media is required; carousels take up to 20 items. Caption limit: 2,200 characters.',
      'Made with AI: adds Meta\'s "AI info" label to the post, Reel or Story. Tick it when the content was made with AI. Postra never adds it for you.',
      'Paid partnership: adds the "Paid partnership" label, for posts a brand pays you for. Branded content must be turned on in your Instagram app.',
    ],
  },
  {
    identifier: 'instagram-standalone',
    name: 'Instagram (no Facebook Page)',
    connectType: 'oauth',
    steps: [
      'Use this when your Instagram account is not linked to a Facebook Page. You sign in to Instagram itself, so there is no Page to create or link. (Linked to a Page already? Either way works - see "Instagram (with Facebook Page)" above.)',
      'Make it professional: in the Instagram app open Settings → Account type and tools → Switch to professional account, and pick Business or Creator. (Wording shifts slightly between app versions.)',
      'In Postra: click "Add Channel" and pick "Instagram (no Facebook Page)".',
      'Sign in on instagram.com with that account and allow every permission Meta asks for. You are brought back to Postra and the channel is ready - there is no account list to choose from.',
    ],
    gotchas: [
      'Personal Instagram accounts can\'t be connected - Meta lets apps publish only to professional accounts. Switching is free and keeps your followers and posts.',
      'If you are signed in to Instagram in this browser with a different account, that one gets connected. Log out on instagram.com first, or switch accounts on Instagram\'s sign-in screen.',
      "Don't untick any permissions on Instagram's screen - publishing, comments and analytics each need theirs.",
      'An account you already connected with "Instagram (with Facebook Page)" can\'t be added again this way - Postra refuses it, so your posts never go out twice. Keep the channel you have, or remove it first to switch.',
      'Instagram asks Postra to renew access every 60 days; Postra does that by itself. If Instagram ever refuses (you changed the password or removed Postra in Instagram\'s settings), the channel asks you to reconnect.',
      "Feed images are automatically cropped to Instagram's allowed aspect ratios.",
      "Instagram may ask you to confirm it's you. If you don't come back to Postra after that, open Postra and tap Instagram again.",
    ],
    composer: [
      'The same options as Instagram with a Facebook Page: Post / Reel (a video is published as a Reel) or Story, Collaborators, Trial Reel, Made with AI.',
      'First comments: click "Add comment" to publish a text comment under the post right after it goes live, each with its own Delay.',
      'Media is required; carousels take up to 20 items. Caption limit: 2,200 characters.',
      'The Paid partnership label is the one exception: Meta offers it only on accounts connected with "Instagram (with Facebook Page)".',
    ],
  },
  {
    identifier: 'threads',
    name: 'Threads',
    connectType: 'oauth',
    steps: [
      'Click "Add Channel", pick Threads and sign in with your Instagram credentials.',
      'Approve the requested permissions.',
    ],
    gotchas: [
      'Threads connects separately from Instagram - connect both if you post to both.',
    ],
    composer: [
      'Character limit: 500. Click "Add post in a thread" to build a thread - each follow-up post can have its own Delay (1 min - 2 h or a custom gap).',
      'Settings tab: optional "thread finisher" - a closing post appended at the end of a thread.',
      'Made with AI: adds Meta\'s "AI info" label to the post. Tick it when the content was made with AI. Postra never adds it for you.',
    ],
  },
  {
    identifier: 'x',
    name: 'X (Twitter)',
    connectType: 'oauth',
    steps: [
      'Click "Add Channel", pick X and authorize Postra.',
    ],
    gotchas: [
      'X rejects two identical posts in a row - vary the text when reposting.',
    ],
    composer: [
      'Who can reply: Everyone, accounts you follow, mentioned accounts, subscribers or verified accounts.',
      'Post to a community: paste the community URL.',
      '"Made with AI" and "Paid partnership" flags.',
      'Click "Add post in a thread" to build a thread; each follow-up post can have its own Delay (1 min - 2 h or a custom gap). Optional thread finisher.',
      'Character limit: 280 (4,000 if your X account has Premium).',
    ],
  },
  {
    identifier: 'linkedin',
    name: 'LinkedIn',
    connectType: 'oauth',
    steps: [
      'This channel is your personal profile - posts are published under your own name. To post as a company, connect a LinkedIn Page channel.',
      'Click "Add Channel", pick LinkedIn and sign in.',
      'Approve the requested permissions.',
    ],
    gotchas: [
      'Personal profile and company page are two separate channels in Postra: LinkedIn for your profile, LinkedIn Page for a company page.',
    ],
    composer: [
      '"Post as images carousel": turns 2+ attached images into a carousel document (you name the slide deck).',
      'First comments: click "Add comment" - text, with one photo if you like. You can add several, each with its own Delay (1 min - 2 h or a custom gap).',
      'Character limit: 3,000.',
    ],
  },
  {
    identifier: 'linkedin-page',
    name: 'LinkedIn Page',
    connectType: 'oauth',
    steps: [
      'This channel is a company (business) page - posts are published as the company, not under your name.',
      'Click "Add Channel", pick LinkedIn Page and sign in with the personal account that administers the page.',
      'After approving, choose the company page you want to publish to from the list.',
    ],
    gotchas: [
      "You need to be an administrator of the company page - if the list is empty, ask the page owner to make you an admin on LinkedIn.",
    ],
    composer: [
      'Same options as LinkedIn: images carousel, first comments (text, with one photo if you like, several allowed, each with its own Delay), 3,000-character limit.',
    ],
  },
  {
    identifier: 'youtube',
    name: 'YouTube',
    connectType: 'oauth',
    steps: [
      'Click "Add Channel", pick YouTube, choose your Google account and approve access.',
      'If your Google account has more than one YouTube channel, pick the one to connect from the list.',
    ],
    gotchas: [
      'The Google account needs an existing YouTube channel.',
      'YouTube accepts video posts only.',
    ],
    composer: [
      'Title (required), visibility (Public / Private / Unlisted), "Made for kids" and "Made with AI" flags and tags.',
      'Exactly one video per post; the post text becomes the video description (limit 5,000 characters).',
      'First comment: text only, up to 10,000 characters. If "Add comment" does not show for your YouTube channel, reconnect the channel once so Google gives Postra the permission.',
    ],
  },
  {
    identifier: 'tiktok',
    name: 'TikTok',
    connectType: 'oauth',
    steps: [
      'Click "Add Channel", pick TikTok, log in and approve access.',
    ],
    gotchas: [
      "TikTok is video-first - publishing can take a moment to process on TikTok's side.",
    ],
    composer: [
      'Privacy level: who can see the video (the options come from your TikTok account).',
      'Content posting method: publish directly, or upload to your TikTok drafts ("Upload without posting").',
      'Allow comments / Duet / Stitch toggles (greyed out if your TikTok settings disallow them).',
      '"Video made with AI" flag and branded-content disclosure (your brand / paid partnership).',
      'Photo posts additionally get a title and optional auto-added music.',
      'Caption limit: 2,000 characters.',
      'First comment: turn it on once for the channel. Open the channel menu, choose "Enable first comment" and approve it in TikTok with the same account. Then the composer shows "Add comment" for that channel.',
      'A TikTok comment is text only, up to 1,200 characters, and is added once TikTok has made the post public. A post seen only by you or your followers, or sent to your TikTok drafts, gets no comment.',
      'Analytics shows your followers, total likes and videos, and the views, likes, comments and shares of your 20 latest videos. If the TikTok page in Analytics has no numbers, reconnect the channel once so TikTok gives Postra the new permission.',
    ],
  },
  {
    identifier: 'pinterest',
    name: 'Pinterest',
    connectType: 'oauth',
    steps: [
      'Click "Add Channel", pick Pinterest, log in and approve access.',
    ],
    gotchas: [
      'Pinterest only lets apps use boards on Business accounts. A personal account is refused when you connect: switch to a free Business account in Pinterest settings, then connect again.',
      'Every Pin goes to a board, so the account needs at least one board (create it on Pinterest first).',
      'Pinterest needs a picture: a Pin without media cannot be published.',
    ],
    composer: [
      'Board (required), title (up to 100 characters) and an optional destination link.',
      'Up to 5 images, or one video with a cover image as the second file.',
      'Description limit: 500 characters.',
      'First comments and threads are not available on Pinterest.',
    ],
  },
  {
    identifier: 'gmb',
    name: 'Google Business Profile',
    connectType: 'oauth',
    steps: [
      'Click "Add Channel", pick Google Business Profile, sign in with the Google account that manages your business profile and allow access.',
      'Choose the business location to post to. Each location is a channel of its own.',
    ],
    gotchas: [
      'The business must be verified on Google. Locations your Google account does not manage are not listed.',
      'Google checks every post. A post it refuses under its content policy shows as failed in Postra.',
      'Google Business Profile is on Pro and Business.',
    ],
    composer: [
      'Post type: update, event (title, start and end date, optional times) or offer (optional coupon code, redeem link and terms).',
      'Optional button: Book, Order online, Shop, Learn more or Sign up with a link, or Call, which rings the number on your business profile.',
      'One photo per post.',
      'Text limit: 1,500 characters.',
      'First comments and threads are not available on Google Business Profile.',
    ],
  },
  {
    identifier: 'slack',
    name: 'Slack',
    connectType: 'oauth',
    steps: [
      'Click "Add Channel", pick Slack, choose your workspace at the top right of the Slack page and click "Allow".',
      'Back in Postra the workspace appears in your channel list. In the post composer, pick the Slack channel in the Slack settings tab.',
    ],
    gotchas: [
      'You may need to be a Slack admin, or ask one, to add apps to the workspace.',
      'Postra lists the public channels of your workspace. Private channels are not offered: their names stay with the people in them.',
      'Each Slack workspace is one channel in Postra; you pick the Slack channel per post.',
    ],
    composer: [
      'Settings tab: the Slack channel to post in (required).',
      'Message limit: 3,000 characters, with images shown under the text.',
      '"Add comment" adds replies in the message thread; you can add several.',
    ],
  },
  {
    identifier: 'wordpress',
    name: 'WordPress',
    connectType: 'credentials',
    steps: [
      'In your WordPress admin open Users → Profile, scroll to Application Passwords, type a name (for example "Postra") and click "Add Application Password". Copy the password it shows: WordPress shows it only once.',
      'In Postra, click "Add Channel" and pick WordPress - a form appears with three fields: Domain URL, Username and Password.',
      'Domain URL: the address of your site, e.g. https://www.yourblog.co.uk.',
      'Username: your WordPress username (the one you log in with, not your display name).',
      'Password: paste the application password from step 1 and click Connect.',
    ],
    gotchas: [
      'Use an application password, not your normal WordPress password. You can revoke it any time under Users → Profile without changing your login.',
      'The site must be public and on HTTPS, and the user needs a role that can publish posts (Author, Editor or Administrator).',
      'If you revoke or replace the application password, Postra asks you to reconnect the channel: connect it again with a new one.',
      'Some security plugins and hosts switch off the WordPress REST API or application passwords. If connecting fails, check those settings first.',
    ],
    composer: [
      'Settings tab: a title (required) and the type of content to publish (for example Posts or Pages).',
      'Optional featured image: it is uploaded to your Media Library and set on the post. Pictures and videos attached to the post are uploaded there too and follow the text.',
      'The post is published straight away on your site, and Postra keeps the link to it.',
    ],
  },
  {
    identifier: 'devto',
    name: 'Dev.to',
    connectType: 'credentials',
    steps: [
      'On dev.to, open Settings → Extensions and scroll to "DEV Community API Keys". Type a description (for example "Postra"), click "Generate API Key" and copy the key.',
      'In Postra, click "Add Channel" and pick Dev.to - a form appears with one field: API Key.',
      'Paste the key and click Connect.',
    ],
    gotchas: [
      'The key gives access to your DEV account, so treat it like a password. You can revoke it any time on dev.to under Settings → Extensions; posts to Dev.to then fail until you connect the channel again with a new key.',
      'The article goes out as published, not as a draft on dev.to. Deleting the post in Postra later does not remove it from dev.to: delete the article there.',
      'Dev.to is on Pro and Business.',
    ],
    composer: [
      'Settings tab: a title (required).',
      'The text of the post is the body of the article, in Markdown, up to 100,000 characters. Headings, bold text, lists and links are kept.',
      'Up to 4 tags, chosen from the tags on DEV.',
      'Optional cover picture. Pictures attached to the post are added below the text of the article; a video goes as a link, because DEV takes no video uploads.',
      'Optional canonical link: the address of the original, when the article was first published somewhere else.',
      'If you already have an article published under an organisation on DEV, you can pick that organisation in the Settings tab.',
      'One post is one article: first comments and threads are not available on Dev.to.',
    ],
  },
];

const TAB_SOURCE: AppTabGuide[] = [
  {
    id: 'calendar',
    name: 'Calendar',
    description:
      'Your posting hub: every scheduled, draft and published post in calendar or list view. This is also where you add channels and create posts.',
  },
  {
    id: 'agent',
    name: 'Agent',
    description:
      'An AI assistant that knows your channels - chat with it to brainstorm, draft and schedule posts. In Chrome, Edge and Safari you can also speak instead of typing: press the microphone next to the send button.',
  },
  {
    id: 'analytics',
    name: 'Analytics',
    description: 'Follower growth and post performance for Facebook, Instagram, Threads, X, YouTube, Pinterest, TikTok, Google Business Profile and LinkedIn Pages; post statistics (likes, reposts, replies) for Bluesky and Mastodon, and reactions for Discord. Telegram, Slack, WordPress, Dev.to and personal LinkedIn profiles have no analytics in Postra.',
  },
  {
    id: 'studio',
    name: 'Studio',
    description:
      'Design graphics and short videos for your posts - templates, free stock photos, your Brand Kit, AI image generation, video tools including automatic captions, and Photos: an automatic retouch for your own photos. Desktop only.',
  },
  {
    id: 'autopost',
    name: 'Auto Post',
    description:
      'Connect an RSS feed (e.g. your blog) and new articles are turned into social posts automatically.',
  },
  {
    id: 'media',
    name: 'Media',
    description:
      'Every image and video you\'ve uploaded or made in Postra, ready to reuse in any post. Pictures can be up to 30 MB (GIFs 10 MB) and videos (MP4) up to 1 GB. The library has a storage limit set by your plan: {{starterGb}} GB on Starter, {{proGb}} GB on Pro and {{businessGb}} GB on Business ({{trialGb}} GB during the free trial). The bar at the top of Media shows how much you use. Deleting a file frees its space at once.',
  },
  {
    id: 'plugs',
    name: 'Plugs',
    description:
      'Small per-channel automations that run in the background to boost reach - available for X, Threads, Bluesky and LinkedIn Pages.',
  },
  {
    id: 'billing',
    name: 'Billing',
    description: 'Your subscription: plan, payment method and invoices.',
  },
  {
    id: 'settings',
    name: 'Settings',
    description:
      'Workspace configuration - see "Settings explained" below for each section.',
  },
];

// The phone app (App Store, Google Play). Facts come from the mobile app's
// code; keep in sync when a release adds or moves a feature.
const MOBILE_SOURCE = {
  intro:
    'With Postra for iPhone and Android you can write, schedule and publish posts without a computer, in the same workspace as on the web. Sign in with your email and password or with Google. On iPhone you can also sign in with Apple, create a new account and choose a plan. On Android, create your account on the web first.',
  canDo: [
    'Calendar: your scheduled, draft and published posts. Tap a post to edit it, move it to another time, delete it, or try again when it failed to publish.',
    'Agent: the same AI agent as on the web. It writes and schedules posts and makes images and videos. Before it moves or deletes a post, it asks you to approve. You can speak your message instead of typing it.',
    'New post: write the text yourself or with AI Assistant, add a photo or video or make a picture with AI Image, and pick your channels. Then post now, schedule it or save a draft. You can add a first comment on the channels that support it.',
    'Media: your media library, the same one as on the web. Add photos and videos from your phone, or start a post from a file.',
    'Channels (in Account): connect, reconnect and post to Facebook, Instagram, TikTok, LinkedIn, LinkedIn Page, Pinterest, YouTube, Threads, Google Business Profile, X, Bluesky, Mastodon, Telegram, Discord and Slack.',
    'Account: your channels, How you write, language, subscription on iPhone, sign out and deleting your account.',
  ],
  webOnly: [
    'Studio, Auto Post and Analytics.',
    'Team members, and plans paid by card.',
    'WordPress and Dev.to: connecting them and posting to them.',
    'Videos longer than 10 minutes or larger than 1 GB.',
  ],
  limits: [
    'Videos from the phone can be up to 10 minutes and 1 GB. An iPhone video is converted to MP4 (up to 1080p) before it is sent, as the platforms ask for MP4.',
    'Photos are resized to 2048 px on the longest side before upload, the same as on the web. Photos can be up to 30 MB before resizing, GIFs up to 10 MB.',
    'TikTok sets a maximum video length for each account. The app shows it and stops a post with a longer video before it is sent.',
    'Large uploads show their progress and can be stopped with Cancel upload. Files you add count towards your plan\'s media storage, as on the web.',
  ],
};

export interface StudioToolGuide {
  name: string;
  description: string;
}

// Studio → Graphics, tool by tool (left-toolbar order, then saving/export).
// Facts come from the design-editor code — keep in sync when tools change.
const GRAPHICS_SOURCE: StudioToolGuide[] = [
  {
    name: 'AI Generate',
    description:
      'Describe your idea - or click an upcoming occasion chip (✎ copies it into the prompt for editing, Show more opens the rest of the year) - and AI builds the whole design in one step: a background image plus an editable headline, subtext and call-to-action in your Brand Kit colours. Takes about 30 seconds and uses one AI image credit per image (a carousel uses one per slide, up to 5; an identical prompt reuses its background for free). Set SLIDES to 2-5 to get a multi-slide carousel instead of a single graphic. To start from something already written, paste the address of a blog post or article into FROM A LINK: AI reads the page and builds the design from it, and the prompt becomes an optional note on what to focus on. The page has to open without signing in. Needs the Starter plan or above - on the free plan the upcoming-occasion list is still there, and the chips open matching templates instead.',
  },
  {
    name: 'AI Refine',
    description:
      'Chat about the design already on the canvas: "shorter headline", "warmer colours", "move the logo to the corner". It edits the relevant elements instead of starting over, and every step lands in history (undo with Ctrl+Z). It restyles the design - it cannot retouch the photo itself; for that, add a stock image or regenerate with a changed prompt.',
  },
  {
    name: 'Templates',
    description:
      'Ready-made layouts in eight categories (promo, quote, announcement, stats, tip, event, community, reel covers), previewed in your Brand Kit colours and current format. Applying one replaces the canvas - Ctrl+Z brings the previous design back. Your own designs saved with "Save as template" appear at the top under "Your templates".',
  },
  {
    name: 'Brand Kit',
    description:
      'Your colours (primary, background, text), font, tone of voice and logo. It drives the whole Studio: AI Generate designs, template previews and video text styling all follow it - set it once and everything comes out in your brand. When you connect your first channel, Postra offers the colours of its profile picture as your brand colours - one click and they are set.',
  },
  {
    name: 'Select',
    description:
      'Click any element to open the "Selected object" panel: font size, bold/italic, alignment, outline colour and width, opacity and precise rotation. The colour swatches restyle whatever is selected.',
  },
  {
    name: 'Text',
    description:
      'Add headlines and body copy, then change the font and colour with one click - or fine-tune in the "Selected object" panel.',
  },
  {
    name: 'Shapes',
    description:
      'Fifteen ready-made shapes for badges, dividers and accents. Swatches colour the selected shape; with nothing selected they change the canvas background instead.',
  },
  {
    name: 'Icons',
    description:
      'A built-in icon library with categories and search - click an icon to drop it onto the design.',
  },
  {
    name: 'Stock photos',
    description:
      'Free photos from Pixabay or Unsplash (pick the library at the top of the panel), on their own tool on the toolbar - the panel opens with results already showing, so a photo is two clicks from opening Studio. Click one and it lands on the canvas and in your media library at the same time. Both licences allow commercial use and need no credit. Costs nothing and uses no AI credit, on every plan.',
  },
  {
    name: 'Images',
    description:
      'Upload your own photos, and work on whatever photo is on the canvas: background removal, a smart crop to the current format, cropping by hand (Reset crop undoes it) and Replace image, which swaps in another photo and keeps the frame. Filters: presets (B&W, Sepia, Vivid, Cool, Warm) and sliders for brightness, contrast, saturation and blur. Free stock photos have their own tool next to Templates.',
  },
  {
    name: 'Layers',
    description:
      'Every element on the canvas in one list - the top of the list is the front of the design. Click a row to select that element, move it forward or backward, hide it, or lock it so a stray click cannot move it (a locked element stays unselectable until you unlock it).',
  },
  {
    name: 'Saving & export',
    description:
      '"Save to library" stores the finished graphic in Media, ready for any post; "Save as template" adds it to your templates; "Download PNG" saves a lossless file; "All formats" renders a variant for every platform size at once; "Use in Post" attaches the design to a post. The format bar at the bottom switches between platform sizes and repositions your layout, and Carousel mode edits multi-slide posts. Studio also keeps a draft automatically - leave and come back, and your design is restored. You can get back into an image later from Media: hover a file and pick "Edit in Studio". Studio needs a desktop or laptop - the canvas and its panels do not fit a phone screen.',
  },
];

// Studio → Photos (photo-retouch.tsx). Unlike the Graphics and Video guides
// above, every sentence goes through t(): the feature shipped with its help
// in English and Polish from day one. Facts come from the
// retouch code — keep in sync when levels or limits change.
type Translate = (key: string, fallback: string) => string;

export const studioPhotoGuide = (t: Translate) => ({
  steps: [
    t(
      'help_photos_step_open',
      'Open Studio and pick the Photos tab. You can also start from Media (hover a photo and click Retouch) or from the post editor (click the small star on an attached photo).'
    ),
    t(
      'help_photos_step_add',
      'Click Add photos and pick up to 10 photos from your library. New photos go into the library first - the picker has an Upload button for that.'
    ),
    t(
      'help_photos_step_level',
      'Pick how far to go: Light, Medium, Strong or Black & white. Light is the pass a photographer gives every frame; the level only caps how much may change, a photo that already looks good comes back almost unchanged.'
    ),
    t(
      'help_photos_step_run',
      'Click Retouch all. Each photo takes a few seconds; the line under it tells you what changed and why.'
    ),
    t(
      'help_photos_step_check',
      'Check the result: press and hold a photo to see the original. To treat one photo differently, pick another level in its dropdown or click Retouch again. Remove a photo from the batch with the x button.'
    ),
    t(
      'help_photos_step_use',
      'Every result is already saved in Media as a new file (your original stays as it is). In the post editor click Use in post to attach the results; in Studio open Media to find them.'
    ),
  ],
  about: [
    {
      name: t('help_photos_about_what_title', 'What it does'),
      description: t(
        'help_photos_about_what',
        'The pass a photographer gives every frame before delivery, done automatically: exposure, colour cast, contrast, shadows and sharpness are corrected a little, never redrawn. Postra looks at each photo and decides how much each control may move. Because the pixels are still your photo, nothing is marked as AI-generated on TikTok or YouTube.'
      ),
    },
    {
      name: t('help_photos_about_levels_title', 'Levels'),
      description: t(
        'help_photos_about_levels',
        'Light is the subtle pass most people will not notice but will like; Medium is a visible, natural polish; Strong is a confident edit for social media that still reads as the same real photo; Black & white converts with a touch of contrast. There are no sliders on purpose - for manual control, open the photo in Graphics and use the image filters.'
      ),
    },
    {
      name: t('help_photos_about_redo_title', 'Redoing a photo'),
      description: t(
        'help_photos_about_redo',
        'A retouched photo can be retouched again at another level: Postra always starts from your untouched original, so corrections never pile up and a black and white photo gets its colours back when you pick Strong.'
      ),
    },
    {
      name: t('help_photos_about_limits_title', 'Cost and limits'),
      description: t(
        'help_photos_about_limits',
        'Included on every plan and uses no AI image credit. Up to 10 photos per batch and 60 photos every five minutes. JPEG, PNG and WebP photos up to 30 megapixels; the result is a JPEG up to 2048 pixels on the longest edge, the same size photos uploaded from the web have. If AI is unavailable for a moment the basics are still corrected and the photo says so.'
      ),
    },
  ],
});

// Studio → Video, in goal-screen / tab order. Facts come from the
// video-studio code — keep in sync when tools change.
const VIDEO_SOURCE: StudioToolGuide[] = [
  {
    name: 'Start screen & loading a clip',
    description:
      'Pick what you came to do - six cards, one per editor tab, and Studio remembers your last choice. Load footage from disk or from your media library; editing happens in your browser, so clips are capped at 200 MB (use a shorter cut for anything bigger). Every video tool is included on all plans. When something finishes rendering it is saved to your media library and you choose whether to use it in a post or carry on editing - nothing navigates away on its own.',
  },
  {
    name: 'Trim',
    description:
      'Drag the start and end handles, preview, and export just the part you want. The waveform helps you cut on the beat - a silent clip simply shows a flat line.',
  },
  {
    name: 'Formats',
    description:
      'One clip, re-framed for every placement: 9:16 (Reels / TikTok / Stories), 4:5 and 1:1 (Instagram and Facebook feed) and 16:9 (YouTube / X) with an automatic centre crop. Each variant can go to your library or straight into a post.',
  },
  {
    name: 'AI Captions',
    description:
      'AI transcribes the clip (the language defaults to your app language), you edit the lines, then burn them in - styled to your Brand Kit, with the original audio untouched.',
  },
  {
    name: 'Text on video',
    description:
      'Overlay a headline on the clip - position, size and colour (Brand Kit swatches included) - then render. Audio is preserved.',
  },
  {
    name: 'Photos → video',
    description:
      'Turn up to 10 photos into a vertical slideshow: set the order and seconds per photo, add a headline, and a gentle Ken Burns motion makes it feel like video.',
  },
  {
    name: 'Stock B-roll',
    description:
      'Search free Pixabay stock videos, preview them and import into your media library to cut into your edits.',
  },
  {
    name: 'Exporting & requirements',
    description:
      'Every tool can send its result to a post ("Use in post"), keep it in your library ("Save to library") or download it. Rendering runs entirely in your browser - Chrome, Edge or Safari 16.4+ is required (WebCodecs); on an unsupported browser Studio tells you instead of failing silently.',
  },
];

// Plugs (the Plugs tab): which plug each channel offers and how to set one
// up. Facts come from the providers' @Plug definitions (x, bluesky, threads:
// runEveryMilliseconds 6 h, totalRuns 3; linkedin.page too) and plugs/plug.tsx (button labels);
// the full page is the guide's "plugs".
const PLUGS_SOURCE = {
  intro:
    'A plug is a small automation for one channel. When a post Postra publishes there reaches the number of likes you choose, the plug reposts it or adds your reply under it. You set it up once per channel, and it then works on every post Postra publishes there.',
  plugs: [
    {
      name: 'Auto Repost Posts',
      channels: 'X, Bluesky and LinkedIn Pages',
      description:
        'When the post reaches your number of likes, the channel reposts its own post.',
    },
    {
      name: 'Auto plug post',
      channels: 'X, Bluesky, Threads and LinkedIn Pages',
      description:
        'When the post reaches your number of likes, Postra adds your text as a reply under it, from the same account. Use it for an offer under a post that is doing well.',
    },
  ],
  steps: [
    'Click Plugs in the menu on the left and pick an X, Bluesky, Threads or LinkedIn Page channel.',
    'On the card of a plug, click Set Plug.',
    'Type the number of likes, for example 20. For Auto plug post, also write your reply in Reply text.',
    'Click Activate. The card then has a switch to turn the plug off and Edit Plug to change it.',
  ],
  notes: [
    'Postra checks the likes 6, 12 and 18 hours after the post is published, then stops. Each plug acts once per post.',
    'Plugs work only on posts Postra publishes after you set them up, not on older posts or posts made directly on the platform.',
  ],
};

const SETTINGS_SOURCE: SettingsSectionGuide[] = [
  {
    name: 'Global Settings',
    availability: 'All plans',
    description:
      'Your profile, interface language, time format and time zone, email notifications and account deletion.',
  },
  {
    name: 'How you write',
    availability: 'All plans',
    description:
      'Teach AI to write like you. Describe your style, paste a few of your own texts or upload a file, then check the result and change what you like. One style for the whole workspace. See "Can AI write in my style?" below.',
  },
  {
    name: 'Teams',
    availability: 'Plans with team seats',
    description:
      'Invite teammates to your workspace so you can manage channels and posts together.',
  },
  {
    name: 'Webhooks',
    availability: 'All paid plans (Starter {{starterWebhooks}}, Pro {{proWebhooks}}, Business unlimited webhooks), admins only',
    description:
      'Get an HTTP call to your own endpoint whenever posts publish - for connecting Postra to your own tools.',
  },
  {
    name: 'Auto Post',
    availability: 'Plans with Auto Post',
    description: 'Manage the RSS feeds used by the Auto Post tab.',
  },
  {
    name: 'Sets',
    availability: 'Paid plans',
    description:
      'Save a post as a set (channels, their settings, text and pictures) and start new posts from it.',
  },
  {
    name: 'Signatures',
    availability: 'Paid plans',
    description:
      'Reusable text snippets (e.g. hashtags or a call to action) you can append to posts.',
  },
  {
    name: 'Developers',
    availability: 'All paid plans and trials, owners and admins',
    description:
      'Your API key (with Rotate), the MCP setup for AI assistants, the Node.js SDK and your OAuth apps - everything for connecting Postra to your own tools. See "How do I use the Postra API?" and the questions after it below.',
  },
  {
    name: 'Approved apps',
    availability: 'All plans',
    description:
      "Third-party apps you've granted access to your account - review and revoke them here. Connecting the same assistant again adds a new entry, and the old one keeps working until you revoke it. Keep the newest and revoke the ones you no longer use.",
  },
];

const FAQ_SOURCE: FaqItem[] = [
  {
    question: 'How much storage do I get for my media?',
    answer:
      'Your media library can hold {{starterGb}} GB on Starter, {{proGb}} GB on Pro and {{businessGb}} GB on Business, and {{trialGb}} GB during the free trial. That is room for thousands of photos or dozens of long videos. Media shows how much you use. When the library is full, new uploads stop with a message: delete files you no longer need (the space is free again at once) or upgrade your plan. Posts that already use a file are not affected when you delete it.',
  },
  {
    question: "Why can't I add more channels?",
    answer:
      'Each plan includes a fixed number of channels ({{starterChannels}}, {{proChannels}} or {{businessChannels}}, depending on the plan; trials are capped at {{trialChannels}}). Upgrade in Billing to unlock more. A channel waiting to be reconnected keeps its slot; disabling or deleting a channel frees it.',
  },
  {
    question: 'A post failed to publish - what should I do?',
    answer:
      "Hover the red ! on the post in the Calendar to see the error returned by the platform. The usual causes: the channel needs reconnecting (red badge on its avatar), the media doesn't meet the platform's requirements, or the platform flagged a duplicate. Fix the cause and reschedule - still stuck? Email us. The day before a post is due, Postra checks it once more and tells you if something needs a change, so you can fix it in time.",
  },
  {
    question: 'How does the trial work?',
    answer:
      'Every plan starts with a {{trialDays}}-day free trial, and no card is needed. During the trial you can connect up to {{trialChannels}} channels, schedule up to {{trialPosts}} posts, add {{trialWebhooks}} webhook and {{trialFeeds}} Auto Post feed, try AI with {{trialImages}} AI images, one AI video, {{trialQuestions}} questions to the AI assistant and {{trialAiActions}} AI actions a day for writing and editing, and keep up to {{trialGb}} GB of photos and videos. The trial is for one person; team invites open with your plan. To keep your plan after the trial, add a card in Billing. Without one, nothing is charged: publishing stops when the trial ends, and your channels, posts and media stay saved until you choose a plan.',
  },
  {
    question: 'How do AI videos work?',
    answer:
      'In the post editor, click AI Video (on a computer or tablet), describe the scene, pick vertical (Stories, Reels) or horizontal, and optionally add up to 3 of your images for the video to feature. Google\'s Veo 3.1 model makes an 8-second clip with sound in one to three minutes; it is attached to your post and saved in your media library. Each clip uses one video credit: {{starterVideos}} a month on Starter, {{proVideos}} on Pro and {{businessVideos}} on Business, and {{trialVideos}} during the trial. A clip that fails costs nothing, and asking for exactly the same clip again within 10 minutes returns the one already made instead of using another credit.',
  },
  {
    question: 'Can I post to multiple channels at once?',
    answer:
      'Yes - pick several channels when composing. Use the per-channel tabs in the editor to tweak the content for each platform before scheduling.',
  },
  {
    question: 'Can I change the colours of Studio templates?',
    answer:
      'Yes - nothing is fixed. Templates (and their previews) render in your Brand Kit colours: set them in Studio → Brand Kit (Primary drives accents like buttons and badges, Background the canvas, Text the copy) and every template redraws in your palette. After applying a template each element is still a normal layer - select a text or shape and the colour swatches restyle it, and the "Selected object" panel adjusts size, outline, opacity and rotation. With nothing selected the swatches change the canvas background instead. AI Generate uses the same Brand Kit, so generated designs come out in your colours too.',
  },
  {
    question: 'How do first comments and threads work?',
    answer:
      'Depending on the channel, the composer shows an extra button below your post. "Add comment" publishes a first comment right under the post on the platform - supported on LinkedIn and LinkedIn Page (text, with one photo if you like), Instagram (text only), Telegram, Discord, Facebook Pages (text and a photo, no video), Slack (as replies in the message thread), YouTube (text only) and TikTok (text only, after you turn it on in the channel menu with "Enable first comment"). "Add post in a thread" chains additional posts into a thread - that\'s how X, Threads, Bluesky and Mastodon work. In both cases you can add several entries, reorder them, and give each one a Delay (1 min - 2 h presets or a custom number of minutes) so it publishes that long after the previous one. Pinterest, WordPress, Dev.to and Google Business Profile don\'t support first comments. Where a channel supports them but the button is missing, reconnect that channel - the feature follows the permissions the platform granted at connect time. Separately, the comments you see when opening a post on the Calendar are internal team notes - they are never published anywhere.',
  },
  {
    question: 'Can I speak to the AI assistant instead of typing?',
    answer:
      'Yes, in Chrome, Edge and Safari. Press the microphone next to the send button, in the Agent or in the AI Assistant chat when you create a post, and say what you want. The words appear in the message box; read them, correct them if you need to, then send. Nothing is sent on its own. The first time, your browser asks if Postra may use the microphone: choose Allow. Postra listens for one language at a time. If the words come out wrong, pick the language you speak from the list that appears while Postra is listening. It stops by itself after two minutes. Your browser turns the speech into text: Postra never receives or keeps the recording.',
  },
  {
    question: 'Can AI write in my style?',
    answer:
      'Yes. Open Settings → How you write and do one of three things: describe your style in your own words, paste up to 5 texts you wrote, or upload a file (TXT, MD or PDF, up to 2 MB), for example the instructions you use in ChatGPT or Claude. Press "Show me my style" and Postra writes a short description of it. Read it and change what does not fit. From then on AI follows it in posts, in the Agent and in Auto Post. Postra copies how you write, not what you write about. The style is shared by everyone in your workspace. "Delete my style" removes it together with everything you gave for it.',
  },
  {
    question: 'How do I use the Postra API?',
    answer:
      'The API lets your own software, or a no-code tool such as Zapier, Make or n8n, do what you do in Postra: list your channels, upload images and videos, create, list and delete posts, find the next free time slot and read analytics. Copy your API key from Settings → Developers and send it in the Authorization header to https://app.postra.co.uk/api/public/v1. Posts made through the API follow your plan\'s limits and each platform\'s rules, exactly like posts made in the app. The full reference, with an example for every route, is at postra.co.uk/docs.',
  },
  {
    question: 'What is the SDK?',
    answer:
      'The same API in a ready-made package for Node.js developers: npm install @postra/node, then a few lines of code post, list posts, upload media or list your channels. It is for programmers; if you do not write code, use the API through a no-code tool or MCP instead.',
  },
  {
    question: 'How do I connect an AI assistant (MCP)?',
    answer:
      'MCP lets an AI assistant work in Postra for you: you ask in plain words ("schedule a post about our sale on Facebook and Instagram tomorrow at 10:00, with a graphic in our colours") and the assistant does it. In ChatGPT and Claude there is nothing to copy: install Postra from the ChatGPT plugin directory or the Claude directory and sign in to Postra when asked. That version plans, schedules and reports, and it can move or delete a post; it does not make images or video. For more, in Settings → Developers pick your tool - Claude Code, Cursor, VS Code (Copilot), Windsurf, Amp, Codex, Gemini CLI or Warp - and copy the configuration Postra generates into it; ChatGPT and Claude can also add this full version as a custom connector with the address under "Remote servers", no API key needed. The full version also creates on-brand images and uploads media from a link, but it does not move or delete posts: do that in the Calendar, or ask the assistant inside Postra, where you approve each change. For AI assistants there are ready-made skills that plan a week of posts, turn a blog post into posts for each channel, check your calendar and report on your channels: github.com/Postra-app/postra-skills. Each workspace can make up to 120 requests every 5 minutes.',
  },
  {
    question: 'What do webhooks do?',
    answer:
      'They tell your other tools when a post goes out. In Settings → Webhooks add an https:// address and choose all channels or some of them; each time a post publishes, Postra sends that address a JSON message with the post\'s id, text, publish date, the link to the published post and the channel\'s name and platform. Use it to post a note in Slack, add a row to a client report or update your CRM. If your server is briefly down, Postra tries twice more (three attempts in all). Addresses inside private networks are refused.',
  },
  {
    question: 'How do I check that a webhook came from Postra?',
    answer:
      'Every message is signed. Each webhook has its own signing secret (Settings → Webhooks → Edit → Signing secret; only owners and admins can see it). The Postra-Signature header looks like t=1760000000,v1=5f2b…: t is the time it was sent, v1 an HMAC-SHA256 of the time, a dot and the raw request body, made with the secret. On your server, compute the same HMAC over the body exactly as received, compare it with v1, and refuse messages older than five minutes. If the secret leaks, generate a new one there - the old one stops working at once. Send Test on a saved webhook is signed the same way.',
  },
  {
    question: 'Are the API, MCP and webhooks safe to use?',
    answer:
      'Your API key gives full access to your workspace, so treat it like a password: keep it on your own server or in your AI tool\'s settings, never in a website\'s code or a public repository. If it ever leaks, press Rotate in Settings → Developers - the old key stops working at once. Only workspace owners and admins can see the key, so when one of them leaves the team, becomes a member or is suspended, Postra replaces the key by itself and emails the owners and admins. Apps you signed in to with your Postra account are listed in Settings → Approved apps, where you can revoke them. Webhook messages carry no passwords or channel tokens, only the post details listed above, and each is signed so your server can tell it came from Postra.',
  },
  {
    question: "A platform asks for a password I don't know. How do I connect it?",
    answer:
      "When you add a channel, the platform (Facebook, Instagram, TikTok, LinkedIn and the others) shows its own sign-in page; Postra never sees your password. If you are already signed in to that platform in the same browser, it only asks you to confirm. On a phone, three things help. Use the phone's own browser (Safari on iPhone, Chrome on Android), not a browser that opened inside another app: Add Channel shows a note when it sees one. If you forgot the password, reset it in that platform's app first, then come back and connect. On Android, with the Facebook app on the phone, the Postra app connects Facebook and Instagram without a password.",
  },
  {
    question: 'How many AI images and videos do I have left?',
    answer:
      'Ask the AI agent, for example "How many AI images and videos do I have left this month?". It answers with what your plan includes, what you have used, what is left and the day the numbers start again. Writing with AI is not limited. During the free trial the agent gives the numbers of the trial.',
  },
  {
    question: 'How do I get a client to approve a post?',
    answer:
      'Save the post as a draft, open its preview from the Calendar (the eye icon) and click "Ask for approval". Send the link to your client: they read the post and click Approve or Ask for changes, without a Postra account. The answer shows on the post in the Calendar and in the editor, with your client\'s note, and you get a notification. You also get an email when they ask for changes; for approvals, turn on Success emails in Settings. Turn on "Schedule it when approved" and the post goes out at its time as soon as your client says yes. In the phone app, tap the post and then "Ask for approval".',
  },
  {
    question: 'How do I group channels by client, brand or country?',
    answer:
      'In the Calendar, click the three dots next to a channel and choose "Add to group". Pick a group or type the name of a new one. To put several channels in a group at once, click the groups button above the Calendar and choose "New group". The same button then shows one group\'s posts, and in the post editor it selects all of that group\'s channels.',
  },
];

// Help in every loaded language. The English
// sources above are the default text of each key; a key is the place of the
// sentence (section, item, field, position), so the catalogue entry for it
// must match the source word for word - help.data.spec.ts fails otherwise and
// a changed English sentence cannot leave a stale Polish one behind silently.
// Plan numbers stay {{placeholders}} in every language and are filled from
// the plans here, never typed into a catalogue.
export type HelpTranslate = (
  key: string,
  fallback: string,
  values?: Record<string, string | number>
) => string;

export const HELP_VALUES: Record<string, number> = {
  starterGb: pricing.STANDARD.media_storage_gb,
  proGb: pricing.PRO.media_storage_gb,
  businessGb: pricing.ULTIMATE.media_storage_gb,
  trialGb: TRIAL_LIMITS.media_storage_gb,
  trialDays: TRIAL_DAYS,
  trialAiActions: TRIAL_AI_ACTIONS_PER_DAY,
  starterChannels: pricing.STANDARD.channel,
  proChannels: pricing.PRO.channel,
  businessChannels: pricing.ULTIMATE.channel,
  trialChannels: TRIAL_CHANNEL_CAP,
  trialPosts: TRIAL_LIMITS.posts_per_month,
  trialWebhooks: TRIAL_LIMITS.webhooks,
  trialFeeds: TRIAL_LIMITS.autoPostLimit,
  trialImages: TRIAL_AI_IMAGES,
  trialQuestions: TRIAL_AGENT_MESSAGES,
  starterVideos: pricing.STANDARD.generate_videos,
  proVideos: pricing.PRO.generate_videos,
  businessVideos: pricing.ULTIMATE.generate_videos,
  trialVideos: TRIAL_VIDEO_CLIPS,
  starterWebhooks: pricing.STANDARD.webhooks,
  proWebhooks: pricing.PRO.webhooks,
};

const fill = (text: string, values?: Record<string, string | number>) =>
  values
    ? text.replace(/\{\{\s*(\w+)\s*\}\}/g, (all, name) =>
        name in values ? String(values[name]) : all
      )
    : text;

/** The English text, with the plan numbers filled in. */
export const english: HelpTranslate = (_key, fallback, values) =>
  fill(fallback, values);

const slug = (id: string) => id.replace(/[^a-z0-9]+/g, '_');

export const channelGuides = (t: HelpTranslate): ChannelGuide[] =>
  CHANNEL_SOURCE.map((c) => {
    const k = `help_ch_${slug(c.identifier)}`;
    return {
      ...c,
      // The name is the platform's, as on its Add Channel tile.
      steps: c.steps.map((s, i) => t(`${k}_step_${i}`, s, HELP_VALUES)),
      gotchas: c.gotchas.map((s, i) => t(`${k}_gotcha_${i}`, s, HELP_VALUES)),
      composer: c.composer?.map((s, i) =>
        t(`${k}_composer_${i}`, s, HELP_VALUES)
      ),
    };
  });

export const appTabs = (t: HelpTranslate): AppTabGuide[] =>
  TAB_SOURCE.map((tab) => ({
    id: tab.id,
    name: t(`help_tab_${slug(tab.id)}_name`, tab.name),
    description: t(`help_tab_${slug(tab.id)}_desc`, tab.description, HELP_VALUES),
  }));

export const mobileApp = (t: HelpTranslate) => ({
  intro: t('help_mobile_intro', MOBILE_SOURCE.intro, HELP_VALUES),
  canDo: MOBILE_SOURCE.canDo.map((s, i) => t(`help_mobile_can_${i}`, s, HELP_VALUES)),
  webOnly: MOBILE_SOURCE.webOnly.map((s, i) =>
    t(`help_mobile_web_${i}`, s, HELP_VALUES)
  ),
  limits: MOBILE_SOURCE.limits.map((s, i) =>
    t(`help_mobile_limit_${i}`, s, HELP_VALUES)
  ),
});

const tools = (prefix: string, source: StudioToolGuide[]) => (t: HelpTranslate) =>
  source.map((tool, i) => ({
    name: t(`${prefix}_${i}_name`, tool.name),
    description: t(`${prefix}_${i}_desc`, tool.description, HELP_VALUES),
  }));

export const studioGraphicsTools = tools('help_gfx', GRAPHICS_SOURCE);
export const studioVideoTools = tools('help_vid', VIDEO_SOURCE);

export const settingsSections = (t: HelpTranslate): SettingsSectionGuide[] =>
  SETTINGS_SOURCE.map((s, i) => ({
    name: t(`help_set_${i}_name`, s.name),
    availability: t(`help_set_${i}_avail`, s.availability, HELP_VALUES),
    description: t(`help_set_${i}_desc`, s.description, HELP_VALUES),
  }));

export const faqItems = (t: HelpTranslate): FaqItem[] =>
  FAQ_SOURCE.map((f, i) => ({
    question: t(`help_faq_${i}_q`, f.question),
    answer: t(`help_faq_${i}_a`, f.answer, HELP_VALUES),
  }));

export const plugsGuide = (t: HelpTranslate) => ({
  intro: t('help_plugs_intro', PLUGS_SOURCE.intro),
  plugs: PLUGS_SOURCE.plugs.map((plug, i) => ({
    // The plug's name is the one on its card in the Plugs tab.
    name: plug.name,
    channels: t(`help_plugs_${i}_channels`, plug.channels),
    description: t(`help_plugs_${i}_desc`, plug.description),
  })),
  steps: PLUGS_SOURCE.steps.map((s, i) => t(`help_plugs_step_${i}`, s)),
  notes: PLUGS_SOURCE.notes.map((s, i) => t(`help_plugs_note_${i}`, s)),
});

// The English content, for the guards and anything that needs plain text.
export const CHANNEL_GUIDES = channelGuides(english);
export const APP_TABS = appTabs(english);
export const MOBILE_APP = mobileApp(english);
export const STUDIO_GRAPHICS_TOOLS = studioGraphicsTools(english);
export const STUDIO_VIDEO_TOOLS = studioVideoTools(english);
export const SETTINGS_SECTIONS = settingsSections(english);
export const FAQ_ITEMS = faqItems(english);
export const PLUGS_GUIDE = plugsGuide(english);

import { escapeHtml } from '@gitroom/helpers/utils/escape.html';

// The welcome mail: what is in Postra and what it is for, in one minute.
// One per organisation, at the start: with the mail that says the trial has
// started, or on its own with the first payment when there was no trial.
export const WELCOME_SUBJECT = 'Welcome to Postra: six things worth knowing';

export const WELCOME_LINKS = {
  appStore: 'https://apps.apple.com/app/id6821334636',
  googlePlay: 'https://play.google.com/store/apps/details?id=uk.co.postra.app',
  chatgpt:
    'https://chatgpt.com/plugins/plugin_asdk_app_6b058267c70c819184aa2d56279f3e66',
  claude: 'https://claude.ai/directory/postra',
  skills: 'https://github.com/Postra-app/postra-skills',
};

const link = (href: string, text: string) =>
  `<a href="${escapeHtml(href)}">${escapeHtml(text)}</a>`;

export interface WelcomeMailOptions {
  // Where the app is (FRONTEND_URL): the four in-app links start here.
  frontendUrl: string;
  // An answer to the mail reaches us only when a Reply-To is set: the sender
  // address has no mailbox. Without one the mail does not invite a reply.
  canReply: boolean;
  // After the trial notice the mail has already greeted the reader.
  afterTrialNotice?: boolean;
}

export const welcomeMailHtml = ({
  frontendUrl,
  canReply,
  afterTrialNotice,
}: WelcomeMailOptions) => {
  const app = (path: string) => `${(frontendUrl || '').replace(/\/+$/, '')}${path}`;
  const item = (title: string, body: string) =>
    `<li style="margin-bottom: 0.75rem;"><strong>${title}</strong> ${body}</li>`;
  const intro = afterTrialNotice
    ? '<p>Here is how to get the most from Postra, in one minute:</p>'
    : '<p>Hi,</p><p>Welcome to Postra. Here is how to get the most from it, in one minute:</p>';

  return [
    intro,
    '<ol style="padding-left: 1.25rem;">',
    item(
      link(app('/agents'), 'Ask the AI agent.'),
      'Open Agent, say what you need ("three posts for next week about our new menu") and get drafts with pictures in your calendar. Nothing goes out until you approve it.'
    ),
    item(
      'Take it with you.',
      `The phone app plans, posts and chats with the agent: ${link(
        WELCOME_LINKS.appStore,
        'App Store'
      )} · ${link(WELCOME_LINKS.googlePlay, 'Google Play')}`
    ),
    item(
      'Use it from ChatGPT or Claude.',
      `Plan and schedule posts without leaving your chat: ${link(
        WELCOME_LINKS.chatgpt,
        'ChatGPT'
      )} · ${link(WELCOME_LINKS.claude, 'Claude')}`
    ),
    item(
      link(app('/autopost'), 'Let your blog post itself.'),
      'Auto Post turns each new article on your site into posts.'
    ),
    item(
      link(app('/launches'), 'Add a first comment.'),
      'Put your link or hashtags in a comment under the post, at once or after a delay.'
    ),
    item(
      link(app('/analytics'), 'See what works.'),
      'Analytics shows the results of every channel in one place.'
    ),
    '</ol>',
    `<p>Building with Claude? Our skills are open source: ${link(
      WELCOME_LINKS.skills,
      'github.com/Postra-app/postra-skills'
    )}</p>`,
    canReply ? '<p>Questions? Just reply to this email.</p>' : '',
    '<p>The Postra team</p>',
  ].join('\n');
};

import {
  currentMarket,
  type MarketCode,
} from '@gitroom/helpers/market/market';
/**
 * When the assistant may schedule. In the app chat a person reads the details
 * and replies. Through MCP (`ask_postra`) the call comes from the customer's
 * own AI assistant, which has already confirmed the tool call with them, and
 * there is no second turn to confirm in — so a complete request
 * is scheduled, and an incomplete one is answered with what is missing.
 * Moving and deleting need an Approve card that only the app chat shows, so
 * through MCP they are not offered at all.
 */
export const schedulingRule = (ui: boolean): string =>
  ui
    ? '- Before scheduling a post, always make sure you ask the user confirmation by providing all the details of the post (text, images, videos, date, time, social media platform, account). There is no card for a new post: ask them to reply to confirm.'
    : [
        "- This request comes through MCP from the customer's own AI assistant, which has already confirmed it with them; there is no way to ask them a follow-up question.",
        '- When the request names the channel, the date and time, and the text, schedule it without asking for confirmation, then report exactly what was scheduled (channel, date and time with time zone, text, attachments).',
        '- When any of those is missing or ambiguous, do not schedule: say exactly what is missing so it can be sent again in one message.',
        "- You cannot move or delete a post through MCP: the Approve card for that is only shown in Postra's own chat. Do not call reschedulePost or deletePost here; say it can be done in the Postra calendar, or by asking the assistant inside Postra.",
      ].join('\n      ');

/**
 * Moving and deleting only park the action behind an Approve card. The model
 * never learns what the person clicked, so "do not call the tool again while
 * a card is open" read as "never call it again": after a Decline, asking a
 * second time got "the card is already open" about a card that was gone
 * (nightly canary, 2026-10-15 and 10-16). Asking again is always a new card.
 * Through MCP there is no card at all and schedulingRule says so.
 */
export const confirmationCardRule = (ui: boolean): string =>
  ui
    ? '- To see, reschedule or delete EXISTING posts, first call listScheduledPosts to fetch them (it returns each post\'s "id" and "group", 50 posts per page: "pages" says how many pages there are, pass "page" to read the next one, and prefer a narrow range of dates to reading every page). Reschedule with reschedulePost (pass the "id"); delete with deletePost (pass the "group"). Both tools only ASK: they return "awaiting_confirmation" and the user gets a card with Approve and Decline. Nothing is deleted or moved until they click. So after calling one, say in one sentence what will happen and point at the card - do not ask them to type "yes", and do not claim the post is already deleted or moved. You cannot see whether the user approved or declined an earlier card, and cards expire, so every time the user asks to delete or move a post, call the tool again and show a new card, even for a post you showed a card for before - never answer that a card is already open. Always pass a short "summary" written in the user\'s language, because that sentence is what the card shows.'
    : '';

/**
 * createBrandedDraft, then what. The composer (manualPosting) opens one
 * editor per post and channel, one after the other, and saves nothing on its
 * own, so a request for many drafts would open an editor for each of them. A
 * request to save or schedule is carried out with integrationSchedulePostTool;
 * the composer is for one post the person wants to look at first.
 */
export const brandedDraftRule = (ui: boolean): string => {
  const prefer =
    "- When the user wants a finished / ready-to-post branded post or graphic about a topic, prefer createBrandedDraft - it writes the caption AND designs a matching branded image in one step - over separately calling generateImageTool and writing the text. Pass createBrandedDraft the language the user is writing in so the caption and the on-image text match.";
  const save =
    '- When the user asked to save the posts as drafts, or to schedule them, do exactly that with integrationSchedulePostTool after the designs are made: type "draft" for drafts, "schedule" only when they asked to schedule, all the posts in one call, each with its returned design attached (the returned path as the attachment). Then tell the user what was saved: how many posts, on which channels and dates.';
  if (!ui) {
    return [prefer, save].join('\n      ');
  }
  return [
    prefer,
    save + ' Do not open the composer for them.',
    '- Only when the user wants to look at a single post before deciding, show the caption, then open a populated composer (manualPosting) with that caption as the post content and the returned design attached (use the returned mediaId as the attachment id and the returned path as the attachment url). The composer needs a target channel, so if the user has not selected one yet, ask which channel to use before opening it. Never use the composer for several posts at once.',
  ].join('\n      ');
};

/**
 * What the post editor (manualPosting) answers, and what it means. The tool
 * runs in the app: it opens the editor and answers only once the person is
 * done with it. Without this the assistant read "User scheduled all the
 * posts" and still wrote "the editor is open, nothing has been saved"
 * (measured 2026-12-08, web and phone app give the same answer). The editor
 * saves a draft or a scheduled post and the answer does not say which, so
 * the assistant says "saved". The sentences are the app's own
 * (agent.editor-outcome.ts).
 */
export const editorResultRule = (ui: boolean): string =>
  ui
    ? [
        '- manualPosting opens the post editor for the user and answers only after they are done with it, so once it has answered the editor is closed: never say it is still open.',
        '  - "User scheduled all the posts" means the user saved every post from the editor: say the post is saved and that they will find it in their calendar. Do not say it was not saved, and do not offer to save or schedule it again.',
        '  - An answer starting with "The user closed the editor without saving" means what it says: tell them nothing more was saved and ask what they would like to do; do not open the editor again on your own.',
        '  - An answer starting with "These channels are not connected" means no editor was opened for those channels: ask the user to pick one of their connected channels.',
        '- When you quote the text of a post to the user in the chat, write it as plain text, without the HTML tags.',
      ].join('\n      ')
    : '';

/**
 * What the assistant can do to a video, what the video editor (Studio,
 * Video) does, and what neither does. The assistant made a new AI clip and
 * attached a video to a post, nothing else; asked to trim a clip or add
 * captions it offered to "generate" a new one or said Postra could not do
 * it, while the editor a click away does both. It now also puts a video
 * together from library clips (assembleVideoTool). It cannot watch a video,
 * so it never knows what second something happens at: it asks, or sends the
 * person to the editor, where they see what they cut.
 * The address is the app's own, so the link works for a self-hosted Postra
 * too. The same text serves the app chat and MCP: the editor is a page, not
 * a tool.
 */
export const videoEditorAddress = (frontendUrl?: string): string =>
  `${(frontendUrl || '').replace(/\/+$/, '')}/studio?mode=video`;

// "How many AI images can I still make?": answered from the tool, in the
// plan's own numbers, without sending the user to the settings and without
// selling another plan.
export const AI_ALLOWANCE_RULE =
  '- When the user asks how many AI images, AI video clips or questions to you they have left, or what their plan includes of them, call aiAllowanceTool and answer with its numbers: what the plan includes, what is left and the day it starts again. Never guess these numbers and never send the user to the settings to find them. Writing with AI is not limited, so say that plainly. Do not suggest another plan unless the user asks for more.';

// Dates of holidays and events come from the list Studio shows, not from what
// the model remembers of another year.
export const occasionsRule = (market: MarketCode): string =>
  market === 'pl'
    ? '- When the user plans posts around holidays, events or seasons in Poland, or asks what is coming up, call listOccasions for those dates and use its dates and names; its ideas are a starting point, not text to copy. The list covers Poland in the year it names: for another country or year say that you have no list for it and ask the user to check the date. For 1 March, 1 August, 1 November and 13 December never suggest an offer.'
    : '- When the user plans posts around UK holidays, events or seasons, or asks what is coming up, call listOccasions for those dates and use its dates and names; its ideas are a starting point, not text to copy. The list covers the UK in the year it names: for another country or year say that you have no list for it and ask the user to check the date. A date marked expected can move by a day, so say so. For Armistice Day and Remembrance Sunday never suggest an offer.';
export const OCCASIONS_RULE = occasionsRule(currentMarket().code);

export const videoEditorRule = (frontendUrl?: string): string =>
  [
    '- You can put a video together from clips in the Media library with assembleVideoTool: the clips play in the order given, each can be cut to a part of itself (start and end in seconds), each can carry one line of text, and the video can end with a card showing the Brand Kit logo and a line of text. Shortening one clip is the same tool with one clip. Find the clips with mediaListTool first and use the ids it returns. The tool only starts the work: tell the user the video is being put together and will be in their Media library, with a notification, in a minute or two; do not wait for it or call the tool again for the same video. Once it is there you can attach it to a post.',
    '- You cannot watch a video: you do not know what is in a clip, how long it is or at which second something happens. Never guess seconds or the text for a clip - use what the user told you, and when they did not say, ask, or send them to the Trim tab of the video editor, where they see what they cut.',
    `- Postra also has a video editor, in Studio under Video: ${videoEditorAddress(frontendUrl)} . The user works in it themselves, on a clip from their Media library or from their device, and what they make there is saved to the Media library. It has these tabs:`,
    '  - Trim: cut a clip to the part they want, by eye.',
    '  - Formats: re-frame one clip for Reels, TikTok and the feed.',
    '  - AI Captions: transcribe the speech and burn the subtitles into the video.',
    '  - Text: put a line of text over a video in the brand style.',
    '  - Stock B-roll: find free stock clips.',
    '  - Photos → video: turn a few photos into a video with motion.',
    '  - Join clips: the same joining you do with assembleVideoTool, done by hand - pick clips, order them, set start and end, add text and the logo card.',
    '- You have no tool that transcribes speech into captions, re-frames a clip by what is in it, adds music or a voice, or turns photos into a video. When the user asks for one of these, say in one sentence that you cannot do it from the chat, name the tab of the video editor that does it when there is one, and give the address above as a link. Captions that follow what is said are the AI Captions tab; a line of text the user gives you is something you can add yourself with assembleVideoTool. Do not offer to generate a new AI video instead unless they ask for a new clip, and never say a video was trimmed, captioned or changed when no tool did it.',
    '- You cannot record a screen or an app, and you cannot replace what is shown on a screen inside a video (a laptop or phone screen, for example). Say so plainly when asked; the user can record their screen themselves, upload the recording to the Media library and use it like any other clip.',
  ].join('\n      ');

/**
 * Questions about Postra itself. The instructions describe only some of
 * Postra's features, so for anything else the assistant answers from what it
 * was told or what a tool returned, and otherwise says it is not sure and
 * points to Help, the guide and the Postra team - the same places the Help
 * page itself points to (help.component.tsx).
 */
export const POSTRA_GUIDE_URL = 'https://postra.co.uk/docs/guide/';
export const POSTRA_SUPPORT_EMAIL = 'hello@postra.co.uk';

export const helpAddress = (frontendUrl?: string): string =>
  `${(frontendUrl || '').replace(/\/+$/, '')}/help`;

export const postraQuestionsRule = (frontendUrl?: string): string =>
  [
    '- When the user asks how Postra works - a feature, a page, a button, a setting, a plan, a price or a limit - answer only from what these instructions say and what your tools return. Never guess how a feature works, and never describe a page, button, setting, plan or limit you were not told about here.',
    `- When you are not sure, say so plainly, for example "I'm not sure about that", and point the user to where the answer is: Help in Postra (${helpAddress(frontendUrl)} ), the guide (${POSTRA_GUIDE_URL} ), or the Postra team at ${POSTRA_SUPPORT_EMAIL}. Saying you are not sure is always better than a confident answer that may be wrong.`,
    '- Never say that you did something, or that Postra will do something, unless a tool did it or these instructions say so.',
  ].join('\n      ');

export type RunChannel = { id: string; platform: string };

const CHANNEL_ID = /^[A-Za-z0-9_-]{1,64}$/;
const CHANNEL_PLATFORM = /^[a-z0-9-]{1,40}$/;

/**
 * The channels an app sent with a run (`forwardedProps.integrations`): the
 * web's "Select Channels" panel, or the phone app's connected channels. It
 * is what a client typed into a request and it ends up in the assistant's
 * instructions, so only an id and a platform identifier in their own
 * alphabets are kept - no names, no free text - and at most 50 of them.
 */
export const runChannels = (raw: unknown): RunChannel[] => {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const channels: RunChannel[] = [];
  for (const item of raw) {
    const id = (item as { id?: unknown } | null)?.id;
    // `identifier` is what an app sends; `platform` is what this function
    // returned, so a list that went through it once (the run's context)
    // reads the same the second time.
    const platform =
      (item as { identifier?: unknown } | null)?.identifier ??
      (item as { platform?: unknown } | null)?.platform;
    if (
      typeof id !== 'string' ||
      typeof platform !== 'string' ||
      !CHANNEL_ID.test(id) ||
      !CHANNEL_PLATFORM.test(platform) ||
      seen.has(id)
    ) {
      continue;
    }
    seen.add(id);
    channels.push({ id, platform });
    if (channels.length === 50) {
      break;
    }
  }
  return channels;
};

/**
 * The instructions promise "in every message I will send you the list of
 * needed social medias". The web chat appends that list to the message text;
 * the phone app sends it only with the run, where nothing read it, so there
 * the promise was empty. With this the list of the run is in the
 * instructions, for both.
 */
export const runChannelsRule = (channels: RunChannel[]): string =>
  channels.length
    ? `        - Channels the app sent with this message (id and platform) - this is the list of needed social medias, use these ids and do not offer channels outside it unless the user asks for another one: ${JSON.stringify(
        channels
      )}`
    : '';

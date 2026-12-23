// The connector as a public directory of MCP connectors lists it. Such
// directories set rules the full connector does not meet: no tools that
// generate images, video or audio with AI, no tool that both reads and
// writes on request (the assistant behind `ask_postra` does both), and tool
// descriptions that say what a tool does without telling the model how to
// behave. This is the same server with fewer tools and plain descriptions;
// the full set stays at /mcp for people who add the connector themselves.
// Moving and deleting a post, and the lookups of a channel, are tools of the
// directory's own (mcp.directory.actions.ts).

// Tool id -> the description shown in a directory.
export const DIRECTORY_TOOLS: Record<string, string> = {
  integrationList:
    'Lists the social channels connected to the workspace, with the id, name and platform of each.',
  integrationSchema:
    'Returns the rules and settings of one platform: the maximum post length, the media it requires and the settings a post needs.',
  listScheduledPosts:
    'Lists the posts of the workspace between two dates: drafts, scheduled, published and failed, each with its state, channel, first words, link and error, in publish order, 50 per page.',
  mediaListTool:
    'Lists the images and videos in the media library, newest first, 18 per page, optionally filtered by file name.',
  getAnalytics:
    'Returns the analytics of one connected channel for a number of days. The metrics depend on the platform.',
  integrationSchedulePostTool:
    "Creates one or more posts on connected channels as drafts, scheduled posts or posts published now. A post can carry comments or thread parts, attachments from the media library and the platform's settings.",
  uploadFromUrlTool:
    'Copies an image or a video from a public http(s) address into the media library and returns its id and hosted address.',
};

// What a client needs to know to use the tools together. It lives here, in
// the server's instructions, because a tool's description may only describe
// the tool.
export const DIRECTORY_INSTRUCTIONS = [
  'Postra schedules social media posts for the signed-in workspace.',
  'Channel ids come from integrationList. The settings a platform needs come from integrationSchema; the ids some settings take come from listPinterestBoards, listSlackChannels, listDiscordChannels and listWordpressPostTypes.',
  'Dates are ISO 8601 in UTC. Post text is HTML with each line in a <p> element.',
  'Attachments are addresses from the media library (mediaListTool or uploadFromUrlTool).',
  'A post created with type "draft" is saved without a publish action; "schedule" publishes at the given date; "now" publishes at once.',
].join(' ');

// Clips are put together by a tool only the full connector has. Without a
// word here an assistant answers that Postra cannot do it.
export const directoryInstructions = (frontendUrl = process.env.FRONTEND_URL) =>
  `${DIRECTORY_INSTRUCTIONS} Several clips from the media library become one video in Postra itself, under Studio, Video, Join clips: ${frontendUrl}/studio?mode=video. The finished video is saved to the media library and can then be attached to a post here.`;

// name -> the platform it belongs to, the channel method it runs, its title
// and its description.
export const DIRECTORY_LOOKUPS: Record<
  string,
  { platform: string; method: string; title: string; description: string }
> = {
  listPinterestBoards: {
    platform: 'pinterest',
    method: 'boards',
    title: 'List Pinterest boards',
    description:
      'Lists the boards of a connected Pinterest account, each with its id and name. A Pinterest post needs the id of the board it goes to.',
  },
  listSlackChannels: {
    platform: 'slack',
    method: 'channels',
    title: 'List Slack channels',
    description:
      'Lists the channels of a connected Slack workspace, each with its id and name. A Slack post needs the id of the channel it goes to.',
  },
  listDiscordChannels: {
    platform: 'discord',
    method: 'channels',
    title: 'List Discord channels',
    description:
      'Lists the channels of a connected Discord server, each with its id and name. A Discord post needs the id of the channel it goes to.',
  },
  listWordpressPostTypes: {
    platform: 'wordpress',
    method: 'postTypes',
    title: 'List WordPress post types',
    description:
      'Lists the post types of a connected WordPress site. A WordPress post needs one of them.',
  },
};

// What integrationSchema answers under `tools` in a directory: the lookups
// of that platform that the directory has as tools of their own, by their
// tool names. The full connector answers with every channel method a setting
// may need and runs them through triggerTool, which a directory has not got,
// so there those names promised operations nobody could call (looking up
// subreddits or Medium publications, for example).
export const directorySchemaLookups = (platform: string) =>
  Object.entries(DIRECTORY_LOOKUPS)
    .filter(([, lookup]) => lookup.platform === platform)
    .map(([name, lookup]) => ({
      description: lookup.description,
      methodName: name,
      dataSchema: [] as never[],
    }));

// Answers a directory tool changes after the shared tool ran.
const DIRECTORY_ANSWERS: Record<
  string,
  (input: any, answer: any) => unknown
> = {
  integrationSchema: (input, answer) =>
    answer && typeof answer === 'object' && answer.output
      ? {
          ...answer,
          output: {
            ...answer.output,
            tools: directorySchemaLookups(String(input?.platform ?? '')),
          },
        }
      : answer,
};

// A copy of each listed tool with its directory description, and the
// directory's own tools beside them. The shared tools stay as they are for
// the full server, annotations included: each says truthfully whether it
// reads, adds or can destroy.
export const directoryTools = <T extends object>(
  tools: Record<string, T>,
  own: Record<string, T> = {}
): Record<string, T> => ({
  ...Object.fromEntries(
    Object.entries(DIRECTORY_TOOLS)
      .filter(([id]) => tools[id])
      .map(([id, description]) => {
        const tool = tools[id] as T & {
          execute?: (input: unknown, context: unknown) => unknown;
        };
        const answer = DIRECTORY_ANSWERS[id];
        return [
          id,
          Object.assign(Object.create(Object.getPrototypeOf(tool)), tool, {
            description,
            ...(answer && typeof tool.execute === 'function'
              ? {
                  execute: async (input: unknown, context: unknown) =>
                    answer(input, await tool.execute!.call(tool, input, context)),
                }
              : {}),
          }) as T,
        ];
      })
  ),
  ...own,
});

// What an assistant shows the person when their workspace has no plan, on
// either connector. It says why there is no answer and nothing about buying
// a plan.
export const NO_PLAN =
  'This Postra workspace has no active plan. The connector works for a workspace with an active plan.';

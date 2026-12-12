import { AgentToolInterface } from '@gitroom/nestjs-libraries/chat/agent.tool.interface';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { Injectable } from '@nestjs/common';
import { checkAuth } from '@gitroom/nestjs-libraries/chat/auth.context';
import { VideoMontageService } from '@gitroom/nestjs-libraries/videos/montage/montage.service';
import { MONTAGE_LIMITS } from '@gitroom/nestjs-libraries/videos/montage/montage.plan';

@Injectable()
export class AssembleVideoTool implements AgentToolInterface {
  constructor(private _montage: VideoMontageService) {}
  name = 'assembleVideoTool';

  run() {
    return createTool({
      id: 'assembleVideoTool',
      mcp: {
        annotations: {
          title: 'Assemble Video From Clips',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
      },
      description: `Put one video together from video clips that are already in the media library: the clips play one after another in the order given, each can be cut to a part of itself and carry one line of text, and the video can end with a card showing the Brand Kit's logo and a line of text.
                    Clips come from mediaListTool (use the id or the path it returns); a clip that is not in the library yet is added first with uploadFromUrlTool or made with generateVideoTool.
                    It only starts the work, which takes a minute or two: tell the user the video is being put together and will be in their media library, with a notification, and do not wait for it or call this tool again for the same video.
                    Limits: at most ${MONTAGE_LIMITS.clips} clips, a finished video of at most ${MONTAGE_LIMITS.seconds} seconds, one video at a time per workspace.
                    To show two different lines of text over one clip, list the clip twice with different start and end.
                    It does not transcribe speech, add music, record a screen or change what is inside a clip.`,
      inputSchema: z.object({
        clips: z
          .array(
            z.object({
              id: z.string().optional().describe('The clip\'s id from mediaListTool'),
              path: z
                .string()
                .optional()
                .describe('Or the clip\'s path from mediaListTool, when the id is not known'),
              start: z
                .number()
                .min(0)
                .optional()
                .describe('Second of the clip where the part to use starts; leave out for the beginning'),
              end: z
                .number()
                .min(0)
                .optional()
                .describe('Second of the clip where the part to use ends; leave out for the end'),
              caption: z
                .string()
                .max(MONTAGE_LIMITS.captionChars)
                .optional()
                .describe('One short line of text shown over this clip, in the language of the video'),
            })
          )
          .min(1)
          .max(MONTAGE_LIMITS.clips)
          .describe('The clips in the order they play'),
        output: z
          .enum(['vertical', 'horizontal', 'square'])
          .optional()
          .describe(
            'Leave out to keep the shape of the first clip - do that unless the user asked for a shape. vertical (9:16) for Reels, TikTok and Shorts; horizontal (16:9); square (1:1)'
          ),
        fit: z
          .enum(['cover', 'contain'])
          .optional()
          .describe(
            'How a clip of another shape is framed: cover (default) fills the frame and crops the edges; contain shows the whole clip with black bars - use it for a screen recording'
          ),
        endCard: z
          .object({
            text: z
              .string()
              .max(MONTAGE_LIMITS.endCardChars)
              .optional()
              .describe('The line under the logo, a web address or a call to action'),
            seconds: z.number().optional().describe('How long the card shows; 2.5 when left out'),
          })
          .optional()
          .describe("Leave out for no end card. The logo and colours come from the workspace's Brand Kit"),
      }),
      outputSchema: z.object({
        status: z.enum(['started']),
        id: z.string(),
        seconds: z.number(),
        output: z.enum(['vertical', 'horizontal', 'square']),
        message: z.string(),
      }),
      execute: async (inputData, context) => {
        checkAuth(inputData, context);
        const org = JSON.parse(
          (context?.requestContext as any)?.get('organization') as string
        );
        const started = await this._montage.start(org.id, {
          clips: inputData.clips,
          output: inputData.output,
          fit: inputData.fit,
          endCard: inputData.endCard,
        });
        return {
          ...started,
          message: `The ${started.output} video (${started.seconds} seconds) is being put together. It takes a minute or two and will be in the media library, with a notification, when it is ready.`,
        };
      },
    });
  }
}

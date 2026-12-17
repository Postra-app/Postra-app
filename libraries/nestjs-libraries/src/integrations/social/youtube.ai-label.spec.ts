import 'reflect-metadata';
import { google } from 'googleapis';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';

jest.mock('@gitroom/nestjs-libraries/media/fetch.media.buffer', () => ({
  fetchMediaStream: async () => 'stream',
}));

import { YoutubeProvider } from '@gitroom/nestjs-libraries/integrations/social/youtube.provider';
import { YoutubeSettingsDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/youtube.settings.dto';

// YouTube's "altered or synthetic" declaration is the author's own tick.
describe('YouTube "Made with AI"', () => {
  afterEach(() => jest.restoreAllMocks());

  const statusSent = async (settings: object) => {
    const insert = jest.fn(async (_: any) => ({ data: { id: 'vid' } }));
    jest.spyOn(google, 'youtube').mockReturnValue({ videos: { insert } } as any);
    await new YoutubeProvider().post('c1', 'token', [
      {
        id: 'p1',
        message: 'Hello',
        settings: { title: 'A title', type: 'public', ...settings },
        media: [{ type: 'video', path: 'https://cdn.example.test/v.mp4', aiGenerated: true }],
      } as any,
    ]);
    return insert.mock.calls[0][0].requestBody.status;
  };

  it('is sent when the author ticked it', async () => {
    expect(await statusSent({ made_with_ai: true })).toMatchObject({ containsSyntheticMedia: true });
  });

  it.each([[{}], [{ made_with_ai: false }]])('is not sent for a video from a model: %j', async (settings) => {
    expect(await statusSent(settings)).not.toHaveProperty('containsSyntheticMedia');
  });

  it('the settings keep it', async () => {
    const settings = plainToInstance(YoutubeSettingsDto, { title: 'A title', type: 'public', made_with_ai: true });
    expect(await validate(settings, { whitelist: true })).toEqual([]);
    expect(settings.made_with_ai).toBe(true);
  });
});

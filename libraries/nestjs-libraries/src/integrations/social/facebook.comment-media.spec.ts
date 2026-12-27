import 'reflect-metadata';
import { FacebookProvider } from '@gitroom/nestjs-libraries/integrations/social/facebook.provider';

// The Graph API takes a photo in a comment, never a video. A video sent as
// attachment_url got the whole comment refused ("Can't read files").
describe('Facebook comment media', () => {
  const comment = async (message: string, paths: string[]) => {
    const provider = new FacebookProvider();
    const request = jest.spyOn(provider, 'fetch').mockResolvedValue({
      json: async () => ({ id: 'comment-1', permalink_url: 'https://fb.test/1' }),
    } as Response);

    await provider.comment(
      'page-1',
      'post-1',
      undefined,
      'token',
      [
        {
          id: 'row-1',
          message,
          settings: {} as never,
          media: paths.map((path) => ({ type: 'image' as const, path })),
        },
      ],
      {} as never
    );

    return JSON.parse(String(request.mock.calls[0][1]?.body));
  };

  it('sends the text alone when the comment has a video', async () => {
    expect(await comment('Book now', ['https://cdn.test/clip.mp4'])).toEqual({
      message: 'Book now',
    });
  });

  it('attaches the photo', async () => {
    expect(await comment('Book now', ['https://cdn.test/a.jpg'])).toEqual({
      message: 'Book now',
      attachment_url: 'https://cdn.test/a.jpg',
    });
  });

  it('takes the photo when a video comes first', async () => {
    expect(
      await comment('', ['https://cdn.test/clip.mp4', 'https://cdn.test/a.jpg'])
    ).toEqual({ message: '', attachment_url: 'https://cdn.test/a.jpg' });
  });

  it('says why a comment with only a video cannot go out', async () => {
    await expect(comment('', ['https://cdn.test/clip.mp4'])).rejects.toThrow(
      'Facebook comments can have a photo, but not a video'
    );
  });
});

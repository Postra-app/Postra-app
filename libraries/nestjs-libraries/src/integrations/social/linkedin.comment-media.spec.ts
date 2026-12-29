import 'reflect-metadata';
import { LinkedinProvider } from './linkedin.provider';
import { LinkedinPageProvider } from './linkedin.page.provider';

// The Comments API takes an image in a comment, and it requires the text. Video
// is not in its documentation. On version 202306, the one our permissions cover,
// the image goes in entity.digitalmediaAsset: LinkedIn answered 201 to it and
// 400 to entity.image, the field documented for later versions.
// https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/comments-api
describe.each([
  ['profile', () => new LinkedinProvider(), 'urn:li:person:7'],
  ['Page', () => new LinkedinPageProvider(), 'urn:li:organization:7'],
] as const)('LinkedIn %s comment media', (_name, make, actor) => {
  const comment = async (message: string, paths: string[]) => {
    const provider = make() as any;
    const upload = jest
      .spyOn(provider, 'uploadPicture')
      .mockResolvedValue('urn:li:image:abc');
    jest.spyOn(provider, 'prepareMediaBuffer').mockResolvedValue(Buffer.from('x'));
    const request = jest.spyOn(provider, 'fetch').mockResolvedValue({
      json: async () => ({ object: 'urn:li:activity:1' }),
    } as any);
    await provider.comment(
      '7',
      'urn:li:share:1',
      undefined,
      'token',
      [{ id: 'row-1', message, settings: {}, media: paths.map((path) => ({ type: 'image', path })) }],
      {}
    );
    const [, init] = request.mock.calls[0] as any;
    return { body: JSON.parse(init.body), headers: init.headers, uploads: upload.mock.calls.length };
  };

  it('sends the photo with the text', async () => {
    const { body, uploads } = await comment('Book now', ['https://cdn.test/a.jpg']);
    expect(uploads).toBe(1);
    expect(body).toEqual({
      actor,
      object: 'urn:li:share:1',
      message: { text: 'Book now' },
      content: [
        { entity: { digitalmediaAsset: 'urn:li:digitalmediaAsset:abc' } },
      ],
    });
  });

  // On 202611 LinkedIn refuses every comment from our channels: 403 "Not
  // enough permissions to access: partnerApiSocialActions.CREATE.20261101".
  it('creates the comment on the version our permissions cover', async () => {
    for (const paths of [[], ['https://cdn.test/a.jpg']]) {
      const { headers } = await comment('Book now', paths);
      expect(headers['LinkedIn-Version']).toBe('202306');
    }
  });

  it('sends the text alone without a photo, and for a video saved earlier', async () => {
    for (const paths of [[], ['https://cdn.test/clip.mp4']]) {
      const { body, uploads } = await comment('Book now', paths);
      expect(uploads).toBe(0);
      expect(body).not.toHaveProperty('content');
    }
  });

  it('says why a comment without text cannot go out', async () => {
    await expect(comment(' ', ['https://cdn.test/a.jpg'])).rejects.toThrow(
      'A LinkedIn comment needs text.'
    );
  });

  it('checks the files of a comment before it is scheduled', async () => {
    const files = (...names: string[]) => names.map((n) => ({ path: `https://cdn.test/${n}` }));
    const check = (...names: string[]) => make().checkValidity([[], files(...names)], {});
    await expect(check('a.jpg')).resolves.toBe(true);
    await expect(check('a.jpg', 'b.jpg')).resolves.toBe('A LinkedIn comment can have one photo.');
    await expect(check('clip.mp4')).resolves.toBe(
      'A LinkedIn comment can have a photo, but not a video or a document.'
    );
  });
});

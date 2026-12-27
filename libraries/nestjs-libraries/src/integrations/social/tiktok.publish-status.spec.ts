import { TiktokProvider } from './tiktok.provider';

// TikTok's publish/status/fetch answers publicaly_available_post_id as an
// int64 array. JSON.parse rounds anything past 2^53, so the stored release id
// and the post link lost their last digits (upstream 634c6da1). Posts that
// finish moderation after publishing keep the publish id; resolveReleaseId
// turns it into the real post id and link later (upstream bcbc1195, da7f7a18,
// 4637a519).
describe('TikTok publish status', () => {
  const realFetch = global.fetch;
  // 19 digits, past Number.MAX_SAFE_INTEGER: JSON.parse gives ...011000
  const publicId = '7558123456789011234';

  const respondRaw = (raw: string) => {
    global.fetch = jest.fn(
      async () =>
        new Response(raw, {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
    ) as any;
  };

  // Shape from TikTok's Content Posting API reference (post/publish/status/fetch).
  const complete = (ids: string) =>
    `{"data":{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":[${ids}],"uploaded_bytes":0},"error":{"code":"ok","message":"","log_id":"20261009"}}`;

  afterEach(() => {
    global.fetch = realFetch;
  });

  it('keeps every digit of the public post id after publishing', async () => {
    respondRaw(complete(publicId));

    const result = await (new TiktokProvider() as any).uploadedVideoSuccess(
      'postra.co.uk',
      'v_pub_url~v2-1.123',
      'act.ok'
    );

    expect(result.id).toBe(publicId);
    expect(result.url).toBe(
      `https://www.tiktok.com/@postra.co.uk/video/${publicId}`
    );
  });

  it('keeps the publish id and links the profile while moderation is pending', async () => {
    respondRaw(complete(''));

    const result = await (new TiktokProvider() as any).uploadedVideoSuccess(
      'postra.co.uk',
      'v_pub_url~v2-1.123',
      'act.ok'
    );

    expect(result).toEqual({
      id: 'v_pub_url~v2-1.123',
      url: 'https://www.tiktok.com/@postra.co.uk',
    });
  });

  describe('resolveReleaseId', () => {
    const integration = { profile: 'postra.co.uk' } as any;

    it.each([
      ['v_pub_url~v2-1.123', 'video'],
      ['v_pub_file~v2-1.123', 'video'],
      ['p_pub_url~v2-1.123', 'photo'],
    ])('resolves %s to the full public id and its %s link', async (releaseId, kind) => {
      respondRaw(complete(publicId));

      await expect(
        new TiktokProvider().resolveReleaseId('act.ok', releaseId, integration)
      ).resolves.toEqual({
        postId: publicId,
        releaseURL: `https://www.tiktok.com/@postra.co.uk/${kind}/${publicId}`,
      });
    });

    it('leaves an already resolved id alone without asking TikTok', async () => {
      respondRaw(complete(publicId));

      await expect(
        new TiktokProvider().resolveReleaseId('act.ok', publicId, integration)
      ).resolves.toBeUndefined();
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('has nothing to resolve while TikTok has no public id yet', async () => {
      respondRaw(complete(''));

      await expect(
        new TiktokProvider().resolveReleaseId(
          'act.ok',
          'v_pub_url~v2-1.123',
          integration
        )
      ).resolves.toBeUndefined();
    });
  });

  it('queries video analytics with the full id', async () => {
    respondRaw('{"data":{"videos":[{"id":"x","view_count":5}]}}');

    await new TiktokProvider().postAnalytics('i1', 'act.ok', publicId, 7);

    const body = JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);
    expect(body.filters.video_ids).toEqual([publicId]);
  });
});

// An oversized photo is made smaller when the post publishes
// (accepted-images.spec.ts), so saving does not refuse it.
describe('TikTok media size', () => {
  it('takes a carousel with a photo over 1080 px without measuring it', async () => {
    const provider = new TiktokProvider();
    const measure = jest.spyOn(provider as any, 'getImageDimensions');
    await expect(
      provider.checkValidity([
        [{ path: 'https://cdn/a.jpg' }, { path: 'https://cdn/b.jpg' }] as any,
      ])
    ).resolves.toBe(true);
    expect(measure).not.toHaveBeenCalled();
  });

  it('explains picture_size_check_failed with the limits TikTok enforces', () => {
    expect(
      new TiktokProvider().handleErrors(
        '{"data":{"status":"FAILED","fail_reason":"picture_size_check_failed"}}'
      )?.value
    ).toBe(
      'Media size not supported by TikTok: images up to 1080x1920 pixels, videos at least 360px on both sides'
    );
  });
});

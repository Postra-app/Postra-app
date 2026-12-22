import 'reflect-metadata';
import { uploadWithRetry } from '@gitroom/nestjs-libraries/integrations/social/x.provider';

// Upstream d67137b64: a media upload X answered with a passing server error
// failed the whole post; only "too many requests" was worth another try.

const refused = (code: number, rateLimitError = false) =>
  Object.assign(new Error(`Request failed with code ${code}`), { code, rateLimitError });

describe('X media upload', () => {
  it.each([500, 502, 503, 504, 429])('is tried again after a %i', async (code) => {
    const waits: number[] = [];
    const upload = jest
      .fn()
      .mockRejectedValueOnce(refused(code))
      .mockRejectedValueOnce(refused(code))
      .mockResolvedValue('media-id');
    await expect(
      uploadWithRetry(upload, async (ms) => void waits.push(ms))
    ).resolves.toBe('media-id');
    expect(upload).toHaveBeenCalledTimes(3);
    // A little longer each time.
    expect(waits).toEqual([5000, 10000]);
  });

  it('gives up after three more tries, with the last error', async () => {
    const upload = jest.fn().mockRejectedValue(refused(503));
    await expect(uploadWithRetry(upload, async () => undefined)).rejects.toMatchObject({ code: 503 });
    expect(upload).toHaveBeenCalledTimes(4);
  });

  it('is not tried again after an answer that will not change', async () => {
    for (const code of [400, 401, 403, 413]) {
      const upload = jest.fn().mockRejectedValue(refused(code));
      await expect(uploadWithRetry(upload, async () => undefined)).rejects.toMatchObject({ code });
      expect(upload).toHaveBeenCalledTimes(1);
    }
  });
});

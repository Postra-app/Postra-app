/**
 * @jest-environment jsdom
 */
import i18next from '../translation/i18next';
import { messageKey, messageReason, noteRefusedRequest } from './message.reason';

// A report that names only the page cannot tell whether anything has to be
// repaired. Every message is named by the key of its text.
describe('naming a message by the text it was made of', () => {
  beforeAll(async () => {
    if (!i18next.isInitialized) {
      await new Promise((resolve) => i18next.on('initialized', resolve));
    }
    await i18next.loadLanguages(['en', 'pl']);
  });
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('names a text i18next produced, in any language', () => {
    const en = i18next.t('media_delete_failed', { lng: 'en' });
    const pl = i18next.t('media_delete_failed', { lng: 'pl' });
    expect(pl).not.toBe(en);
    expect(messageKey(en)).toBe('media_delete_failed');
    expect(messageKey(pl)).toBe('media_delete_failed');
  });

  it('names a text that is not in the catalogue by its key too', () => {
    const text = i18next.t('only_in_the_code', 'Only the code has this text');
    expect(messageKey(text)).toBe('only_in_the_code');
  });

  it('names a message with the answer of the server after our text', () => {
    const text = i18next.t('post_delete_failed', { lng: 'en' });
    expect(messageReason(`${text}: alice@example.com is not allowed`)).toBe(
      'post_delete_failed'
    );
  });

  it('names a message whose placeholder the code filled in itself', () => {
    const text = i18next.t('video_saved_to_library_many', { lng: 'en' });
    expect(text).toContain('{n}');
    expect(messageKey(text.replace('{n}', '4'))).toBe(
      'video_saved_to_library_many'
    );
  });

  it('never repeats a text that is not ours', () => {
    expect(messageReason('alice@example.com was refused')).toBe('no_key');
    // English text used as a key, as some old calls do.
    i18next.t('Write to alice@example.com', 'Write to alice@example.com');
    expect(messageReason('Write to alice@example.com')).toBe('no_key');
    expect(messageReason(undefined)).toBe('no_key');
  });

  it('adds the request the API refused just before, and only then', () => {
    const text = i18next.t('media_delete_failed', { lng: 'en' });
    noteRefusedRequest({ status: 500, method: 'DELETE' });
    expect(messageReason(text)).toBe('media_delete_failed.after_http_500_DELETE');
    expect(messageReason(text, false)).toBe('media_delete_failed');
    // Two different refusals: nobody can say which one it was about.
    noteRefusedRequest({ status: 429, method: 'GET' });
    expect(messageReason(text)).toBe('media_delete_failed');
    jest.setSystemTime(Date.now() + 6000);
    noteRefusedRequest({ status: 429, method: 'GET' });
    expect(messageReason(text)).toBe('media_delete_failed.after_http_429_GET');
    jest.setSystemTime(Date.now() + 6000);
    expect(messageReason(text)).toBe('media_delete_failed');
  });
});

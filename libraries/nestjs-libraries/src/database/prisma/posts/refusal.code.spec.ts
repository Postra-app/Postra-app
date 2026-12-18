import { PostCheck, refusalCode } from './refusal.code';

const fine: PostCheck = {
  identifier: 'instagram',
  emptyContent: false,
  valid: true,
  settingsField: '',
  errors: true,
  checkFailed: false,
  tooLong: false,
};

describe('refusalCode', () => {
  it('is empty when nothing was refused', () => {
    expect(refusalCode(fine)).toBeNull();
  });

  it('names the reason and the platform', () => {
    expect(refusalCode({ ...fine, emptyContent: true })).toBe(
      'instagram.empty'
    );
    expect(refusalCode({ ...fine, tooLong: true })).toBe('instagram.too_long');
    expect(
      refusalCode({ ...fine, valid: false, settingsField: 'post_type' })
    ).toBe('instagram.settings.post_type');
    expect(
      refusalCode({ ...fine, errors: 'Should have at least one media' })
    ).toBe('instagram.media.should_have_at_least_one_media');
  });

  it('is one code for one reason, whatever the numbers', () => {
    const over = (n: number) =>
      refusalCode({ ...fine, errors: `You have ${n}, so remove ${n - 20}.` });
    expect(over(22)).toBe(over(35));
  });

  it('keeps nothing of an error that the check itself threw', () => {
    expect(
      refusalCode({
        ...fine,
        errors: 'fetch failed for alice@example.com',
        checkFailed: true,
      })
    ).toBe('instagram.media.check_failed');
  });

  it('fits what the report accepts', () => {
    const code = refusalCode({
      ...fine,
      identifier: 'instagram-standalone',
      errors: 'Very long words '.repeat(20),
    })!;
    expect(`_agents_:x.${code}`).toMatch(/^[A-Za-z0-9_.:-]{1,120}$/);
  });
});

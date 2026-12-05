import dayjs from 'dayjs';
import { AuthService as AuthChecker } from '@gitroom/helpers/auth/auth.service';

jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: {},
}));

import { AuthService } from './auth.service';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';

const service = () =>
  new AuthService({} as any, {} as any, {} as any, {} as any, {} as any);

/**
 * An invitation is a JWT in a link. Accepting one checked the
 * signature and a `timeLimit`, and a token with no `timeLimit` passed as never
 * expiring: every token Postra signs (a session, a reset link, an extension
 * token) read as an invitation that never runs out. Invitations now say what
 * they are, and one without an expiry is not one.
 */
describe('invitation tokens', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = 'test-secret';
    // The invitation link is built on it; CI has no .env.
    process.env.FRONTEND_URL = 'https://app.postra.co.uk';
  });

  const invite = (extra: Record<string, unknown> = {}) =>
    AuthChecker.signJWT({
      purpose: 'invite',
      email: 'new@example.com',
      role: 'USER',
      orgId: 'org-1',
      id: 'abcde',
      timeLimit: dayjs().add(1, 'hour').format('YYYY-MM-DD HH:mm:ss'),
      ...extra,
    });

  it('accepts an invitation within its hour', () => {
    expect(service().getOrgFromCookie(invite())).toMatchObject({
      orgId: 'org-1',
      role: 'USER',
    });
  });

  it('refuses an expired invitation', () => {
    const expired = invite({
      timeLimit: dayjs().subtract(1, 'minute').format('YYYY-MM-DD HH:mm:ss'),
    });
    expect(service().getOrgFromCookie(expired)).toBe(false);
  });

  it('refuses a token without an expiry', () => {
    const { timeLimit: _t, ...rest } = AuthChecker.verifyJWT(invite()) as any;
    const noExpiry = AuthChecker.signJWT({
      purpose: rest.purpose,
      orgId: rest.orgId,
      role: rest.role,
      id: rest.id,
    });
    expect(service().getOrgFromCookie(noExpiry)).toBe(false);
  });

  it('refuses a token that is not an invitation', () => {
    const session = AuthChecker.signJWT({
      id: 'u1',
      orgId: 'org-1',
      role: 'ADMIN',
      timeLimit: dayjs().add(1, 'hour').format('YYYY-MM-DD HH:mm:ss'),
    });
    expect(service().getOrgFromCookie(session)).toBe(false);
  });

  it('issues invitations that say what they are', async () => {
    const org = new OrganizationService(
      {} as any,
      { sendEmail: jest.fn() } as any
    );
    const { url } = await org.inviteTeamMember('org-1', {
      email: 'new@example.com',
      role: 'USER',
      sendEmail: false,
    });
    const token = new URL(url).searchParams.get('org')!;
    expect((AuthChecker.verifyJWT(token) as any).purpose).toBe('invite');
  });

  // An hour ran out before most people opened the email.
  it('issues invitations that work for 7 days, and the email says so', async () => {
    const sendEmail = jest.fn();
    const org = new OrganizationService({} as any, { sendEmail } as any);
    const { url } = await org.inviteTeamMember('org-1', {
      email: 'new@example.com',
      role: 'USER',
      sendEmail: true,
    });
    const token = new URL(url).searchParams.get('org')!;
    const { timeLimit } = AuthChecker.verifyJWT(token) as any;
    const days = dayjs(timeLimit).diff(dayjs(), 'hour') / 24;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThanOrEqual(7);
    expect(sendEmail.mock.calls[0][2]).toContain('This link works for 7 days.');

    // Still good after six days.
    const later = dayjs().add(6, 'day');
    jest.useFakeTimers({ now: later.toDate() });
    try {
      expect(service().getOrgFromCookie(token)).toMatchObject({ orgId: 'org-1' });
    } finally {
      jest.useRealTimers();
    }
  });

  // A mailed invitation opened in a browser signed in to another account said
  // "expired, already used, or you are already a member" (E2E-11-420), and
  // anyone the mail was forwarded to could join with it.
  describe('who an invitation is for', () => {
    const mailed = async (email: string, sendEmail: boolean) => {
      const org = new OrganizationService({} as any, { sendEmail: jest.fn() } as any);
      const { url } = await org.inviteTeamMember('org-1', { email, role: 'USER', sendEmail });
      return service().getOrgFromCookie(new URL(url).searchParams.get('org')!) as any;
    };

    it('a mailed invitation is for the address it was mailed to, in any case', async () => {
      const invite = await mailed('New@Example.com', true);
      expect(service().invitationIsForAnotherAddress(invite, 'someone@example.com')).toBe(true);
      expect(service().invitationIsForAnotherAddress(invite, 'new@example.com ')).toBe(false);
    });

    it('a copied link is for whoever it is given to', async () => {
      expect(
        service().invitationIsForAnotherAddress(await mailed('', false), 'someone@example.com')
      ).toBe(false);
      // An address typed before the box was unticked is not where the link went.
      expect(
        service().invitationIsForAnotherAddress(await mailed('new@example.com', false), 'someone@example.com')
      ).toBe(false);
    });
  });
});

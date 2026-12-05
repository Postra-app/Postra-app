// The controller reaches every provider; nostr-tools ships ESM that jest does
// not parse. Nothing here touches a provider.
jest.mock('nostr-tools', () => ({
  getPublicKey: jest.fn(),
  Relay: class {},
  finalizeEvent: jest.fn(),
  SimplePool: class {},
}));
jest.mock('isomorphic-dompurify', () => ({
  __esModule: true,
  default: { sanitize: (v: string) => v },
}));
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: { del: jest.fn(async () => 1) },
}));

import dayjs from 'dayjs';
import { AuthService as AuthChecker } from '@gitroom/helpers/auth/auth.service';
import { AuthService } from '@gitroom/backend/services/auth/auth.service';
import { UsersController } from './users.controller';

// A mailed invitation opened in a browser signed in to another account said
// "expired, already used, or you are already a member" (E2E-11-420): the page
// now says it was sent to another address, and the join is refused for that
// account too, not only hidden.
describe('UsersController invitations for another address', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = 'test-secret';
  });

  const token = (sendEmail: boolean) =>
    AuthChecker.signJWT({
      purpose: 'invite',
      email: 'invited@example.com',
      role: 'USER',
      orgId: 'org-1',
      id: 'abcde',
      sendEmail,
      timeLimit: dayjs().add(1, 'day').format('YYYY-MM-DD HH:mm:ss'),
    });

  const controller = () => {
    const addUserToOrg = jest.fn(async () => ({ organizationId: 'org-1' }));
    const self = {
      _authService: new AuthService({} as any, {} as any, {} as any, {} as any, {} as any),
      _orgService: {
        getOrgById: jest.fn(async () => ({ id: 'org-1', name: 'Agency' })),
        addUserToOrg,
      },
    };
    return { self, addUserToOrg };
  };

  const response = () => {
    const res: any = { body: undefined };
    res.status = () => res;
    res.json = (body: unknown) => {
      res.body = body;
      return res;
    };
    return res;
  };

  const other = { id: 'u2', email: 'someone@example.com' } as any;
  const invited = { id: 'u1', email: 'Invited@example.com' } as any;
  const proto = UsersController.prototype as any;

  it('the preview says the invitation is for another address', async () => {
    const { self } = controller();
    expect(await proto.invitePreview.call(self, other, token(true))).toEqual({
      valid: false,
      reason: 'other_email',
    });
    expect(await proto.invitePreview.call(self, invited, token(true))).toMatchObject({
      valid: true,
      organization: 'Agency',
    });
  });

  it('joining with another account is refused and adds no one', async () => {
    const { self, addUserToOrg } = controller();
    const res = response();
    await proto.joinOrg.call(self, other, token(true), res);
    expect(res.body).toEqual({ id: null, reason: 'other_email' });
    expect(addUserToOrg).not.toHaveBeenCalled();
  });

  it('a copied link still lets whoever has it join', async () => {
    const { self, addUserToOrg } = controller();
    const res = response();
    await proto.joinOrg.call(self, other, token(false), res);
    expect(res.body).toEqual({ id: 'org-1' });
    expect(addUserToOrg).toHaveBeenCalledTimes(1);
  });
});

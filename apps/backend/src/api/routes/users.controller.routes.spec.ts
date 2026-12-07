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

import { PATH_METADATA } from '@nestjs/common/constants';
import { UsersController } from './users.controller';
import { PublicController } from './public.controller';

const routes = (controller: { prototype: object }) => {
  const proto = controller.prototype as any;
  return Object.getOwnPropertyNames(proto)
    .map((name) => Reflect.getMetadata(PATH_METADATA, proto[name]))
    .filter(Boolean);
};

// Upstream 668c97117: /user/agent-media-sso signed the organization id and
// name with a third-party key and sent the user to agent-media.ai. Nothing in
// Postra calls it and the key was never set; the route is gone.
describe('UsersController routes', () => {
  it('has no agent-media-sso route', () => {
    const paths = routes(UsersController);
    expect(paths).toContain('/self');
    expect(paths).not.toContain('/agent-media-sso');
  });
});

// /user/t and /public/t only fed Meta's pixel (Conversions API), which is
// not part of Postra.
describe('pixel tracking routes', () => {
  it('are gone from /user and /public', () => {
    expect(routes(UsersController)).not.toContain('/t');
    const publicPaths = routes(PublicController);
    expect(publicPaths).toContain('/csp-report');
    expect(publicPaths).not.toContain('/t');
  });
});

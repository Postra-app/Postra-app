// The real redirect() stops the render by throwing; so does this one.
jest.mock('next/navigation', () => ({
  redirect: jest.fn((to: string) => {
    throw new Error(`redirect to ${to}`);
  }),
  usePathname: () => '/launches',
}));
jest.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, text: string) => text,
}));
jest.mock('@gitroom/react/helpers/variable.context', () => ({
  useVariables: () => ({ isGeneral: true, billingEnabled: true }),
}));
jest.mock('@gitroom/frontend/components/layout/user.context', () => ({
  useUser: () => undefined,
}));
jest.mock('@gitroom/frontend/components/new-layout/menu-item', () => ({
  MenuItem: () => null,
}));
jest.mock(
  '@gitroom/frontend/components/third-parties/third-party.component',
  () => ({ ThirdPartyComponent: () => 'the integrations page' })
);

import { THIRD_PARTY_PAGE_ENABLED } from './third-party.page';

const customer = { isSuperAdmin: false, role: 'ADMIN' };

// The app as built with the switch set one way or the other.
const build = async (enabled: boolean) => {
  jest.resetModules();
  jest.doMock(
    '@gitroom/frontend/components/third-parties/third-party.page',
    () => ({ THIRD_PARTY_PAGE_ENABLED: enabled })
  );
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { redirect } = await import('next/navigation');
  const { default: Page } = await import(
    '@gitroom/frontend/app/(app)/(site)/third-party/page'
  );
  const { useMenuItem } = await import(
    '@gitroom/frontend/components/layout/top.menu'
  );
  const { canSeeMenuEntry } = await import(
    '@gitroom/frontend/components/layout/menu.visibility'
  );

  const MenuPaths = () => {
    const { all } = useMenuItem();
    return (
      <>
        {all
          .filter((entry) => canSeeMenuEntry(entry, customer, true))
          .map((entry) => entry.path)
          .join(' ')}
      </>
    );
  };

  return {
    menu: renderToStaticMarkup(<MenuPaths />).split(' '),
    open: async () => renderToStaticMarkup(await Page()),
    redirect: redirect as unknown as jest.Mock,
  };
};

// The menu had no entry for /third-party, but the address still opened the
// page, with its "Add" cards for services Postra does not offer, for anyone
// signed in.
describe('the Integrations page', () => {
  it('is off as shipped', () => {
    expect(THIRD_PARTY_PAGE_ENABLED).toBe(false);
  });

  it('while off, is not in the menu and its address goes to the calendar', async () => {
    const app = await build(false);
    expect(app.menu).toContain('/launches');
    expect(app.menu).not.toContain('/third-party');
    await expect(app.open()).rejects.toThrow('redirect to /launches');
    expect(app.redirect).toHaveBeenCalledWith('/launches');
  });

  it('while on, is in the menu and opens', async () => {
    const app = await build(true);
    expect(app.menu).toContain('/third-party');
    expect(await app.open()).toContain('the integrations page');
    expect(app.redirect).not.toHaveBeenCalled();
  });
});

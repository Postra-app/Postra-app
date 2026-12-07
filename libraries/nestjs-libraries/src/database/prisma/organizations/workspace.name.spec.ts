import { workspaceName } from './workspace.name';

describe('the name of a new workspace', () => {
  it('is the company the person typed, without the spaces around it', () => {
    expect(workspaceName('  Example Ltd ', 'owner@example.com')).toBe('Example Ltd');
  });

  it.each([undefined, null, '', '   '])(
    'without a company (%j) it is the part of the address before the @',
    (company) => {
      expect(workspaceName(company, 'jane.smith@example.com')).toBe('jane.smith');
    }
  );

  it('without a company or an address it is "My workspace"', () => {
    expect(workspaceName('', '')).toBe('My workspace');
    expect(workspaceName(undefined, undefined)).toBe('My workspace');
  });

  it('never runs past the length the sign-up allows', () => {
    expect(workspaceName('x'.repeat(200), '')).toHaveLength(128);
    expect(workspaceName('', `${'y'.repeat(200)}@example.com`)).toHaveLength(128);
  });
});

import { providerLabel } from './sign-in-address';

// The label goes into the HTML of the "connected" mail and can come from a
// request (the provider in the route). Only fixed names ever come out.
describe('providerLabel', () => {
  it('names Google and Apple', () => {
    expect(providerLabel('GOOGLE')).toBe('Google');
    expect(providerLabel('APPLE')).toBe('Apple');
  });

  it('never echoes anything else into a mail', () => {
    for (const value of ['<img src=x onerror=alert(1)>', 'GITHUB', '', 'google']) {
      expect(providerLabel(value)).toBe('your sign-in provider');
    }
  });
});

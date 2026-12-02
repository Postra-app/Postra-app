import fs from 'fs';
import path from 'path';

// Dev.to publishes one article: the backend sends only the first part, so an
// "Add comment" part in the composer would be dropped without a word.
describe('Dev.to composer', () => {
  const source = fs.readFileSync(path.join(__dirname, 'devto.provider.tsx'), 'utf8');

  it('offers no comments or extra posts', () => {
    expect(source).toMatch(/\n\s*comments: false,/);
  });

  it('allows as much text as the provider takes', () => {
    const provider = fs.readFileSync(
      path.join(
        __dirname,
        '../../../../../../../libraries/nestjs-libraries/src/integrations/social/dev.to.provider.ts'
      ),
      'utf8'
    );
    const limit = provider.match(/maxLength\(\) \{\s*return (\d+);/)![1];
    expect(source).toContain(`maximumCharacters: ${limit},`);
  });
});

import fs from 'fs';
import path from 'path';

// WordPress publishes one post: the backend sends only the first part, so an
// "Add post" part in the composer would be dropped without a word.
describe('WordPress composer', () => {
  const source = fs.readFileSync(path.join(__dirname, 'wordpress.provider.tsx'), 'utf8');

  it('offers no comments or extra posts', () => {
    expect(source).toMatch(/\n\s*comments: false,/);
  });
});

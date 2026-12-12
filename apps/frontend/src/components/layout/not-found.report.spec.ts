import { readdirSync } from 'fs';
import { join } from 'path';
import { APP_SEGMENTS } from '@gitroom/react/helpers/report.feature';

// A page address in a feature event keeps only the app's own words
// (APP_SEGMENTS); anything else in it could be somebody's data. A new page
// whose folder is not in the list would be reported as ":x" - this fails
// until the folder's name is added.
const appDir = join(__dirname, '../../app');

const staticSegments = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
      const below = staticSegments(join(dir, entry.name));
      // Route groups "(app)", dynamic "[id]", private "_x" and dot folders
      // are not part of an address a customer sees.
      return /^[a-z][a-z-]*$/.test(entry.name) ? [entry.name, ...below] : below;
    });

describe('the app words a reported page address may keep', () => {
  it('lists every folder under app/', () => {
    const missing = [...new Set(staticSegments(appDir))].filter(
      (segment) => !APP_SEGMENTS.has(segment)
    );
    expect(missing).toEqual([]);
  });
});

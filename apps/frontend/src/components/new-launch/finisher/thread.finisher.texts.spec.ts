import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

const locales = join(
  process.cwd(),
  'libraries/react-shared-libraries/src/translation/locales'
);

// The finisher is the last post of the thread, on X and on Threads, so it must
// not send people to a tweet below it: there is none.
describe('the text that ends a thread', () => {
  it.each(readdirSync(locales).filter((l) => !l.includes('.')))('%s', (language) => {
    const { that_a_wrap: text, add_a_thread_finisher: label } = JSON.parse(
      readFileSync(join(locales, language, 'translation.json'), 'utf8')
    );
    expect(text).toContain('@{{username}}');
    expect(text).not.toMatch(/tweet|\bRT\b|tuit|твит|ツイート|트윗|推文|تغريد|ציוץ/i);
    expect(label).toBeTruthy();
  });
});

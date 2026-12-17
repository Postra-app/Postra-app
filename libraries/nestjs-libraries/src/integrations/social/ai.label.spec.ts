import { readFileSync } from 'fs';
import { join } from 'path';

// The "Made with AI" label is the author's choice on every channel. Postra
// records where a file came from, and never labels a post because of it.
// Read as source: the providers pull the whole integration manager into a test.
const provider = (name: string) =>
  readFileSync(join(__dirname, `${name}.provider.ts`), 'utf8');

describe('the AI label is never added by Postra', () => {
  it.each(['facebook', 'instagram', 'threads', 'tiktok', 'youtube', 'x'])(
    '%s does not look at where the file came from',
    (name) => {
      expect(provider(name)).not.toMatch(/aiGenerated|AiGeneratedMedia|containsSyntheticMedia/);
    }
  );

  it('TikTok sends the switch as the author left it', () => {
    expect(provider('tiktok')).toContain(
      'is_aigc: !!firstPost.settings.video_made_with_ai,'
    );
  });
});

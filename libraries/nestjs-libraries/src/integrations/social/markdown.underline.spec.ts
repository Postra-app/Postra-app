import 'reflect-metadata';
import { readFileSync } from 'fs';
import { join } from 'path';
import { DiscordProvider } from './discord.provider';
import { DevToProvider } from './dev.to.provider';

// Only Discord reads "__text__" as underline; on DEV it is bold.
describe('Markdown underline', () => {
  it('is on for Discord only', () => {
    expect(new DiscordProvider().markdownUnderline).toBe(true);
    expect((new DevToProvider() as any).markdownUnderline).toBeUndefined();
  });

  it('reaches the conversion at publish time', () => {
    const activity = readFileSync(
      join(__dirname, '../../../../../apps/orchestrator/src/activities/post.activity.ts'),
      'utf8'
    );
    expect(activity.match(/getIntegration\.mentionFormat,\s*getIntegration\.markdownUnderline/g)).toHaveLength(2);
  });
});

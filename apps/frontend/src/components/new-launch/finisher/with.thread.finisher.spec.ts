import { readFileSync } from 'fs';
import { join } from 'path';
import { withThreadFinisher } from './with.thread.finisher';

describe('thread finisher', () => {
  const parts = [{ id: 'a', content: '<p>One</p>' }];

  it('is the last post of the thread', () => {
    const { settings, values } = withThreadFinisher(
      { active_thread_finisher: true, thread_finisher: '<p>The end</p>', who_can_reply_post: 'everyone' },
      parts,
      true
    );
    expect(values).toEqual([
      parts[0],
      { content: '<p>The end</p>', delay: 0, media: [] },
    ]);
    // Kept, the switch would add the closing post again on the next save.
    expect(settings).toEqual({ who_can_reply_post: 'everyone' });
  });

  it('keeps the lines of the suggested text, and its characters', () => {
    const { values } = withThreadFinisher(
      { active_thread_finisher: true, thread_finisher: "That's it!\n\nA < B & C\n" },
      parts,
      true
    );
    expect((values[1] as any).content).toBe(
      "<p>That's it!</p><p></p><p>A &lt; B &amp; C</p>"
    );
  });

  it.each([
    ['switched off', { active_thread_finisher: false, thread_finisher: 'x' }, true],
    ['empty', { active_thread_finisher: true, thread_finisher: '<p>&nbsp;</p>' }, true],
    ['only spaces', { active_thread_finisher: true, thread_finisher: ' \n ' }, true],
    ['an empty line', { active_thread_finisher: true, thread_finisher: '<p></p><p> &nbsp;</p>' }, true],
    ['a channel without replies', { active_thread_finisher: true, thread_finisher: 'x' }, false],
    ['no settings', undefined, true],
  ])('adds nothing: %s', (_, settings, takes) => {
    expect(withThreadFinisher(settings as any, parts, takes as boolean).values).toBe(parts);
  });

  it('is what the composer saves', () => {
    const modal = readFileSync(join(__dirname, '../manage.modal.tsx'), 'utf8');
    expect(modal).toContain('withThreadFinisher(');
  });
});

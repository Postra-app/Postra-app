import {
  brandedDraftRule,
  confirmationCardRule,
  schedulingRule,
} from '@gitroom/nestjs-libraries/chat/agent-instructions';

// Through MCP (ask_postra) there is no second turn, so "ask the
// user to confirm" meant nothing could ever be scheduled that way.
describe('the scheduling rule of the assistant', () => {
  it('in the app chat, asks the person to confirm before scheduling', () => {
    const rule = schedulingRule(true);
    expect(rule).toContain('ask the user confirmation');
    expect(rule).not.toContain('MCP');
  });

  it('through MCP, schedules a complete request and names what is missing otherwise', () => {
    const rule = schedulingRule(false);
    expect(rule).toContain('MCP');
    expect(rule).toContain('schedule it without asking for confirmation');
    expect(rule).toContain('channel, the date and time, and the text');
    expect(rule).toContain('say exactly what is missing');
    // Moving and deleting need the Approve card, which only the app chat
    // shows: through MCP there is nowhere to approve, so the assistant must
    // not offer it and must say where it can be done.
    expect(rule).toContain('cannot move or delete a post through MCP');
    expect(rule).toContain('Postra calendar');
    expect(rule).not.toContain('approve it in Postra');
  });
});

// Nightly canary 2026-10-15/16: after Decline, asking again got "the card is
// already open" because the rule said not to call the tool while a card was
// open, and the model cannot see a click.
describe('the confirmation card rule of the assistant', () => {
  it('asks for a new card every time the user asks again', () => {
    const rule = confirmationCardRule(true);
    expect(rule).toContain('call the tool again and show a new card');
    expect(rule).toContain('never answer that a card is already open');
    expect(rule).not.toMatch(/do not call the tool again/i);
  });

  it('through MCP, leaves moving and deleting to the scheduling rule', () => {
    expect(confirmationCardRule(false)).toBe('');
  });
});

// Production 2026-12-04: "12 posts on 4 channels, save them as drafts" opened
// the composer for each of the 48 posts, one after the other, and saved none.
describe('what the assistant does after createBrandedDraft', () => {
  it('in the app chat, saves drafts with the schedule tool and keeps the composer for one post', () => {
    const rule = brandedDraftRule(true);
    expect(rule).toContain('integrationSchedulePostTool');
    expect(rule).toContain('type "draft" for drafts');
    expect(rule).toContain('all the posts in one call');
    expect(rule).toContain('Do not open the composer for them');
    expect(rule).toContain('Never use the composer for several posts at once');
    expect(rule).toContain('a single post');
  });

  it('through MCP, never mentions the composer, which exists only in the app', () => {
    const rule = brandedDraftRule(false);
    expect(rule).toContain('type "draft" for drafts');
    expect(rule).not.toContain('manualPosting');
  });
});

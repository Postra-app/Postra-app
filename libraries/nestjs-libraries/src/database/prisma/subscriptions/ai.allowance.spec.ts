import { describeAiAllowance } from './ai.allowance';

describe('describeAiAllowance', () => {
  it('gives what the plan includes, what is used and what is left, with the day it starts again', () => {
    expect(
      describeAiAllowance({
        tier: 'STANDARD',
        images: { credits: 72, limit: 75 },
        videos: { credits: 15, limit: 15 },
        questions: { credits: 2100, limit: 2200 },
        nextPeriodStart: new Date('2026-12-28T10:15:00Z'),
      })
    ).toEqual({
      plan: 'Starter',
      trial: false,
      images: { included: 75, used: 3, left: 72 },
      videoClips: { included: 15, used: 0, left: 15 },
      writing: 'not limited',
      // The fair-use number behind the assistant is not a number we show.
      assistantQuestions: 'not limited',
      startsAgainOn: '2026-12-28',
      note: expect.stringContaining('start again'),
    });
  });

  it("gives the trial's own numbers, questions included, and no date", () => {
    const trial = describeAiAllowance({
      tier: 'PRO',
      trial: true,
      images: { credits: 4, limit: 10 },
      videos: { credits: 0, limit: 1 },
      questions: { credits: 38, limit: 50 },
      nextPeriodStart: new Date('2026-12-28T10:15:00Z'),
    });
    expect(trial).toMatchObject({
      plan: 'Pro',
      trial: true,
      images: { included: 10, used: 6, left: 4 },
      videoClips: { included: 1, used: 1, left: 0 },
      assistantQuestions: { included: 50, used: 12, left: 38 },
      startsAgainOn: null,
    });
    expect(trial.note).toContain('whole free trial');
  });

  it('never shows less than nothing left, or more than the plan includes', () => {
    const over = describeAiAllowance({
      tier: 'STANDARD',
      images: { credits: -3, limit: 75 },
      videos: { credits: 20, limit: 15 },
    });
    expect(over.images).toEqual({ included: 75, used: 75, left: 0 });
    expect(over.videoClips).toEqual({ included: 15, used: 0, left: 15 });
  });

  it('says there is no plan when there is none', () => {
    expect(describeAiAllowance({ tier: 'FREE', images: { credits: 0 } })).toMatchObject({
      plan: null,
      images: { included: 0, used: 0, left: 0 },
      startsAgainOn: null,
      note: expect.stringContaining('no plan'),
    });
  });

  it('says nothing that sells another plan', () => {
    for (const input of [{ tier: 'STANDARD' }, { tier: 'PRO', trial: true }, { tier: 'FREE' }]) {
      expect(JSON.stringify(describeAiAllowance(input))).not.toMatch(/upgrade|higher plan|more with/i);
    }
  });
});

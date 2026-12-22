import { planLabel } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';

// What is left of the AI a plan includes, in the words the assistant answers
// with: "how many AI images can I still make this month?". The numbers are
// the ones Billing shows and the limits count (SubscriptionService.checkCredits).
// Writing and questions to the assistant have no number on a plan; on a trial
// the questions do.

export interface AllowanceLeft {
  credits?: number;
  limit?: number;
}

export interface Counted {
  included: number;
  used: number;
  left: number;
}

export interface AiAllowance {
  plan: string | null;
  trial: boolean;
  images: Counted;
  videoClips: Counted;
  writing: 'not limited';
  assistantQuestions: Counted | 'not limited';
  // The day the monthly numbers start again (YYYY-MM-DD, UTC); none on a trial.
  startsAgainOn: string | null;
  note: string;
}

const counted = (left?: AllowanceLeft): Counted => {
  const included = Math.max(0, left?.limit ?? 0);
  const remaining = Math.min(included, Math.max(0, left?.credits ?? 0));
  return { included, used: included - remaining, left: remaining };
};

export const describeAiAllowance = (input: {
  tier?: string | null;
  trial?: boolean;
  images?: AllowanceLeft;
  videos?: AllowanceLeft;
  questions?: AllowanceLeft;
  nextPeriodStart?: Date | null;
}): AiAllowance => {
  const tier = input.tier || 'FREE';
  if (tier === 'FREE') {
    return {
      plan: null,
      trial: false,
      images: counted(),
      videoClips: counted(),
      writing: 'not limited',
      assistantQuestions: 'not limited',
      startsAgainOn: null,
      note: 'This workspace has no plan, so AI images and AI video clips are not included.',
    };
  }
  const trial = !!input.trial;
  return {
    plan: planLabel(tier),
    trial,
    images: counted(input.images),
    videoClips: counted(input.videos),
    writing: 'not limited',
    assistantQuestions: trial ? counted(input.questions) : 'not limited',
    startsAgainOn:
      trial || !input.nextPeriodStart
        ? null
        : input.nextPeriodStart.toISOString().slice(0, 10),
    note: trial
      ? "These numbers are for the whole free trial. The plan's monthly numbers start when the trial ends."
      : 'AI images and AI video clips are counted per month and start again on the date in startsAgainOn.',
  };
};

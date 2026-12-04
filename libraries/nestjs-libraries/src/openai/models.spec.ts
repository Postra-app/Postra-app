import { readFileSync } from 'fs';
import { execSync } from 'child_process';
import { AI_MODEL_DEFAULTS, aiModel } from './models';
import { AI_PRICES_USD } from '@gitroom/nestjs-libraries/ai-cost/ai-cost';

describe('aiModel', () => {
  it('gives the default model of a job', () => {
    expect(aiModel('text', {})).toBe('gpt-4.1');
    expect(aiModel('transcribe', {})).toBe('whisper-1');
  });

  it('takes the job’s environment override, to try a model without a release', () => {
    expect(aiModel('text', { AI_MODEL_TEXT: 'gpt-6-luna' })).toBe('gpt-6-luna');
    expect(aiModel('textLight', { AI_MODEL_TEXT: 'gpt-6-luna' })).toBe('gpt-4.1-mini');
  });

  it('ignores a blank override', () => {
    expect(aiModel('vision', { AI_MODEL_VISION: '  ' })).toBe('gpt-4o');
  });

  it('prices every default text model, so usage is not billed at the dearest rate', () => {
    for (const job of ['text', 'textLight', 'vision', 'visionLight'] as const) {
      expect(Object.keys(AI_PRICES_USD)).toContain(AI_MODEL_DEFAULTS[job]);
    }
  });
});

// The point of the table: a model name written anywhere else is a model
// the next retirement will miss.
describe('model names live only in the table', () => {
  it('no service names an OpenAI model directly', () => {
    const files = execSync(
      "git ls-files 'libraries/nestjs-libraries/src/**/*.ts' 'apps/*/src/**/*.ts'",
      { encoding: 'utf8', cwd: `${__dirname}/../../../..` }
    )
      .split('\n')
      .filter(
        (f) =>
          f &&
          !f.endsWith('.spec.ts') &&
          !f.endsWith('openai/models.ts') &&
          !f.endsWith('ai-cost/ai-cost.ts') &&
          !f.endsWith('chat/agent-budget.ts')
      );
    const offenders = files.filter((f) =>
      /['"`](gpt-[0-9][\w.-]*|whisper-1|text-embedding-[\w-]+)['"`]/.test(
        readFileSync(`${__dirname}/../../../../${f}`, 'utf8')
          .split('\n')
          .filter((line) => !/^\s*(\/\/|\*)/.test(line))
          .join('\n')
      )
    );
    expect(offenders).toEqual([]);
  });
});

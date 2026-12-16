import { readFileSync } from 'fs';
import { execSync } from 'child_process';
import { AI_MODEL_DEFAULTS, aiModel, withModelParams } from './models';
import { AI_PRICES_USD } from '@gitroom/nestjs-libraries/ai-cost/ai-cost';

describe('aiModel', () => {
  it('gives the default model of a job', () => {
    expect(aiModel('text', {})).toBe('gpt-6-luna');
    expect(aiModel('transcribe', {})).toBe('whisper-1');
  });

  it('takes the job’s environment override, to try a model without a release', () => {
    expect(aiModel('text', { AI_MODEL_TEXT: 'gpt-6.1-terra' })).toBe('gpt-6.1-terra');
    expect(aiModel('textLight', { AI_MODEL_TEXT: 'gpt-6.1-terra' })).toBe('gpt-6-luna');
  });

  it('ignores a blank override', () => {
    expect(aiModel('vision', { AI_MODEL_VISION: '  ' })).toBe('gpt-6-luna');
  });

  it('prices every default text model, so usage is not billed at the dearest rate', () => {
    for (const job of ['text', 'textLight', 'vision', 'visionLight', 'structured'] as const) {
      expect(Object.keys(AI_PRICES_USD)).toContain(AI_MODEL_DEFAULTS[job]);
    }
  });
});

describe('withModelParams', () => {
  it('asks a reasoning model to answer straight away', () => {
    for (const model of ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-5.6-luna']) {
      expect(withModelParams({ model, temperature: 0 })).toEqual({
        model,
        temperature: 0,
        reasoning_effort: 'none',
      });
    }
  });

  it('keeps an effort the caller chose', () => {
    expect(
      withModelParams({ model: 'gpt-6-luna', reasoning_effort: 'low' })
    ).toEqual({ model: 'gpt-6-luna', reasoning_effort: 'low' });
  });

  it('sends nothing extra to the models that refuse the parameter', () => {
    for (const model of ['gpt-4.1', 'gpt-4.1-mini', 'gpt-4o-2024-08-06']) {
      expect(withModelParams({ model })).toEqual({ model });
      expect(withModelParams({ model, reasoning_effort: 'low' })).toEqual({ model });
    }
  });
});

// LangChain builds its own requests, so parseChat's parameters do not reach
// them: a reasoning model with a temperature and no effort answers 400.
describe('LangChain models', () => {
  it('all say how much to reason', () => {
    const files = execSync(
      "git grep -l 'new ChatOpenAI(' -- 'libraries/nestjs-libraries/src/**/*.ts' 'apps/*/src/**/*.ts' ':!*.spec.ts'",
      { encoding: 'utf8', cwd: `${__dirname}/../../../..` }
    )
      .split('\n')
      .filter(Boolean);
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const source = readFileSync(`${__dirname}/../../../../${f}`, 'utf8');
      const models = source.split('new ChatOpenAI(').slice(1);
      for (const model of models) {
        expect(model.slice(0, model.indexOf('});'))).toContain("reasoning: { effort: 'none' }");
      }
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

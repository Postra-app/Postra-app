// The real provider list, without the ESM-only imports Jest cannot load.
jest.mock('isomorphic-dompurify', () => ({ __esModule: true, default: { sanitize: (v: string) => v } }));
jest.mock('nostr-tools', () => ({ getPublicKey: jest.fn(), Relay: class {}, finalizeEvent: jest.fn(), SimplePool: class {} }));

import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { temporalWorkers } from '@gitroom/nestjs-libraries/temporal/temporal.module';
import {
  WORKER_DRAIN_MS,
  WORKER_EXIT_MS,
  WORKER_FORCE_MS,
  WORKER_KILL_MS,
} from '@gitroom/nestjs-libraries/temporal/worker.drain';

// The orchestrator runs one Temporal worker per task queue. Only 'main' runs
// workflows; a provider worker given the workflows bundled them again and kept
// its own workflow thread, which put the orchestrator at 1.6 GB RSS on a
// 3.8 GB box (alarm 2026-10-07).

describe('temporal workers', () => {
  const workers = temporalWorkers('/workflows', []);

  it('runs workflows on the main queue only', () => {
    expect(workers.length).toBeGreaterThan(10);
    expect(
      workers.filter((w: any) => w.workflowsPath || w.workflowBundle)
        .map((w) => w.taskQueue)
    ).toEqual(['main']);
  });

  it('keeps one activity worker per provider queue', () => {
    const queues = workers.map((w) => w.taskQueue);
    expect(new Set(queues).size).toBe(queues.length);
    expect(queues).toEqual(expect.arrayContaining(['main', 'x', 'mastodon']));
    expect(workers.every((w) => w.activityClasses)).toBe(true);
  });

  // Every organisation has its own mail queue, so the pause after each mail
  // no longer limits them together.
  it('limits the mails of all organisations together', () => {
    const limited = workers.filter(
      (w) => w.workerOptions?.maxTaskQueueActivitiesPerSecond
    );
    expect(limited.map((w) => w.taskQueue)).toEqual(['email']);
    // The workflow names the queue itself; a name without a worker would
    // leave every mail waiting.
    const workflow = readFileSync(
      join(__dirname, '../../../../apps/orchestrator/src/workflows/send.email.workflow.ts'),
      'utf8'
    );
    expect(workflow).toContain("taskQueue: 'email'");
  });
});

// A release replaces every server. The worker on a server that leaves stops
// taking tasks and finishes the ones it holds; a post that takes a minute or
// more to publish (a video) must be among them, not cut off and picked up
// again minutes later.
describe('a worker that is told to stop', () => {
  const workers = temporalWorkers('/workflows', []);
  const ms = (value: unknown) => {
    expect(typeof value).toBe('number');
    return value as number;
  };

  it('gives every queue ten minutes to finish what it holds', () => {
    for (const worker of workers) {
      expect(ms(worker.workerOptions?.shutdownGraceTime)).toBe(WORKER_DRAIN_MS);
    }
    expect(WORKER_DRAIN_MS).toBeGreaterThanOrEqual(600_000);
  });

  it('gives up, closes and is killed in that order, each after the one before', () => {
    for (const worker of workers) {
      expect(ms(worker.workerOptions?.shutdownForceTime)).toBe(WORKER_FORCE_MS);
    }
    expect(WORKER_FORCE_MS).toBeGreaterThan(WORKER_DRAIN_MS);
    expect(WORKER_EXIT_MS).toBeGreaterThan(WORKER_FORCE_MS);
    expect(WORKER_KILL_MS).toBeGreaterThan(WORKER_EXIT_MS);
  });

  it('closes the orchestrator at that deadline, not at a number of its own', () => {
    const main = readFileSync(
      join(__dirname, '../../../../apps/orchestrator/src/main.ts'),
      'utf8'
    );
    expect(main).toMatch(/exitAfterDrain\([\s\S]*?WORKER_EXIT_MS\s*\)/);
  });
});

// The split above is only safe while nothing starts a workflow on a provider
// queue: such a workflow would wait for a workflow worker that no longer
// polls there. Every start, signalWithStart and startChild in the code has to
// name 'main' or inherit it.
describe('workflow starts', () => {
  const root = join(__dirname, '..', '..', '..', '..');
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === 'dist') continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith('.ts') && !name.endsWith('.spec.ts')) files.push(path);
    }
  };
  walk(join(root, 'apps'));
  walk(join(root, 'libraries'));

  const starts = files.flatMap((file) => {
    const text = readFileSync(file, 'utf8');
    return [
      ...text.matchAll(/(workflow\??\.start|signalWithStart|startChild)\(/g),
    ].map((m) => {
      // The options up to the workflow's own arguments; a taskQueue inside
      // args is the provider queue handed to the workflow, not where it runs.
      const options = text.slice(m.index!, m.index! + 600).split(/\bargs:/)[0];
      const queue = options.match(/taskQueue:\s*([^,\n}]+)/)?.[1]?.trim();
      return { at: `${file.slice(root.length + 1)}:${m[1]}`, queue };
    });
  });

  it('finds the starts it guards', () => {
    expect(starts.length).toBeGreaterThan(5);
  });

  it('starts every workflow on main', () => {
    expect(
      starts.filter(({ queue }) => queue !== undefined && queue !== "'main'")
    ).toEqual([]);
  });
});

// The services are fakes here; their real modules pull in every provider SDK.
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/errors/errors.service',
  () => ({ ErrorsService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service',
  () => ({
    IntegrationService: class {},
  })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/media/media.service',
  () => ({ MediaService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service',
  () => ({
    SubscriptionService: class {},
  })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/maintenance/maintenance.service',
  () => ({
    MaintenanceService: class {},
    DEFAULT_RETENTION: {
      errorsDays: 90,
      auditDays: 400,
      aiUsageDays: 400,
      stripeEventsDays: 90,
      mediaGraceDays: 30,
      pushTokenDays: 30,
      featureEventsDays: 400,
    },
  })
);

// nestjs-command keeps one yargs for the whole process, and a refused command
// line leaves it half-reset. A real one per test instead.
let mockParser: ReturnType<typeof createParser>;
jest.mock('yargs', () => ({
  __esModule: true,
  get default() {
    return mockParser;
  },
}));
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service',
  () => ({ OrganizationService: class {} })
);
jest.mock('@gitroom/nestjs-libraries/services/email.service', () => ({
  EmailService: class {},
}));

import { Test } from '@nestjs/testing';
import { CommandModule, CommandService } from 'nestjs-command';
import createParser from 'yargs/yargs';
import { ErrorsService } from '@gitroom/nestjs-libraries/database/prisma/errors/errors.service';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { MaintenanceService } from '@gitroom/nestjs-libraries/database/prisma/maintenance/maintenance.service';
import { MediaService } from '@gitroom/nestjs-libraries/database/prisma/media/media.service';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import { EmailService } from '@gitroom/nestjs-libraries/services/email.service';
import { cliArgs } from '../cli.args';
import { BackfillGrantedScopes } from './backfill.granted.scopes';
import { BackfillMediaType } from './backfill.media.type';
import { BackfillMediaSize } from './backfill.media.size';
import { EncryptTokens } from './encrypt.tokens';
import { FillVideoPosters } from './fill.video.posters';
import { GrandfatherSubscriptions } from './grandfather.subscriptions';
import { GrantLifetime } from './grant.lifetime';
import { PurgeOldRecords } from './purge.old.records';
import { RefreshTokens } from './refresh.tokens';
import { ScrubErrorSecrets } from './scrub.error.secrets';
import { SendWelcomeMail } from './send.welcome.mail';
import { SyncChannelSlots } from './sync.channel.slots';

// These commands are run by hand on production. Every one that writes is a
// dry run unless `--apply` is on the command line; `refresh` once wrote
// straight away, so the rule is guarded here for all of them: without the
// flag no service call gets `true`, with it at least one does.
//
// The command line goes through the real parser (yargs, set up by
// nestjs-command). It is strict, and it refused every flag these commands
// document as "Unknown argument" because none of them was declared.

type Call = { method: string; args: unknown[] };

// An empty list whose other properties are empty lists (what a command loops
// over) or 0 (what it counts), so every command can print its whole report.
const report: any = new Proxy([], {
  get: (target, key) =>
    key in target
      ? (target as any)[key]
      : typeof key === 'symbol' || key === 'then' || key === 'toJSON'
      ? undefined
      : /(s|ed|dirty)$/.test(key)
      ? []
      : 0,
});

const calls: Call[] = [];
const fakeService = new Proxy(
  {},
  {
    get: (_t, method) =>
      // Nest looks for a promise and for its own lifecycle hooks.
      method === 'then' ||
      typeof method === 'symbol' ||
      /^(on[A-Z]|beforeApplication)/.test(method)
        ? undefined
        : (...args: unknown[]) => {
            calls.push({ method: String(method), args });
            return Promise.resolve(report);
          },
  }
);

const commands: [string, string[]][] = [
  ['backfill-granted-scopes', []],
  ['backfill-media-type', []],
  ['backfill-media-size', []],
  ['encrypt-tokens', []],
  ['fill-video-posters', []],
  ['grandfather-subscriptions', []],
  ['grant-lifetime', ['--email=someone@example.com']],
  ['purge-old-records', []],
  ['refresh', []],
  ['scrub-error-secrets', []],
  ['sync-channel-slots', []],
];

let service: CommandService;
const argv = process.argv;

beforeEach(async () => {
  calls.length = 0;
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  // A refused command line rejects instead of ending the test run.
  mockParser = createParser([]).exitProcess(false);
  const app = await Test.createTestingModule({
    imports: [CommandModule],
    providers: [
      ...[
        EmailService,
        ErrorsService,
        IntegrationService,
        MaintenanceService,
        MediaService,
        OrganizationService,
        SubscriptionService,
      ].map((provide) => ({ provide, useValue: fakeService })),
      BackfillGrantedScopes,
      BackfillMediaType,
      BackfillMediaSize,
      EncryptTokens,
      FillVideoPosters,
      GrandfatherSubscriptions,
      GrantLifetime,
      PurgeOldRecords,
      RefreshTokens,
      ScrubErrorSecrets,
      SendWelcomeMail,
      SyncChannelSlots,
    ],
  }).compile();
  await app.init();
  service = app.get(CommandService);
});

afterEach(() => {
  process.argv = argv;
  jest.restoreAllMocks();
});

const run = async (...line: string[]) => {
  process.argv = ['node', 'main.js', ...line];
  await service.exec(cliArgs(process.argv));
  return calls;
};

const applied = (list: Call[]) => list.some((c) => c.args.includes(true));

describe.each(commands)('%s', (name, extra) => {
  it('changes nothing without --apply', async () => {
    await run(name, ...extra);
    expect(calls.length).toBeGreaterThan(0);
    expect(applied(calls)).toBe(false);
  });

  it('writes with --apply', async () => {
    await run(name, ...extra, '--apply');
    expect(applied(calls)).toBe(true);
  });

  // How it had to be written while the flags were undeclared; runbooks and
  // scripts still do.
  it('writes with -- --apply', async () => {
    await run(name, '--', ...extra, '--apply');
    expect(applied(calls)).toBe(true);
  });

  it.each([['--aply'], ['-- --aply']])(
    'refuses a mistyped %s',
    async (typo) => {
      await expect(run(name, ...extra, ...typo.split(' '))).rejects.toThrow(
        'Unknown argument: aply'
      );
      expect(calls).toEqual([]);
    }
  );
});

describe('values', () => {
  it.each([['--errors-days=365'], ['--errors-days 365']])(
    'purge-old-records takes %s',
    async (flag) => {
      await run('purge-old-records', ...flag.split(' '));
      expect(calls[0].args[1]).toMatchObject({
        errorsDays: 365,
        auditDays: 400,
      });
    }
  );

  // Falling back to the default window here would delete more than asked.
  it.each([['--errors-days=1y'], ['--errors-days=0'], ['--errors-days=']])(
    'purge-old-records refuses %s',
    async (flag) => {
      await expect(run('purge-old-records', flag, '--apply')).rejects.toThrow(
        '--errors-days'
      );
      expect(calls).toEqual([]);
    }
  );

  it('fill-video-posters takes --limit and has a default', async () => {
    await run('fill-video-posters', '--limit=5');
    await run('fill-video-posters');
    expect(calls.map((c) => c.args[0])).toEqual([5, 100]);
  });

  it.each([['--email=some+one@example.com'], ['--email some+one@example.com']])(
    'grant-lifetime takes %s',
    async (flag) => {
      await run('grant-lifetime', ...flag.split(' '));
      expect(calls[0].args).toEqual(['some+one@example.com', false]);
    }
  );

  // What it writes is covered in send.welcome.mail.spec.ts.
  it.each([['--org=org-1'], ['--org org-1'], ['-- --org=org-1 --apply']])(
    'send-welcome-mail takes %s',
    async (flag) => {
      await run('send-welcome-mail', ...flag.split(' '));
      expect(calls[0]).toEqual({ method: 'getOrgById', args: ['org-1'] });
    }
  );

  it('grant-lifetime does nothing without an address', async () => {
    await run('grant-lifetime', '--apply');
    expect(calls).toEqual([]);
  });
});

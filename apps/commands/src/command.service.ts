import { Injectable, Module, SetMetadata } from '@nestjs/common';
import { DiscoveryModule, DiscoveryService, MetadataScanner } from '@nestjs/core';
import yargs from 'yargs';
import type { Options } from 'yargs';

// `@Command` on a provider's method makes it a command of the CLI, `@Option`
// on its parameters declares the flags. This was the nestjs-command package,
// which has had no release since April 2025 and stops at NestJS 11 and
// yargs 17; what the commands here use of it fits in this file.

const COMMAND = 'cli:command';
const OPTIONS = 'cli:options';

type CommandMeta = { command: string; describe: string };
type Flag = Options & { name: string };
type Parameter = { index: number; flag: Flag };

export const Command = (meta: CommandMeta) => SetMetadata(COMMAND, meta);

export const Option =
  (flag: Flag): ParameterDecorator =>
  (target, key, index) => {
    const method = (target as any)[key!];
    const declared: Parameter[] = Reflect.getMetadata(OPTIONS, method) || [];
    Reflect.defineMetadata(OPTIONS, [...declared, { index, flag }], method);
  };

@Injectable()
export class CommandService {
  constructor(
    private _discovery: DiscoveryService,
    private _scanner: MetadataScanner
  ) {}

  // Strict: an unknown command or flag is refused, never ignored, because
  // these commands are run by hand on production. A refused line rejects
  // (and prints the usage) instead of ending the process here; main.ts exits.
  async exec(args: string[]) {
    const parser = yargs(args)
      .scriptName('cli')
      .demandCommand(1)
      .help('h')
      .alias('h', 'help')
      .alias('v', 'version')
      .strict()
      .exitProcess(false);

    for (const { instance } of this._discovery.getProviders()) {
      if (!instance || typeof instance !== 'object') {
        continue;
      }
      const prototype = Object.getPrototypeOf(instance);
      for (const name of this._scanner.getAllMethodNames(prototype)) {
        const method = prototype[name];
        const meta: CommandMeta = Reflect.getMetadata(COMMAND, method);
        if (!meta) {
          continue;
        }
        const parameters: Parameter[] =
          Reflect.getMetadata(OPTIONS, method) || [];
        parser.command({
          ...meta,
          builder: (command) =>
            parameters.reduce((all, { flag: { name: flag, ...options } }) => {
              return all.option(flag, options);
            }, command),
          handler: async (argv) => {
            const values: unknown[] = [];
            for (const { index, flag } of parameters) {
              values[index] = argv[flag.name];
            }
            await method.apply(instance, values);
          },
        });
      }
    }

    await parser.parseAsync();
  }
}

@Module({
  imports: [DiscoveryModule],
  providers: [CommandService],
  exports: [CommandService],
})
export class CliModule {}

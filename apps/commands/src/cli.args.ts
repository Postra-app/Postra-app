import type { Options } from 'yargs';
import { hideBin } from 'yargs/helpers';

type Flag = Options & { name: string };

// The parser is strict: a flag a command does not declare (with @Option) is
// refused as "Unknown argument". Before the flags here were declared they had
// to stand behind a `--`, which takes them past the parser, and the commands
// read process.argv themselves. Runbooks and scripts still write
// `refresh -- --apply`, so that form keeps its meaning, and a mistyped flag is
// now refused in it as well.
export const cliArgs = (argv: string[]) =>
  hideBin(argv).filter((arg) => arg !== '--');

// Every command that writes is a dry run without it.
export const APPLY: Flag = {
  name: 'apply',
  type: 'boolean',
  default: false,
  describe: 'Write the changes. Without it the command only reports them.',
};

// A whole number above 0. Anything else is refused and never replaced with the
// default: `--errors-days=1y` must not delete by a window nobody asked for.
export const countFlag = (
  name: string,
  fallback: number,
  describe: string
): Flag => ({
  name,
  type: 'string',
  requiresArg: true,
  default: String(fallback),
  describe,
  coerce: (value: unknown) => {
    if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) {
      throw new Error(`--${name} takes one whole number above 0`);
    }
    return Number(value);
  },
});

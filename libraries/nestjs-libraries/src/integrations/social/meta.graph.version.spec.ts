import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { META_GRAPH_API_VERSION } from '@gitroom/nestjs-libraries/integrations/social/meta.graph.version';

// Instagram publishing, comments and insights and both OAuth dialogs kept
// their own v20.0 / v21.0 after Facebook moved to the shared constant: v20.0
// expired on 2026-09-24 and v21.0 goes on 2027-01-21. Every Meta URL takes
// its version from META_GRAPH_API_VERSION.
describe('Meta Graph API version', () => {
  it('is written in one place', () => {
    const dir = __dirname;
    const literal =
      /(graph\.facebook\.com|graph\.instagram\.com|www\.facebook\.com|\$\{type\})\/v\d+\.\d+\//;
    const offenders = readdirSync(dir)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
      .flatMap((f) =>
        readFileSync(join(dir, f), 'utf8')
          .split('\n')
          .map((line, i) => (literal.test(line) ? `${f}:${i + 1}` : ''))
          .filter(Boolean)
      );
    expect(offenders).toEqual([]);
  });

  it('is a v<major>.0 version', () => {
    expect(META_GRAPH_API_VERSION).toMatch(/^v\d+\.0$/);
  });
});

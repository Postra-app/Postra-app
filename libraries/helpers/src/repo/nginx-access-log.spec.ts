import { readFileSync } from 'fs';
import { join } from 'path';

// The access log went to CloudWatch with nginx's default "combined" format,
// which writes the whole request line and Referer: the one-time code from
// Google's return to /auth/register?provider=google&code=... sat in the logs
// for as long as the logs are kept. Logged now: the same fields in the same order,
// with the path only, never the query string, for both.

const conf = readFileSync(
  join(__dirname, '..', '..', '..', '..', 'var', 'docker', 'nginx.conf'),
  'utf8'
);

describe('var/docker/nginx.conf access log', () => {
  const accessLogs = [...conf.matchAll(/^\s*access_log\s+([^;]+);/gm)].map((m) => m[1].trim());

  it('every access_log names the postra format', () => {
    expect(accessLogs.length).toBeGreaterThan(0);
    for (const line of accessLogs) {
      expect(line === 'off' || /\spostra$/.test(line)).toBe(true);
    }
  });

  it('the postra format has no query string in it: not $request, $request_uri, $args or the raw Referer', () => {
    const format = conf.match(/log_format\s+postra\s+([\s\S]*?);/)?.[1];
    expect(format).toBeTruthy();
    expect(format).not.toMatch(/\$request\b|\$request_uri|\$args|\$query_string|\$http_referer/);
    expect(format).toMatch(/\$request_path/);
    expect(format).toMatch(/\$referer_path/);
  });
});

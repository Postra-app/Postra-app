import { readFileSync } from 'fs';
import { join } from 'path';

// The dev and stack compose files run Postgres with a known password and
// Redis without one. A port published as "5432:5432" listens on every
// interface, so anyone on the same network (an office, a café) could reach
// them; "restart: always" also brought them back on every Docker start.
// Published ports are bound to the loopback address only, and the stores
// start when asked.
const root = join(__dirname, '..', '..', '..', '..');
const files = ['docker-compose.dev.yaml', 'e2e/stack/docker-compose.yml'];

// The entries of every "ports:" list in a compose file.
const publishedPorts = (text: string) => {
  const found: string[] = [];
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    const head = line.match(/^(\s*)ports:\s*$/);
    if (!head) return;
    for (let j = i + 1; j < lines.length; j++) {
      const item = lines[j].match(/^\s*-\s*["']?([^"'\s]+)["']?\s*$/);
      if (!item) break;
      found.push(item[1]);
    }
  });
  return found;
};

describe.each(files)('%s', (file) => {
  const text = readFileSync(join(root, file), 'utf8');

  it('publishes ports on 127.0.0.1 only', () => {
    const ports = publishedPorts(text);
    expect(ports.length).toBeGreaterThan(0);
    expect(ports.filter((p) => !p.startsWith('127.0.0.1:'))).toEqual([]);
  });

  it('does not start the stores with Docker by itself', () => {
    expect(text).not.toMatch(/^\s*restart:\s*always\s*$/m);
  });
});

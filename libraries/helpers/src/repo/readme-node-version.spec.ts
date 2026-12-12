import { readFileSync } from 'fs';
import { join } from 'path';

const ROOT = join(__dirname, '../../../..');

// The README told people to install a Node.js older than the one
// package.json accepts ("26.13.1 or newer" beside a newer engines.node).
describe('README', () => {
  it('asks for the Node.js version package.json accepts', () => {
    const { engines } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    const minimum = /^>=(\d+\.\d+\.\d+)/.exec(engines.node)?.[1];
    expect(minimum).toBeTruthy();
    const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
    expect(/Node\.js (\d+\.\d+\.\d+) or newer/.exec(readme)?.[1]).toBe(minimum);
  });
});

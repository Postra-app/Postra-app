import { createServer, get, IncomingMessage, Server } from 'http';
import { AddressInfo } from 'net';
import { createGunzip } from 'zlib';
import { responseCompression } from './stream.compression';

// An event stream must reach the browser as it is written. Behind gzip the
// first event arrived only when the response ended, so a long run of the
// assistant showed nothing and was cut by the load balancer's idle timeout.
const serve = (handler: (res: any) => void): Promise<Server> =>
  new Promise((resolve) => {
    const middleware = responseCompression();
    const server = createServer((req, res) =>
      middleware(req as any, res as any, () => handler(res))
    );
    server.listen(0, '127.0.0.1', () => resolve(server));
  });

const request = (server: Server): Promise<IncomingMessage> =>
  new Promise((resolve, reject) => {
    const { port } = server.address() as AddressInfo;
    get({ host: '127.0.0.1', port, path: '/', headers: { 'Accept-Encoding': 'gzip' } }, resolve).on(
      'error',
      reject
    );
  });

describe('response compression', () => {
  let server: Server | undefined;
  afterEach(() => new Promise<void>((done) => (server ? server.close(() => done()) : done())));

  it('sends an event as soon as it is written, without gzip and with nginx buffering off', async () => {
    server = await serve((res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${'x'.repeat(2000)}\n\n`);
      setTimeout(() => res.end(), 1500);
    });
    const started = Date.now();
    const response = await request(server);
    // Decoded, so a gzip header alone does not count as the event.
    const body = response.headers['content-encoding'] === 'gzip' ? response.pipe(createGunzip()) : response;
    const first = await new Promise<number>((resolve) => {
      let text = '';
      body.on('data', (chunk: Buffer) => {
        text += chunk.toString();
        if (text.includes('data: x')) resolve(Date.now() - started);
      });
    });
    expect(first).toBeLessThan(1000);
    expect(response.headers['content-encoding']).toBeUndefined();
    expect(response.headers['x-accel-buffering']).toBe('no');
    await new Promise((done) => body.on('end', done));
  });

  it('still compresses an ordinary response', async () => {
    server = await serve((res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ text: 'y'.repeat(5000) }));
    });
    const response = await request(server);
    expect(response.headers['content-encoding']).toBe('gzip');
    expect(response.headers['x-accel-buffering']).toBeUndefined();
    response.resume();
    await new Promise((done) => response.on('end', done));
  });
});

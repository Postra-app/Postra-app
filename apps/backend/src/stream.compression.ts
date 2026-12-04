import compression from 'compression';
import type { IncomingMessage, ServerResponse } from 'http';

/**
 * Response compression that leaves event streams alone.
 *
 * gzip holds what is written until it has a full block or the response ends,
 * so an event stream (the assistant's run, MCP) reached the browser only at
 * the end, and a run that stayed silent past the load balancer's idle timeout
 * was cut before its answer arrived. The `filter` option is how the
 * compression package lets a response opt out.
 *
 * nginx buffers a proxied response too unless the upstream says
 * `X-Accel-Buffering: no`, so an event stream sets that on its way out.
 */
export const isEventStream = (res: ServerResponse): boolean =>
  String(res.getHeader('Content-Type') || '')
    .toLowerCase()
    .startsWith('text/event-stream');

export const compressUnlessEventStream = (
  req: IncomingMessage,
  res: ServerResponse
): boolean => {
  if (isEventStream(res)) {
    // Runs while the headers are written, before they are sent.
    res.setHeader('X-Accel-Buffering', 'no');
    return false;
  }
  return compression.filter(req as any, res as any);
};

export const responseCompression = () =>
  compression({ filter: compressUnlessEventStream });

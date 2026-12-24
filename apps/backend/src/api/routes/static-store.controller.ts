import { Controller, Get, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import {
  staticContentType,
  StaticStore,
  staticStoreKey,
} from '@gitroom/nestjs-libraries/static-store/static.store';

const ROUTE = '/static-store/';

/**
 * A script, style or font of an earlier (or later) build, for a tab that was
 * loaded from that build. nginx sends a request for /_next/static/... here
 * only when this build's Next.js has no such file (var/docker/nginx.conf).
 *
 * No sign-in: these are the same public files every visitor of the app gets.
 */
@ApiExcludeController()
@Controller('/static-store')
export class StaticStoreController {
  constructor(private _store: StaticStore) {}

  // Anyone can ask, and a name the bucket has never seen costs a read of
  // it. A tab that outlived a release asks for a few dozen files once; this
  // is far above that and counts per address (throttler.provider.ts).
  @Throttle({ default: { ttl: 60_000, limit: 600 } })
  @Get('/*path')
  async file(@Req() req: Request, @Res() res: Response) {
    const path = req.path.slice(req.path.indexOf(ROUTE) + ROUTE.length);
    const key = staticStoreKey(path);
    const file = key ? await this._store.read(key) : null;
    if (!key || !file) {
      res
        .status(404)
        .set('Cache-Control', 'no-store')
        .json({ statusCode: 404, message: 'Not Found' });
      return;
    }

    res.status(200).set({
      'Content-Type': staticContentType(key),
      // The name carries a hash of the content, as Next.js says for its own
      // answer to the same address.
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    });
    if (file.length !== undefined)
      res.set('Content-Length', String(file.length));
    file.body.on('error', () => res.destroy());
    file.body.pipe(res);
  }
}

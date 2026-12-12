import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';
import {
  BACKGROUND_FEATURES,
  BROWSER_FEATURES,
  MOBILE_FEATURES,
  FEATURE_ROUTES,
  featureOfRequest,
  isNotAFeature,
  NOT_A_FEATURE,
  routeKey,
} from '@gitroom/nestjs-libraries/feature-events/feature.catalog';

// Every route a customer can reach must be named as a feature, so that each
// use of it is recorded (feature-events.interceptor.ts). This reads every
// controller the way route-order.spec.ts does and fails on a route the
// catalog does not know, and on a catalog entry no controller has any more.

const ROOT = join(__dirname, '..');

const controllers = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return controllers(path);
    return name.endsWith('.controller.ts') ? [path] : [];
  });

const Q = `['"\`]`;
const CONTROLLER = new RegExp(`@Controller\\(\\s*(?:${Q}([^'"\`]*)${Q})?`);
const ROUTE = new RegExp(
  `@(Get|Post|Put|Delete|Patch|All)\\(\\s*(?:${Q}([^'"\`]*)${Q})?\\s*[,)]`
);

const declaredRoutes = () =>
  controllers(ROOT).flatMap((file) => {
    let prefix: string | undefined;
    return readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((text, i) => {
        if (/^\s*(\/\/|\*|\/\*)/.test(text)) return [];
        const controller = CONTROLLER.exec(text);
        if (controller) {
          prefix = controller[1] ?? '';
          return [];
        }
        const route = ROUTE.exec(text);
        if (!route || prefix === undefined) return [];
        return [
          {
            key: routeKey(route[1], `${prefix}/${route[2] ?? ''}`),
            where: `${relative(ROOT, file)}:${i + 1}`,
          },
        ];
      });
  });

describe('feature catalog', () => {
  const routes = declaredRoutes();

  it('finds the controllers (the parser still reads them)', () => {
    expect(routes.length).toBeGreaterThan(250);
    expect(routes.map((r) => r.key)).toContain('POST /posts');
    expect(routes.map((r) => r.key)).toContain('GET /public/posts/:id');
  });

  it('names every route a customer can reach', () => {
    const unnamed = routes
      .filter((r) => !FEATURE_ROUTES[r.key] && !isNotAFeature(r.key))
      .map((r) => `${r.where} ${r.key}`);
    expect(unnamed).toEqual([]);
  });

  it('has no entry for a route that no longer exists', () => {
    const declared = new Set(routes.map((r) => r.key));
    const stale = [
      ...Object.keys(FEATURE_ROUTES),
      ...Object.keys(NOT_A_FEATURE).filter((k) => !k.startsWith('/')),
    ].filter((key) => !declared.has(key));
    expect(stale).toEqual([]);
  });

  it('does not name a route it also calls not a feature', () => {
    expect(Object.keys(FEATURE_ROUTES).filter(isNotAFeature)).toEqual([]);
  });

  it('uses names the recorder and Grafana accept', () => {
    const names = [
      ...Object.values(FEATURE_ROUTES).flatMap((r) =>
        r.variant
          ? [...r.variant.values, 'other'].map((v) => `${r.feature}.${v}`)
          : [r.feature]
      ),
      ...BROWSER_FEATURES,
      ...MOBILE_FEATURES,
      ...BACKGROUND_FEATURES,
    ];
    expect(names.filter((n) => !/^[a-z0-9_.-]{1,100}$/.test(n))).toEqual([]);
  });
});

describe('featureOfRequest', () => {
  it('names POST /posts by what the composer asked for', () => {
    expect(featureOfRequest('POST /posts', { body: { type: 'now' } })).toEqual(
      { feature: 'composer.post.now', record: 'all' }
    );
    expect(
      featureOfRequest('POST /posts', { body: { type: '<script>' } })
    ).toEqual({ feature: 'composer.post.other', record: 'all' });
  });

  it('records reads only when they fail unless the read is the action', () => {
    expect(featureOfRequest('GET /posts', {})?.record).toBe('failures');
    expect(featureOfRequest('GET /media/pexels-images', {})?.record).toBe(
      'all'
    );
    expect(featureOfRequest('POST /media/generate-video/result', {})).toEqual(
      { feature: 'studio.video.poll', record: 'failures' }
    );
  });

  it('records the repeated upload steps only when they fail', () => {
    expect(
      featureOfRequest('POST /media/:endpoint', {
        params: { endpoint: 'sign-part' },
      })
    ).toEqual({ feature: 'media.upload.sign-part', record: 'failures' });
    expect(
      featureOfRequest('POST /media/:endpoint', {
        params: { endpoint: 'complete-multipart-upload' },
      })
    ).toEqual({
      feature: 'media.upload.complete-multipart-upload',
      record: 'all',
    });
  });

  it('skips what is not a feature and still records an unnamed route', () => {
    expect(featureOfRequest('POST /admin/delete-user', {})).toBeUndefined();
    expect(featureOfRequest('GET /monitor/live', {})).toBeUndefined();
    expect(featureOfRequest('POST /brand-new', {})).toEqual({
      feature: 'route.unnamed',
      record: 'all',
    });
  });
});

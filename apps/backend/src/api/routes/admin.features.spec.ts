import {
  parseFeatureHours,
  parseSessionDays,
  traceUrl,
  withRecordMode,
} from './admin.features';
import { failuresOnlyFeatures } from '@gitroom/nestjs-libraries/feature-events/feature.catalog';

describe('admin feature health parameters', () => {
  it('offers the four spans and refuses anything else', () => {
    expect(parseFeatureHours()).toBe(24);
    expect(parseFeatureHours('720')).toBe(720);
    expect(() => parseFeatureHours('100000')).toThrow('Invalid hours');
    expect(() => parseFeatureHours('abc')).toThrow('Invalid hours');
  });

  it('offers four spans of new accounts and refuses anything else', () => {
    expect(parseSessionDays()).toBe(3);
    expect(parseSessionDays('14')).toBe(14);
    expect(() => parseSessionDays('365')).toThrow('Invalid days');
    expect(() => parseSessionDays('abc')).toThrow('Invalid days');
  });

  it('links a trace only when the address is configured', () => {
    const id = '4bf92f3577b34da6a3ce929d0e0e4736';
    delete process.env.TRACE_URL_TEMPLATE;
    expect(traceUrl(id)).toBeNull();
    process.env.TRACE_URL_TEMPLATE = 'https://grafana.example/explore?trace={traceId}';
    try {
      expect(traceUrl(id)).toBe(`https://grafana.example/explore?trace=${id}`);
      expect(traceUrl('not-a-trace"><script>')).toBeNull();
      expect(traceUrl(null)).toBeNull();
    } finally {
      delete process.env.TRACE_URL_TEMPLATE;
    }
  });
});

// A feature recorded on every use that never worked showed no rate at all,
// like a read recorded only on failure; it is 0%.
describe('which features are recorded only when they fail', () => {
  const failuresOnly = failuresOnlyFeatures();

  it('reads and upload steps are, actions are not', () => {
    expect(failuresOnly.has('calendar.load')).toBe(true);
    expect(failuresOnly.has('media.upload.sign-part')).toBe(true);
    expect(failuresOnly.has('composer.post.draft')).toBe(false);
    expect(failuresOnly.has('media.upload.complete-multipart-upload')).toBe(false);
    // Browser and worker features are not routes: recorded on every use.
    expect(failuresOnly.has('studio.export.carousel')).toBe(false);
    expect(failuresOnly.has('publish.post')).toBe(false);
    // Reported by the browser only when something went wrong.
    expect(failuresOnly.has('page.crash')).toBe(true);
    expect(failuresOnly.has('client.request.unanswered')).toBe(true);
    expect(failuresOnly.has('ui.error.shown')).toBe(true);
    expect(failuresOnly.has('page.not_found')).toBe(true);
  });

  it('marks each health row', () => {
    expect(
      withRecordMode([{ feature: 'calendar.load' }, { feature: 'studio.export.carousel' }])
    ).toEqual([
      { feature: 'calendar.load', failuresOnly: true },
      { feature: 'studio.export.carousel', failuresOnly: false },
    ]);
  });
});

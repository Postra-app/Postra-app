import { parseFeatureHours, traceUrl } from './admin.features';

describe('admin feature health parameters', () => {
  it('offers the four spans and refuses anything else', () => {
    expect(parseFeatureHours()).toBe(24);
    expect(parseFeatureHours('720')).toBe(720);
    expect(() => parseFeatureHours('100000')).toThrow('Invalid hours');
    expect(() => parseFeatureHours('abc')).toThrow('Invalid hours');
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

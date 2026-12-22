// The limit of POST /telemetry/events: 120 requests per organisation in five
// minutes unless the environment sets another (the test stack does).

describe('TELEMETRY_EVENTS_LIMIT', () => {
  const load = () => {
    let limit = 0;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      limit = require('./telemetry.controller').TELEMETRY_EVENTS_LIMIT;
    });
    return limit;
  };
  const saved = process.env.TELEMETRY_EVENTS_LIMIT;
  afterEach(() => {
    if (saved === undefined) delete process.env.TELEMETRY_EVENTS_LIMIT;
    else process.env.TELEMETRY_EVENTS_LIMIT = saved;
  });

  it('is 120 when nothing is set, or what is set is not a number', () => {
    delete process.env.TELEMETRY_EVENTS_LIMIT;
    expect(load()).toBe(120);
    process.env.TELEMETRY_EVENTS_LIMIT = 'many';
    expect(load()).toBe(120);
    process.env.TELEMETRY_EVENTS_LIMIT = '0';
    expect(load()).toBe(120);
  });

  it('is the number the environment sets', () => {
    process.env.TELEMETRY_EVENTS_LIMIT = '100000';
    expect(load()).toBe(100000);
  });
});

import {
  featureEventsCounter,
  recordFeatureEvent,
  setFeatureEventSink,
} from './feature-events.record';

const counted = async (feature: string) =>
  (await featureEventsCounter.get()).values
    .filter((v) => v.labels.feature === feature)
    .reduce((sum, v) => sum + v.value, 0);

describe('events of a test organisation', () => {
  const sink = jest.fn();
  beforeEach(() => {
    sink.mockReset();
    setFeatureEventSink(sink);
    process.env.FEATURE_EVENTS_TEST_ORGS = 'org-store, org-demo';
  });
  afterAll(() => {
    setFeatureEventSink(undefined);
    delete process.env.FEATURE_EVENTS_TEST_ORGS;
  });

  const fail = (feature: string, organizationId?: string) =>
    recordFeatureEvent({
      feature,
      outcome: 'failed',
      client: 'mobile',
      organizationId,
    });

  it('are kept, but not counted for the alert', async () => {
    fail('test.store', 'org-store');
    fail('test.store', 'org-demo');
    expect(sink).toHaveBeenCalledTimes(2);
    expect(await counted('test.store')).toBe(0);
  });

  it("a customer's and a signed-out visitor's are counted", async () => {
    fail('test.customer', 'org-customer');
    fail('test.customer');
    expect(await counted('test.customer')).toBe(2);
  });

  it('nothing is left out when no test organisation is named', async () => {
    delete process.env.FEATURE_EVENTS_TEST_ORGS;
    fail('test.none', 'org-store');
    expect(await counted('test.none')).toBe(1);
  });
});

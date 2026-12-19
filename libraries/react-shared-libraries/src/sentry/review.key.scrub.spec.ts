import { scrubBreadcrumb, scrubReviewKey } from './review.key.scrub';

const key = 'qfRy7n0sKzY1Wvpq_sNt2VetKJ-O1DoxZprbiG5_PHw';

describe('the key of an approval link never reaches Sentry', () => {
  it('is cut from the request address and the navigation breadcrumbs', () => {
    const event = scrubReviewKey({
      request: { url: `https://app.postra.co.uk/review#${key}` },
      breadcrumbs: [
        { category: 'navigation', data: { from: '/p/x?share=true', to: `/review#${key}` } },
        { category: 'fetch', data: { url: 'https://api.postra.co.uk/public/reviews/open' } },
      ],
    });
    expect(JSON.stringify(event)).not.toContain(key);
    expect(event.request.url).toBe('https://app.postra.co.uk/review#[key]');
    expect(event.breadcrumbs[1].data.url).toBe('https://api.postra.co.uk/public/reviews/open');
  });

  it('leaves every other address as it was', () => {
    expect(scrubBreadcrumb({ message: '/launches#calendar' }).message).toBe('/launches#calendar');
  });
});

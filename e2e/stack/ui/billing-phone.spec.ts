import { expect, test } from '@playwright/test';
import { stateFile } from '../helpers';

// The plan cards centre their text, and the feature list took that over: on a
// phone the features that wrap were centred while the short ones stayed left.
test.use({
  storageState: stateFile('a'),
  viewport: { width: 390, height: 844 },
});

test('the features of a plan start at the left edge on a phone', async ({
  page,
}) => {
  await page.goto('/billing');
  const feature = page
    .getByText('AI writer, assistant and auto-complete')
    .first();
  await expect(feature).toBeVisible({ timeout: 30_000 });
  await expect(feature).toHaveCSS('text-align', 'start');
});

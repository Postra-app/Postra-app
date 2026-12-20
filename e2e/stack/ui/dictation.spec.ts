import { readFileSync } from 'node:fs';
import { BrowserContext, expect, Page, test } from '@playwright/test';
import { database, throwawayOrg } from '../helpers';
import { animationsFinished, openComposer, watchForErrors } from './ui-helpers';

const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

// Speaking to the assistant, in the Agent and in the composer's chat. The
// recogniser is the browser's own and needs a microphone and, in Chrome,
// Google's servers; here a stand-in with the same events says what it is told.

const fakeSpeech = (page: Page, languages = ['en-GB', 'en']) =>
  page.addInitScript((langs) => {
    Object.defineProperty(navigator, 'languages', { get: () => langs });
    const speech = { started: [] as string[], active: undefined as any };
    class Fake {
      lang = '';
      continuous = false;
      interimResults = false;
      onresult: any = null;
      onerror: any = null;
      onend: any = null;
      last: any = null;
      start() {
        speech.active = this;
        speech.started.push(this.lang);
      }
      stop() {
        setTimeout(() => this.onend?.(), 0);
      }
      abort() {
        setTimeout(() => {
          // What was already on its way still arrives before the end.
          if (this.last) this.onresult?.(this.last);
          this.onerror?.({ error: 'aborted' });
          this.onend?.();
        }, 0);
      }
    }
    Object.assign(window, {
      __speech: speech,
      SpeechRecognition: Fake,
      webkitSpeechRecognition: Fake,
    });
  }, languages);

const say = (page: Page, ...parts: string[]) =>
  page.evaluate((said) => {
    const { active } = (window as any).__speech;
    active.last = { results: said.map((transcript) => [{ transcript }]) };
    active.onresult(active.last);
  }, parts);

const breakOff = (page: Page, error: string) =>
  page.evaluate((code) => {
    const { active } = (window as any).__speech;
    active.onerror({ error: code });
    active.onend();
  }, error);

// One agent run at a time per organisation, and other specs chat as
// organisation A in parallel.
const withOwnOrg = async (
  context: BrowserContext,
  run: () => Promise<void>
) => {
  const org = await throwawayOrg(database(), {
    tier: 'PRO',
    totalChannels: 5,
    channels: 0,
  });
  await context.clearCookies();
  await context.addCookies((await org.api.storageState()).cookies);
  try {
    await run();
  } finally {
    await org.remove();
  }
};

const START = 'Speak instead of typing';
const STOP = 'Stop listening';

test('the Agent: speech lands in the box and nothing is sent', async ({ page, context }) => {
  test.setTimeout(90_000);
  await withOwnOrg(context, async () => {
    await fakeSpeech(page);
    const problems = watchForErrors(page);
    const runs: string[] = [];
    page.on('request', (r) => {
      if ((r.postData() || '').includes('"agent/run"')) runs.push(r.url());
    });
    await page.goto('/agents');
    const input = page.getByPlaceholder(/Write your (post|message)/);
    await input.fill('For Friday:');
    await page.getByRole('button', { name: START }).click();
    await expect(page.getByText('Listening… Wrong words? Change the language. Check the text before you send it.')).toBeVisible();

    await say(page, 'write a post');
    await expect(input).toHaveValue('For Friday: write a post');
    await say(page, 'write a post', ' about our spring menu');
    await expect(input).toHaveValue('For Friday: write a post about our spring menu');

    await page.getByRole('button', { name: STOP }).click();
    await expect(page.getByRole('button', { name: START })).toBeVisible();
    await expect(input).toHaveValue('For Friday: write a post about our spring menu');
    expect(runs).toEqual([]);

    // A correction typed while it still listens is not overwritten.
    await page.getByRole('button', { name: START }).click();
    await input.fill('My own words');
    await expect(page.getByRole('button', { name: START })).toBeVisible();
    await say(page, 'late words');
    await expect(input).toHaveValue('My own words');
    expect(runs).toEqual([]);
    expect(problems).toEqual([]);
  });
});

test('the chat in the composer: spoken, corrected, sent by hand', async ({ page }) => {
  await fakeSpeech(page);
  await openComposer(page, 'bluesky', 'Hello');
  await page.getByRole('button', { name: 'Open the AI assistant' }).click();
  const chat = page.getByRole('dialog', { name: '✨ AI Assistant' });
  const field = chat.getByRole('textbox', { name: 'Message to the assistant' });
  await chat.getByRole('button', { name: START }).click();
  await say(page, 'Write about tea');
  await expect(field).toHaveValue('Write about tea');
  await expect(chat.getByTestId('assistant-draft')).toHaveCount(0);

  // Enter sends what is in the field and the microphone goes off.
  await field.press('Enter');
  await expect(chat.getByTestId('assistant-draft')).toContainText('Stack AI answer.');
  await expect(chat.getByRole('button', { name: START })).toBeVisible();
  await say(page, 'Write about tea and more');
  await expect(field).toHaveValue('');
});

test('a refused microphone, silence and no network each say what to do', async ({ page }) => {
  await fakeSpeech(page);
  await openComposer(page, 'bluesky', 'Hello');
  await page.getByRole('button', { name: 'Open the AI assistant' }).click();
  const chat = page.getByRole('dialog', { name: '✨ AI Assistant' });
  for (const [code, words] of [
    ['not-allowed', 'Postra cannot use the microphone.'],
    ['no-speech', 'I did not hear anything.'],
    ['network', 'Speech recognition needs an internet connection.'],
  ]) {
    await chat.getByRole('button', { name: START }).click();
    await expect(chat.getByRole('button', { name: STOP })).toBeVisible();
    await breakOff(page, code);
    await expect(chat.getByRole('status').filter({ hasText: words })).toBeVisible();
    await expect(chat.getByRole('button', { name: START })).toBeVisible();
  }
});

test('someone who speaks another language than the interface can pick it, and it is remembered', async ({ page }) => {
  await fakeSpeech(page, ['en-GB', 'en', 'pl']);
  const open = async () => {
    await openComposer(page, 'bluesky', 'Hello');
    await page.getByRole('button', { name: 'Open the AI assistant' }).click();
    const chat = page.getByRole('dialog', { name: '✨ AI Assistant' });
    await chat.getByRole('button', { name: START }).click();
    return chat;
  };
  const started = () => page.evaluate(() => (window as any).__speech.started);
  const chat = await open();
  await chat.getByRole('combobox', { name: 'Language you speak' }).selectOption({ label: 'Polish' });
  await expect.poll(started).toEqual(['en-GB', 'pl-PL']);
  await expect(chat.getByRole('button', { name: STOP })).toBeVisible();
  await open();
  await expect.poll(started).toEqual(['pl-PL']);
});

// The language was read once, when the page opened: after a switch to Polish
// the recogniser went on hearing English and wrote English words. A language
// picked earlier from the list did the same, even after a reload.
test('the microphone follows a change of the interface language', { tag: '@safari' }, async ({ page }) => {
  await fakeSpeech(page, ['en-GB', 'en', 'pl']);
  await page.goto('/agents');
  const started = () => page.evaluate(() => (window as any).__speech.started);
  const spoken = page.getByRole('combobox', { name: 'Language you speak' });

  await page.getByRole('button', { name: START }).click();
  await spoken.selectOption({ label: 'Polish' });
  await expect.poll(started).toEqual(['en-GB', 'pl-PL']);
  await spoken.selectOption({ label: 'English' });
  await expect.poll(started).toEqual(['en-GB', 'pl-PL', 'en-GB']);
  await page.getByRole('button', { name: STOP }).click();

  await page.getByRole('button', { name: 'Change Language' }).click();
  await page.getByRole('button', { name: /polski/i }).click();
  await page.getByRole('button', { name: 'Mów zamiast pisać' }).click();
  await expect.poll(started).toEqual(['en-GB', 'pl-PL', 'en-GB', 'pl-PL']);

  await page.reload();
  await page.getByRole('button', { name: 'Mów zamiast pisać' }).click();
  await expect.poll(started).toEqual(['pl-PL']);
});

// An English Postra in a browser without Polish offered no Polish, and the
// English words made out of Polish speech stayed in the box.
test('Polish spoken to an English Postra: pick the language, and the wrong words go', async ({ page }) => {
  await fakeSpeech(page, ['en-GB', 'pt']);
  await page.goto('/agents');
  const started = () => page.evaluate(() => (window as any).__speech.started);
  const box = page.getByPlaceholder('Write your message...');
  const spoken = page.getByRole('combobox', { name: 'Language you speak' });

  await box.fill('For Monday:');
  await page.getByRole('button', { name: START }).click();
  await expect(spoken.locator('option')).toHaveText(['English', 'Polish', 'Portuguese']);
  await say(page, 'Zala Nova posted that she menu');
  await expect(box).toHaveValue('For Monday: Zala Nova posted that she menu');

  await spoken.selectOption({ label: 'Polish' });
  await expect.poll(started).toEqual(['en-GB', 'pl-PL']);
  await expect(box).toHaveValue('For Monday:');

  await say(page, 'zaplanuj nowy post');
  await expect(box).toHaveValue('For Monday: zaplanuj nowy post');
});

test('a browser without speech recognition shows no microphone', async ({ page }) => {
  await page.addInitScript(() => {
    for (const name of ['SpeechRecognition', 'webkitSpeechRecognition']) {
      Object.defineProperty(window, name, { value: undefined });
    }
  });
  await openComposer(page, 'bluesky', 'Hello');
  await page.getByRole('button', { name: 'Open the AI assistant' }).click();
  const chat = page.getByRole('dialog', { name: '✨ AI Assistant' });
  await expect(chat.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
  await expect(chat.getByRole('button', { name: START })).toHaveCount(0);
});

for (const theme of ['dark', 'light']) {
  test(`on a phone the listening Agent fits the screen and passes axe (${theme})`, async ({ page, context }) => {
    test.setTimeout(90_000);
    await withOwnOrg(context, async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await fakeSpeech(page, ['en-GB', 'pl']);
      await context.addCookies([{ name: 'mode', value: theme, domain: 'localhost', path: '/' }]);
      await page.goto('/agents');
      await page.getByRole('button', { name: START }).click();
      await say(page, 'Write a post about our spring menu and plan it for Friday at nine');
      const send = page.locator('.copilotKitInputControlButton').last();
      for (const part of [send, page.getByRole('button', { name: STOP }), page.getByRole('combobox', { name: 'Language you speak' })]) {
        const box = (await part.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(390);
        expect(box.y + box.height).toBeLessThanOrEqual(844);
      }
      // The button that is listening is red in both themes, and the light
      // theme has no dark slab behind the chat.
      await expect(page.getByRole('button', { name: STOP })).toHaveCSS('background-color', 'rgb(225, 29, 72)');
      if (theme === 'light') {
        await expect(page.locator('.copilotKitChat')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      }
      await animationsFinished(page);
      if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/agent-${theme}.png` });
      await page.evaluate(AXE);
      const found = await page.evaluate(async () =>
        (await (window as any).axe.run('.copilotKitInputContainer')).violations.map(
          (v: any) => `${v.id}: ${v.nodes[0].target.join(' ')}`
        )
      );
      expect(found).toEqual([]);
    });
  });
}

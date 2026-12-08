/**
 * @jest-environment jsdom
 */
import DOMPurify from 'dompurify';
import { userMessageHtml } from './agent.user-message';

const own = (url: string) => url.startsWith('https://cdn.example.test/');
// As the chat renders it: the sanitiser runs on the result.
const shown = (text: string) =>
  DOMPurify.sanitize(userMessageHtml(text, own), { ADD_ATTR: ['controls'] });

const dom = (html: string) => {
  const el = document.createElement('div');
  el.innerHTML = html;
  return el;
};

describe('a user message in the agent chat', () => {
  it('keeps typed markup as text: no image, link or form from what someone wrote', () => {
    const el = dom(
      shown(
        'Look <img src="https://evil.example/t.png?c=1"> <a href="https://evil.example">Sign in again</a> <form action="https://evil.example"><input name="password"></form>'
      )
    );
    expect(el.querySelector('img, a, form, input')).toBeNull();
    expect(el.textContent).toContain('<img src="https://evil.example/t.png?c=1">');
    expect(el.textContent).toContain('Sign in again');
  });

  it('shows the media lines the input adds, for our own media only', () => {
    const el = dom(
      shown(
        'Plan a post\n[--Media--]Image: https://cdn.example.test/a.png\nImage: https://evil.example/b.png\nVideo: https://cdn.example.test/c.mp4\n[--Media--]'
      )
    );
    expect([...el.querySelectorAll('img')].map((i) => i.getAttribute('src'))).toEqual([
      'https://cdn.example.test/a.png',
    ]);
    expect(el.querySelector('video source')?.getAttribute('src')).toBe(
      'https://cdn.example.test/c.mp4'
    );
    expect(el.textContent).toContain('Image: https://evil.example/b.png');
  });

  it('cannot break out of the tag through the address', () => {
    const el = dom(shown('Image: https://cdn.example.test/a.png" onerror="alert(1)\n'));
    expect(el.querySelector('[onerror]')).toBeNull();
    const img = el.querySelector('img');
    expect(img?.getAttribute('src')).toBe('https://cdn.example.test/a.png" onerror="alert(1)');
  });

  it('does not show the channel list the input appends', () => {
    expect(
      shown('Hello\n[--integrations--]\nUse the following social media platforms: [{"id":"c1"}]\n[--integrations--]')
    ).toBe('Hello\n');
  });
});

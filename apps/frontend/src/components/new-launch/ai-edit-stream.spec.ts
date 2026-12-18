import { readAiEditStream } from './ai-edit-stream';

const stream = (pieces: string[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      pieces.forEach((p) => controller.enqueue(encoder.encode(p)));
      controller.close();
    },
  });

describe('readAiEditStream', () => {
  it('passes on the text as it grows and returns the whole of it', async () => {
    const seen: string[] = [];
    const result = await readAiEditStream(
      stream([
        'data: {"text":"Sour"}\n\n',
        'data: {"text":"Sourdough is"}\n\ndata: {"te',
        'xt":"Sourdough is back"}\n\n',
        'data: {"done":true,"text":"Sourdough is back."}\n\n',
      ]),
      (text) => seen.push(text)
    );
    expect(seen).toEqual(['Sour', 'Sourdough is', 'Sourdough is back']);
    expect(result).toEqual({ text: 'Sourdough is back.' });
  });

  it('keeps a character split between two pieces whole', async () => {
    const bytes = new TextEncoder().encode('data: {"done":true,"text":"Café"}\n\n');
    const cut = bytes.length - 5;
    const result = await readAiEditStream(
      new ReadableStream({
        start(c) {
          c.enqueue(bytes.slice(0, cut));
          c.enqueue(bytes.slice(cut));
          c.close();
        },
      }),
      () => undefined
    );
    expect(result).toEqual({ text: 'Café' });
  });

  it('reports a failure after the first piece', async () => {
    const result = await readAiEditStream(
      stream(['data: {"text":"Sour"}\n\n', 'data: {"error":"AI is unavailable"}\n\n']),
      () => undefined
    );
    expect(result).toEqual({ error: 'AI is unavailable' });
  });

  it('returns nothing when the stream stops without an end', async () => {
    expect(await readAiEditStream(stream(['data: {"text":"Sour"}\n\n']), () => undefined)).toEqual({});
  });
});

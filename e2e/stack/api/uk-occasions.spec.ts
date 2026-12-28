import { expect, request, test } from '@playwright/test';
import { BACKEND_URL, database, throwawayOrg } from '../helpers';

// "What is coming up that I could post about?" An assistant connected to
// Postra answered from memory. It now has the list Studio shows, with the
// date of every UK occasion in 2027 and an idea for each.

const prisma = database();
test.afterAll(() => prisma.$disconnect());

const parse = (text: string) => JSON.parse(text.match(/^data: (.*)$/m)?.[1] ?? text);

test('a connected assistant reads the occasions of its market between two dates', async () => {
  const org = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 5, channels: 0 });
  const { apiKey } = await prisma.organization.findUniqueOrThrow({ where: { id: org.orgId } });
  const api = await request.newContext({ baseURL: BACKEND_URL });
  try {
    const headers = (sid?: string) => ({
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${apiKey}`,
      ...(sid ? { 'mcp-session-id': sid } : {}),
    });
    const hello = await api.post('/mcp', {
      headers: headers(),
      data: {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'stack', version: '0' } },
      },
    });
    const sid = hello.headers()['mcp-session-id'];
    await api.post('/mcp', { headers: headers(sid), data: { jsonrpc: '2.0', method: 'notifications/initialized' } });
    const ask = async (args: object) => {
      const call = await api.post('/mcp', {
        headers: headers(sid),
        data: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'listOccasions', arguments: args } },
      });
      const { result } = parse(await call.text());
      return { isError: !!result.isError, answer: result.structuredContent ?? result.content?.[0]?.text };
    };

    // The same server selling in Poland answers from the Polish list.
    if (process.env.MARKET === 'pl') {
      const may = await ask({ from: '2027-05-26', to: '2027-05-27' });
      expect(may.isError, JSON.stringify(may)).toBe(false);
      expect(may.answer.country).toBe('PL');
      expect(may.answer.occasions.map((o: { name: string }) => o.name)).toEqual(['Dzień Matki', 'Boże Ciało']);
      return;
    }

    const june = await ask({ from: '2027-06-28', to: '2027-06-28' });
    expect(june.isError, JSON.stringify(june)).toBe(false);
    expect(june.answer.occasions.map((o: { name: string }) => o.name)).toEqual([
      'Pride Month',
      "Women's World Cup",
      'Wimbledon',
    ]);
    // Another year: nothing made up, and the year the list covers.
    const later = await ask({ from: '2028-06-01', to: '2028-06-30' });
    expect(later.answer).toEqual({ country: 'UK', yearCovered: 2027, occasions: [] });
    // Not a date.
    expect((await ask({ from: 'June', to: 'July' })).isError).toBe(true);
  } finally {
    await api.dispose();
    await org.remove();
  }
});

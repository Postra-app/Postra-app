import { ListOccasionsTool } from './list.occasions.tool';
import { toolList } from './tool.list';
import { DIRECTORY_TOOLS } from '../mcp.directory';

jest.mock('@gitroom/nestjs-libraries/chat/auth.context', () => ({
  checkAuth: jest.fn(),
}));

const list = async (from: string, to: string) =>
  (new ListOccasionsTool().run() as any).execute({ from, to }, {});

describe('listOccasions', () => {
  it('gives the UK days between two dates, with an idea for each', async () => {
    const { country, yearCovered, occasions } = await list('2027-02-08', '2027-02-14');
    expect([country, yearCovered]).toEqual(['UK', 2027]);
    expect(occasions.map((o: any) => [o.date, o.name])).toEqual([
      ['2027-02-08', 'Ramadan begins'],
      ['2027-02-09', 'Pancake Day'],
      ['2027-02-14', "Valentine's Day"],
    ]);
    expect(occasions[0].expected).toBe(true);
    expect(occasions.every((o: any) => o.idea.length > 10)).toBe(true);
  });

  it('is empty for a year the list does not cover, and says which year it covers', async () => {
    const answer = await list('2028-06-01', '2028-06-30');
    expect(answer.occasions).toEqual([]);
    expect(answer.yearCovered).toBe(2027);
  });

  it('gives the Polish days in the Polish market', async () => {
    const before = process.env.MARKET;
    process.env.MARKET = 'pl';
    try {
      const tool = new ListOccasionsTool().run() as any;
      expect(tool.description).toContain('Poland');
      expect(tool.description).not.toContain('UK');
      const { country, occasions } = await tool.execute({ from: '2027-05-26', to: '2027-05-27' }, {});
      expect(country).toBe('PL');
      expect(occasions.map((o: any) => o.name)).toEqual(['Dzień Matki', 'Boże Ciało']);
    } finally {
      if (before === undefined) delete process.env.MARKET;
      else process.env.MARKET = before;
    }
  });

  it('is offered to the assistant and the full connector, not in the directory listing', () => {
    expect(toolList).toContain(ListOccasionsTool);
    expect(DIRECTORY_TOOLS).not.toHaveProperty('listOccasions');
  });
});

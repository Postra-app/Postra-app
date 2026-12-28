import { PL_OCCASIONS, PL_OCCASIONS_YEAR, plOccasionsBetween } from './pl.occasions';

// A wrong date sends a customer's Mother's Day offer out late, so every day
// that follows from a rule is worked out here again, apart from the list.

const Y = PL_OCCASIONS_YEAR;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const day = (month: number, d: number) => new Date(Date.UTC(Y, month - 1, d));
const plus = (d: Date, days: number) => new Date(d.getTime() + days * 86_400_000);
// Easter 2027 as published, not computed.
const EASTER = day(3, 28);
const lastSunday = (month: number) => {
  const end = new Date(Date.UTC(Y, month, 0));
  return plus(end, -end.getUTCDay());
};
const at = (name: string) => PL_OCCASIONS.filter((o) => o.name === name).map((o) => o.date);

describe('Polish occasions', () => {
  it.each([
    ['Tłusty Czwartek', -52, '2027-02-04'],
    ['Ostatki', -47, '2027-02-09'],
    ['Wielki Piątek', -2, '2027-03-26'],
    ['Wielka Sobota', -1, '2027-03-27'],
    ['Wielkanoc', 0, '2027-03-28'],
    ['Poniedziałek Wielkanocny', 1, '2027-03-29'],
    ['Zielone Świątki', 49, '2027-05-16'],
    ['Boże Ciało', 60, '2027-05-27'],
  ])('%s is %i days from Easter: %s', (name, offset, date) => {
    expect(iso(plus(EASTER, offset))).toBe(date);
    expect(at(name)).toEqual([date]);
  });

  it('has every day off by the act on days off work, and no other', () => {
    expect(PL_OCCASIONS.filter((o) => o.bankHoliday).map((o) => o.date)).toEqual([
      '2027-01-01', '2027-01-06', '2027-03-28', '2027-03-29', '2027-05-01', '2027-05-03', '2027-05-16',
      '2027-05-27', '2027-08-15', '2027-11-01', '2027-11-11', '2027-12-24', '2027-12-25', '2027-12-26',
    ]);
  });

  it('has the Sundays shops may open: four by month, one before Easter, three before Christmas', () => {
    const open = [
      lastSunday(1), plus(EASTER, -7), lastSunday(4), lastSunday(6), lastSunday(8),
      ...[1, 2, 3].map((week) => {
        const eve = day(12, 24);
        return plus(eve, -eve.getUTCDay() - (3 - week) * 7);
      }),
    ].map(iso);
    expect(PL_OCCASIONS.filter((o) => /niedziela handlowa/i.test(o.name)).map((o) => o.date)).toEqual(open);
  });

  it('changes the clocks on the last Sundays of March and October', () => {
    expect(at('Zmiana czasu na letni')).toEqual([iso(lastSunday(3))]);
    expect(at('Zmiana czasu na zimowy')).toEqual([iso(lastSunday(10))]);
  });

  it('has the family days on their Polish dates', () => {
    expect([at('Dzień Babci'), at('Dzień Dziadka'), at('Dzień Matki'), at('Dzień Dziecka'), at('Dzień Ojca')].flat()).toEqual([
      '2027-01-21', '2027-01-22', '2027-05-26', '2027-06-01', '2027-06-23',
    ]);
    expect([at('Andrzejki'), at('Mikołajki'), at('Black Friday'), at('Cyber Monday')].flat()).toEqual([
      '2027-11-29', '2027-12-06', '2027-11-26', '2027-11-29',
    ]);
  });

  it('is in order, inside its year, without doubles, with an idea for each day', () => {
    const dates = PL_OCCASIONS.map((o) => o.date);
    expect(dates).toEqual([...dates].sort());
    expect(new Set(PL_OCCASIONS.map((o) => `${o.date} ${o.name}`)).size).toBe(PL_OCCASIONS.length);
    for (const o of PL_OCCASIONS) {
      expect(iso(new Date(o.date))).toBe(o.date);
      expect(o.date.startsWith(String(Y))).toBe(true);
      expect(!o.to || o.to > o.date).toBe(true);
      expect(o.idea.length).toBeGreaterThan(30);
      expect(o.name + o.idea).not.toContain('—');
    }
  });

  it('counts an occasion that lasts on each of its days', () => {
    expect(plOccasionsBetween('2027-01-25', '2027-01-25').map((o) => o.name)).toEqual(['Ferie zimowe, pierwsza tura']);
  });
});

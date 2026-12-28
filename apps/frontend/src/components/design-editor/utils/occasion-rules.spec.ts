import { addDays, easterSunday, nthWeekday, toIso } from './occasion-rules';
import { getUkOccasions } from './uk-occasions';
import { getPolishOccasions } from './polish-occasions';
import { UK_OCCASIONS, ukOccasionsBetween } from '@gitroom/helpers/occasions/uk.occasions';
import { PL_OCCASIONS } from '@gitroom/helpers/occasions/pl.occasions';
import { getUpcomingHolidays, mergeHolidays, occasionCountry } from './holidays';

// The occasions in Studio's AI Generate panel ("In 6 days: Black Friday")
// are computed from rules, not typed in per year. A wrong rule shows a
// customer the wrong date for a sale, so the rules are checked against
// published dates for more than one year.

const dateOf = (list: { name: string; date: string }[], name: string, year: number) =>
  list.find((o) => o.name === name && o.date.startsWith(String(year)))?.date;

describe('occasion date rules', () => {
  it('Easter Sunday matches the published dates', () => {
    expect(toIso(easterSunday(2024))).toBe('2024-03-31');
    expect(toIso(easterSunday(2025))).toBe('2025-04-20');
    expect(toIso(easterSunday(2026))).toBe('2026-04-05');
    expect(toIso(easterSunday(2027))).toBe('2027-03-28');
    // The earliest and latest possible dates.
    expect(toIso(easterSunday(2285))).toBe('2285-03-22');
    expect(toIso(easterSunday(2038))).toBe('2038-04-25');
  });

  it('nthWeekday finds the 4th Thursday of November and the 1st Saturday of December', () => {
    expect(toIso(nthWeekday(2026, 11, 4, 4))).toBe('2026-11-26');
    expect(toIso(nthWeekday(2026, 12, 6, 1))).toBe('2026-12-05');
    // A month that starts on the weekday asked for.
    expect(toIso(nthWeekday(2026, 8, 6, 1))).toBe('2026-08-01');
  });

  it('addDays crosses a month and a year without a time-zone shift', () => {
    expect(toIso(addDays(new Date(2026, 11, 30), 3))).toBe('2027-01-02');
    expect(toIso(addDays(new Date(2026, 3, 5), -47))).toBe('2026-02-17');
  });
});

describe('Studio occasions on 21 November 2026', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(2026, 10, 21, 18, 0, 0));
  });
  afterEach(() => jest.useRealTimers());

  it('the UK calendar has the UK dates, this year and next', () => {
    const uk = getUkOccasions();
    expect(dateOf(uk, 'Black Friday', 2026)).toBe('2026-11-27');
    expect(dateOf(uk, 'Cyber Monday', 2026)).toBe('2026-11-30');
    expect(dateOf(uk, 'Small Business Saturday (UK)', 2026)).toBe('2026-12-05');
    expect(dateOf(uk, 'Pancake Day', 2026)).toBe('2026-02-17');
    // Mothering Sunday, not the US/Polish Mother's Day.
    expect(dateOf(uk, "Mother's Day (UK)", 2026)).toBe('2026-03-15');
    expect(dateOf(uk, "Father's Day (UK)", 2026)).toBe('2026-06-21');
    expect(dateOf(uk, 'International Beer Day', 2026)).toBe('2026-08-07');

    expect(dateOf(uk, 'Black Friday', 2027)).toBe('2027-11-26');
    expect(dateOf(uk, 'Cyber Monday', 2027)).toBe('2027-11-29');
    expect(dateOf(uk, 'Small Business Saturday', 2027)).toBe('2027-12-04');
    expect(dateOf(uk, "Mother's Day", 2027)).toBe('2027-03-07');
    expect(dateOf(uk, 'Pancake Day', 2027)).toBe('2027-02-09');
    expect(uk.some((o) => o.date.startsWith('2028'))).toBe(false);
  });

  it('every day of the 2027 calendar is in Studio, also two on the same day', () => {
    const uk = getUkOccasions();
    expect(UK_OCCASIONS).toHaveLength(67);
    for (const o of UK_OCCASIONS) {
      expect(uk.some((h) => h.date === o.date && h.name.startsWith(o.name))).toBe(true);
    }
    expect(uk.filter((h) => h.date === '2027-10-31').map((h) => h.name)).toEqual(['Halloween', 'Clocks go back']);
    // The rule and the list do not both add the same day.
    expect(uk.filter((h) => h.date === '2027-11-26')).toHaveLength(1);
  });

  it('public holidays fill the years our list does not cover, and only those', () => {
    const publicDays = [
      { date: '2026-12-25', localName: 'Christmas Day', name: 'Christmas Day' },
      { date: '2027-03-26', localName: 'Good Friday', name: 'Good Friday' },
    ];
    const all = mergeHolidays(getUkOccasions(), publicDays, 2027);
    expect(all.filter((h) => h.date === '2026-12-25')).toHaveLength(1);
    expect(all.filter((h) => h.date === '2027-03-26')).toHaveLength(1);
    // Without a list of our own (Poland) the public holiday still wins the day.
    const own = [{ date: '2027-03-26', localName: 'Own', name: 'Own' }];
    expect(mergeHolidays(own, publicDays).map((h) => h.name)).toEqual(['Christmas Day', 'Good Friday']);
  });

  it('an occasion that lasts counts on each of its days', () => {
    const names = ukOccasionsBetween('2027-07-05', '2027-07-06').map((o) => o.name);
    expect(names).toEqual(["Women's World Cup", 'Wimbledon']);
    expect(ukOccasionsBetween('2026-12-01', '2026-12-31')).toEqual([]);
  });

  it('the Polish calendar keeps its own dates', () => {
    const pl = getPolishOccasions();
    expect(dateOf(pl, 'Fat Thursday', 2026)).toBe('2026-02-12');
    expect(dateOf(pl, "Mother's Day", 2026)).toBe('2026-05-26');
    expect(dateOf(pl, 'Black Friday', 2026)).toBe('2026-11-27');
    // 2027 comes from the dated list, each day once.
    for (const o of PL_OCCASIONS) {
      expect(pl.filter((h) => h.date === o.date && h.name === o.name)).toHaveLength(1);
    }
    expect(pl.filter((h) => h.date.startsWith('2027'))).toHaveLength(PL_OCCASIONS.length);
  });

  it('the market decides the calendar; in the UK a Polish reader keeps the Polish one', () => {
    expect(occasionCountry('pl', 'en')).toBe('PL');
    expect(occasionCountry('pl', undefined)).toBe('PL');
    expect(occasionCountry('uk', 'en')).toBe('GB');
    expect(occasionCountry('uk', 'pl')).toBe('PL');
  });

  it('the panel shows the next three occasions with the days to go', () => {
    const upcoming = getUpcomingHolidays(getUkOccasions(), 3);
    expect(upcoming.map((u) => [u.holiday.name, u.days])).toEqual([
      ['Black Friday', 6],
      ['Cyber Monday', 9],
      ['Small Business Saturday (UK)', 14],
    ]);
  });

  it('an occasion today counts as 0 days and one already past is left out', () => {
    jest.setSystemTime(new Date(2026, 10, 27, 23, 30, 0));
    const upcoming = getUpcomingHolidays(getUkOccasions(), 2);
    expect(upcoming.map((u) => [u.holiday.name, u.days])).toEqual([
      ['Black Friday', 0],
      ['Cyber Monday', 3],
    ]);
  });
});

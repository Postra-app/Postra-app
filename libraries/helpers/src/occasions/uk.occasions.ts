// The days worth a post in the UK in 2027, each with one idea. Studio lists
// them under "Upcoming occasions" and the assistant reads them through
// listOccasions, so both know the same days. The public page with the source
// of every date is https://postra.co.uk/uk-social-media-calendar-2027/.
// Dates that depend on the moon carry `expected`.

export interface UkOccasion {
  // YYYY-MM-DD.
  date: string;
  // Last day, for a week or a tournament.
  to?: string;
  name: string;
  // Nations, when it is not the whole UK.
  where?: string;
  bankHoliday?: boolean;
  expected?: boolean;
  idea: string;
}

// The year the list below covers in full, bank holidays included.
export const UK_OCCASIONS_YEAR = 2027;

export const UK_OCCASIONS: UkOccasion[] = [
  { date: '2027-01-01', name: 'New Year\'s Day', bankHoliday: true, idea: 'Share one thing you are looking forward to this year, and your opening hours for the week.' },
  { date: '2027-01-01', to: '2027-01-31', name: 'Veganuary', idea: 'Show the plant-based option you already sell, or one you are trying out.' },
  { date: '2027-01-01', to: '2027-01-31', name: 'Dry January', idea: 'Post your best alcohol-free drink, or an evening out that does not need one.' },
  { date: '2027-01-04', name: '2nd January (substitute day)', where: 'Scotland', bankHoliday: true, idea: 'Open or closed in Scotland today? Say so before people travel.' },
  { date: '2027-01-18', name: 'Brew Monday', idea: 'Invite people in for a cuppa and a chat. Samaritans run it on "Blue Monday".' },
  { date: '2027-01-25', name: 'Burns Night', idea: 'Haggis, a poem or a bit of tartan: show how you mark the night.' },

  { date: '2027-02-06', name: 'Lunar New Year', idea: 'Wish your customers a happy new year and show a dish, a colour or a local event.' },
  { date: '2027-02-08', name: 'Ramadan begins', expected: true, idea: 'Share changed opening hours or evening offers, and wish people Ramadan Mubarak.' },
  { date: '2027-02-09', name: 'Pancake Day', idea: 'Ask one question: lemon and sugar, or something else? Easy to answer, easy to share.' },
  { date: '2027-02-14', name: 'Valentine\'s Day', idea: 'It is a Sunday, so post gift ideas and booking times a week or two before.' },

  { date: '2027-03-01', name: 'St David\'s Day', where: 'Wales', idea: 'Daffodils, Welsh cakes or a Welsh supplier you like working with.' },
  { date: '2027-03-04', name: 'World Book Day', idea: 'Ask the team for the book they give to everyone, and post the pile.' },
  { date: '2027-03-07', name: 'Mother\'s Day', idea: 'Post your last order date first, then the gift ideas.' },
  { date: '2027-03-08', name: 'International Women\'s Day', idea: 'Introduce a woman in your business and let her describe the work in her own words.' },
  { date: '2027-03-10', name: 'Eid al-Fitr', expected: true, idea: 'Wish your customers Eid Mubarak. Keep the post ready and publish when the day is confirmed.' },
  { date: '2027-03-17', name: 'St Patrick\'s Day', where: 'Bank holiday in Northern Ireland', idea: 'Share an Irish recipe, song or supplier, and your hours in Northern Ireland.' },
  { date: '2027-03-19', name: 'Red Nose Day', idea: 'Doing something funny for money? Film it, and add the link where people can give.' },
  { date: '2027-03-26', name: 'Good Friday', bankHoliday: true, idea: 'Post your opening hours for all four days of the long weekend in one picture.' },
  { date: '2027-03-28', name: 'Easter Sunday', idea: 'A simple Easter greeting with a photo of your own, not a stock egg.' },
  { date: '2027-03-28', name: 'Clocks go forward', idea: 'Remind people they lose an hour, on the same day as Easter this year.' },
  { date: '2027-03-29', name: 'Easter Monday', where: 'England, Wales and Northern Ireland', bankHoliday: true, idea: 'Show what is on today for people with a day off.' },

  { date: '2027-04-01', name: 'April Fools\' Day', idea: 'Announce a silly product before noon, and make sure the joke is obvious.' },
  { date: '2027-04-22', name: 'Earth Day', idea: 'Show one real change you made, with a number if you have it.' },
  { date: '2027-04-23', name: 'St George\'s Day', where: 'England', idea: 'Celebrate something made in your town.' },
  { date: '2027-04-24', to: '2027-04-25', name: 'London Marathon', idea: 'Two days of running in 2027. Cheer on a customer or colleague who is taking part.' },

  { date: '2027-05-03', name: 'Early May bank holiday', bankHoliday: true, idea: 'Post your hours on Friday, before people make plans.' },
  { date: '2027-05-10', to: '2027-05-16', name: 'Mental Health Awareness Week', idea: 'Say how you look after your team, and point to a place where people can get help.' },
  { date: '2027-05-15', name: 'Eurovision final', idea: 'Run a poll: who wins, and who gets nil points?' },
  { date: '2027-05-16', name: 'Eid al-Adha', expected: true, idea: 'Expected on 16 or 17 May. Have an Eid Mubarak post ready for the confirmed day.' },
  { date: '2027-05-18', to: '2027-05-22', name: 'RHS Chelsea Flower Show', idea: 'Show your garden, window box or the one plant that survived the office.' },
  { date: '2027-05-31', name: 'Spring bank holiday', bankHoliday: true, idea: 'Share a half-term idea for families near you.' },

  { date: '2027-06-01', to: '2027-06-30', name: 'Pride Month', idea: 'Support a local Pride event by name and say what you are doing for it.' },
  { date: '2027-06-07', to: '2027-06-13', name: 'Volunteers\' Week', idea: 'Thank a volunteer or a local charity, and tag them.' },
  { date: '2027-06-20', name: 'Father\'s Day', idea: 'Three gift ideas at three prices, with the last order date.' },
  { date: '2027-06-23', to: '2027-06-27', name: 'Glastonbury Festival', idea: 'Not going either? Ask people for the best gig they have ever been to.' },
  { date: '2027-06-24', to: '2027-07-25', name: 'Women\'s World Cup', idea: 'Tell people where to watch near you, or run a score prediction.' },
  { date: '2027-06-26', name: 'Armed Forces Day', idea: 'Thank the people who serve, and share your local event.' },
  { date: '2027-06-28', to: '2027-07-11', name: 'Wimbledon', idea: 'Strawberries and cream, or your own twist on them.' },

  { date: '2027-07-02', to: '2027-07-04', name: 'Tour de France starts in Edinburgh', where: 'Stages in Scotland, England and Wales', idea: 'On the route? Post road closures, opening hours and the best spot to watch.' },
  { date: '2027-07-12', name: 'Battle of the Boyne (Orangemen\'s Day)', where: 'Northern Ireland', bankHoliday: true, idea: 'Post your opening hours in Northern Ireland.' },

  { date: '2027-08-02', name: 'Summer bank holiday', where: 'Scotland', bankHoliday: true, idea: 'A day off in Scotland, four weeks before the rest of the UK. Say if you are open.' },
  { date: '2027-08-06', to: '2027-08-30', name: 'Edinburgh Festival Fringe', idea: 'Recommend one show, or one quiet place away from the crowds.' },
  { date: '2027-08-10', name: 'Exam results day', where: 'Scotland', idea: 'Congratulate the students, and share the advice you wish you had at that age.' },
  { date: '2027-08-12', name: 'A-level results day', where: 'England, Wales and Northern Ireland', idea: 'Tell the story of someone on your team whose results did not go to plan.' },
  { date: '2027-08-19', name: 'GCSE results day', where: 'England, Wales and Northern Ireland', idea: 'Hiring apprentices or Saturday staff? Today is the day to say it.' },
  { date: '2027-08-29', to: '2027-08-30', name: 'Notting Hill Carnival', idea: 'Share a photo full of colour, or a playlist for the long weekend.' },
  { date: '2027-08-30', name: 'Summer bank holiday', where: 'England, Wales and Northern Ireland', bankHoliday: true, idea: 'The last one before Christmas. Post your hours and one last summer offer.' },

  { date: '2027-09-01', to: '2027-09-30', name: 'Organic September', idea: 'Name the farm or maker behind something you sell.' },

  { date: '2027-10-01', to: '2027-10-31', name: 'Black History Month', idea: 'Highlight a Black-owned business or a local story, and link to it.' },
  { date: '2027-10-01', name: 'International Coffee Day', idea: 'Show how the team takes its coffee, from best to worst.' },
  { date: '2027-10-01', to: '2027-11-13', name: 'Men\'s Rugby World Cup', idea: 'The games are in Australia, so early in the day here. Breakfast offer, anyone?' },
  { date: '2027-10-10', name: 'World Mental Health Day', idea: 'Share one small thing that helps your team on a hard day.' },
  { date: '2027-10-29', name: 'Diwali', idea: 'Wish your customers a happy Diwali with a photo full of light.' },
  { date: '2027-10-31', name: 'Halloween', idea: 'Dress up the shop, the dog or the logo, and let people vote.' },
  { date: '2027-10-31', name: 'Clocks go back', idea: 'An extra hour today. Ask people what they will do with it.' },

  { date: '2027-11-05', name: 'Bonfire Night', idea: 'List the displays near you, and remind people about pets.' },
  { date: '2027-11-11', name: 'Armistice Day', idea: 'A quiet post or none at all. No offers, and pause anything planned for 11 am.' },
  { date: '2027-11-14', name: 'Remembrance Sunday', idea: 'Share the time and place of your local service.' },
  { date: '2027-11-26', name: 'Black Friday', idea: 'Tell followers about the offer a few days early, with the exact start time.' },
  { date: '2027-11-29', name: 'Cyber Monday', idea: 'One offer, one link, one deadline.' },
  { date: '2027-11-30', name: 'St Andrew\'s Day', where: 'Scotland', bankHoliday: true, idea: 'Celebrate something Scottish that you make, sell or love.' },

  { date: '2027-12-04', name: 'Small Business Saturday', idea: 'Show the faces behind the business, and recommend two other local ones.' },
  { date: '2027-12-24', to: '2028-01-01', name: 'Hanukkah', idea: 'Begins on the evening of 24 December. Wish your customers Happy Hanukkah.' },
  { date: '2027-12-25', name: 'Christmas Day', idea: 'A thank-you to your customers, scheduled ahead so you can switch off.' },
  { date: '2027-12-27', name: 'Christmas Day (substitute day)', bankHoliday: true, idea: 'Post your hours between Christmas and New Year in one picture.' },
  { date: '2027-12-28', name: 'Boxing Day (substitute day)', bankHoliday: true, idea: 'Sale starting? Say when, where and until what time.' },
  { date: '2027-12-31', name: 'New Year\'s Eve', idea: 'Your year in five photos, and one thing you learned.' },
];

// Everything that takes place between two days, both included: a month-long
// occasion counts on each of its days.
export const ukOccasionsBetween = (from: string, to: string): UkOccasion[] =>
  UK_OCCASIONS.filter((o) => o.date <= to && (o.to ?? o.date) >= from);

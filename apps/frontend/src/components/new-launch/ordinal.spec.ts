import { ordinal } from './ordinal';

it.each([
  [9, 'en', '9th'],
  [11, 'en', '11th'],
  [21, 'en', '21st'],
  [22, 'en-GB', '22nd'],
  [23, 'en', '23rd'],
  [112, 'en', '112th'],
  [9, 'pl', '9.'],
  [9, 'es', '9.ª'],
  [9, 'fr', '9e'],
])('%i in %s is %s', (n, language, text) => {
  expect(ordinal(n, language)).toBe(text);
});

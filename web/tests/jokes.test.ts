import { expect, test } from 'vitest';
import swift from '../../VehicleMaintenance/Logic/Jokes.swift?raw';
import { JOKES, jokeOfTheDay, nothingOpen } from '../src/logic/jokes';

test('the app and the website tell the same jokes', () => {
  const list = swift.slice(swift.indexOf('static let all = ['), swift.indexOf('preferenceKey'));
  expect([...list.matchAll(/^\s+"(.*)",$/gm)].map((m) => m[1])).toEqual(JOKES);
  expect(new Set(JOKES).size).toBe(JOKES.length);
});

test('the joke of the day lasts all day, then changes', () => {
  expect(jokeOfTheDay(new Date(2027, 0, 4, 1))).toBe(jokeOfTheDay(new Date(2027, 0, 4, 23)));
  expect(jokeOfTheDay(new Date(2027, 0, 4, 1))).toBe(JOKES[20822 % JOKES.length]); // same as the app
  expect(jokeOfTheDay(new Date(2027, 0, 4, 1))).not.toBe(jokeOfTheDay(new Date(2027, 0, 5, 1)));
});

test('nothing is all clear until it is known', () => {
  expect(nothingOpen(undefined, undefined)).toBe(false);
  expect(nothingOpen(undefined, 2)).toBe(false);
  expect(nothingOpen([], 1)).toBe(false);
  expect(nothingOpen(undefined, 0)).toBe(true);
  expect(nothingOpen([], undefined)).toBe(true);
});

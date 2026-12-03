import { describe, expect, it } from 'vitest';
import {
  dateLabel,
  dayLabel,
  durationLabel,
  localDate,
  minorUnits,
  money,
  parseMoney,
  peopleLabel,
  timeLabel,
  whenLabel,
  zoneLabel,
} from './format';

// Intl separates a currency code from the amount with a no-break space.
const plain = (text: string) => text.replace(/\s/g, ' ');

describe('money', () => {
  it('shows minor units, dropping empty decimals', () => {
    expect(money(3500, 'EUR')).toBe('€35');
    expect(money(3550, 'EUR')).toBe('€35.50');
    expect(money(500, 'JPY')).toBe('¥500');
    expect(money(0, 'EUR')).toBe('€0');
    expect(plain(money(25_000, 'AED'))).toBe('AED 250');
    expect(plain(money(1234, 'KWD'))).toBe('KWD 1.234');
  });

  it('knows how many decimals a currency has', () => {
    expect(['EUR', 'JPY', 'KWD'].map(minorUnits)).toEqual([2, 0, 3]);
  });

  it.each([
    ['35', 'EUR', 3500],
    ['35.5', 'EUR', 3550],
    [' 35.05 ', 'EUR', 3505],
    ['0', 'EUR', 0],
    ['1.234', 'KWD', 1234],
    ['500', 'JPY', 500],
  ])('reads %j %s as %i', (text, currency, minor) => {
    expect(parseMoney(text, currency)).toBe(minor);
  });

  it.each([
    ['35.555', 'EUR'],
    ['-1', 'EUR'],
    ['1e3', 'EUR'],
    ['35,5', 'EUR'],
    ['35.', 'EUR'],
    ['', 'EUR'],
    ['5.5', 'JPY'],
    ['99999999999999999999', 'EUR'],
  ])('refuses %j %s', (text, currency) => {
    expect(parseMoney(text, currency)).toBeNull();
  });
});

describe("times in the business's zone", () => {
  const instant = '2026-12-05T15:00:00.000Z';

  it('names the day and the time there', () => {
    expect(whenLabel(instant, 'Europe/Lisbon')).toBe('Saturday 5 December, 15:00');
    expect(whenLabel(instant, 'Pacific/Auckland')).toBe('Sunday 6 December, 04:00');
    expect(dayLabel(instant, 'Europe/Lisbon')).toBe('Saturday 5 December');
    expect(timeLabel('2026-12-05T00:05:00.000Z', 'UTC')).toBe('00:05');
  });

  it('puts an instant near midnight on the day it is there', () => {
    expect(localDate('2026-12-31T23:30:00Z', 'Pacific/Auckland')).toBe('2027-01-01');
    expect(localDate('2026-12-31T23:30:00Z', 'America/Los_Angeles')).toBe('2026-12-31');
    expect(localDate('2026-12-31T23:30:00Z', 'UTC')).toBe('2026-12-31');
  });

  it('names a calendar date without moving it', () => {
    expect(dateLabel('2026-12-05')).toBe('Saturday 5 December');
  });

  it.each([
    ['Europe/Lisbon', 'Lisbon time'],
    ['America/Argentina/Buenos_Aires', 'Buenos Aires time'],
    ['UTC', 'UTC'],
  ])('labels %s as %s', (zone, label) => {
    expect(zoneLabel(zone)).toBe(label);
  });
});

describe('durationLabel', () => {
  it.each([
    [150, '2 h 30 min'],
    [120, '2 hours'],
    [60, '1 hour'],
    [45, '45 min'],
  ])('shows %i minutes as %s', (minutes, label) => {
    expect(durationLabel(minutes)).toBe(label);
  });
});

describe('peopleLabel', () => {
  it('counts one person and several people', () => {
    expect([1, 2, 0].map(peopleLabel)).toEqual(['1 person', '2 people', '0 people']);
  });
});

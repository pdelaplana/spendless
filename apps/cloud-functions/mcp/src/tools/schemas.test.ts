import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CATEGORIES, CATEGORY_LABELS, MOODS, expenseInput, expenseUpdateInput } from './schemas.js';

const base = { amount: 10, description: 'Lunch', category: 'need' };
const parse = (extra: Record<string, unknown> = {}) =>
  expenseInput.safeParse({ ...base, ...extra });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-10T09:30:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('expenseInput', () => {
  it('rounds the amount to 2 decimals', () => {
    expect(expenseInput.parse({ ...base, amount: 12.345 }).amount).toBe(12.35);
    expect(expenseInput.parse({ ...base, amount: 1e-7 + 5 }).amount).toBe(5);
  });

  it('refuses an amount that rounds below 0.01', () => {
    expect(parse({ amount: 0.004 }).success).toBe(false);
    expect(parse({ amount: 0 }).success).toBe(false);
    expect(parse({ amount: -3 }).success).toBe(false);
    expect(parse({ amount: 0.005 }).success).toBe(true);
  });

  it('trims the description and keeps 3 to 100 characters', () => {
    expect(expenseInput.parse({ ...base, description: '  Tea  ' }).description).toBe('Tea');
    expect(parse({ description: 'ab' }).success).toBe(false);
    expect(parse({ description: ' ab ' }).success).toBe(false);
    expect(parse({ description: 'a'.repeat(100) }).success).toBe(true);
    expect(parse({ description: 'a'.repeat(101) }).success).toBe(false);
  });

  it('accepts only the six stored categories', () => {
    for (const category of CATEGORIES) expect(parse({ category }).success).toBe(true);
    expect(parse({ category: 'Essentials' }).success).toBe(false);
    expect(expenseInput.safeParse({ amount: 1, description: 'Tea' }).success).toBe(false);
    expect(CATEGORY_LABELS).toEqual({
      need: 'Essentials',
      want: 'Rewards',
      rituals: 'Rituals',
      culture: 'Growth',
      connections: 'Connections',
      unexpected: 'Unexpected',
    });
  });

  it('turns a past date-only value into 12:00:00 UTC of that day without an offset', () => {
    expect(expenseInput.parse({ ...base, date: '2026-12-03' }).date).toEqual(
      new Date('2026-12-03T12:00:00Z'),
    );
  });

  it('keeps a full ISO date-time as given', () => {
    expect(expenseInput.parse({ ...base, date: '2026-12-03T23:30:00+02:00' }).date).toEqual(
      new Date('2026-12-03T21:30:00Z'),
    );
    expect(expenseInput.parse({ ...base, date: '2026-12-03T08:15:00.250Z' }).date).toEqual(
      new Date('2026-12-03T08:15:00.250Z'),
    );
  });

  it.each([
    '2026-02-30',
    '2026-13-01',
    'yesterday',
    '2026-12-03T10:00:00',
    '03/12/2026',
    '2026-12-3',
    '',
  ])('refuses the date %j', (date) => {
    expect(parse({ date }).success).toBe(false);
  });

  it('refuses an impossible date-time', () => {
    expect(parse({ date: '2026-02-30T10:00:00Z' }).success).toBe(false);
    expect(parse({ date: '2026-12-03T25:00:00Z' }).success).toBe(false);
  });

  it('cleans tags: trim, drop empty, remove case-insensitive duplicates', () => {
    expect(expenseInput.parse({ ...base, tags: [' Food ', 'food', ''] }).tags).toEqual(['Food']);
  });

  it('counts tags after cleaning and refuses a fourth', () => {
    expect(parse({ tags: ['a', 'b', 'c', 'A', ' '] }).success).toBe(true);
    expect(parse({ tags: ['a', 'b', 'c', 'd'] }).success).toBe(false);
  });

  it('limits notes to 500 characters', () => {
    expect(parse({ notes: 'n'.repeat(500) }).success).toBe(true);
    expect(parse({ notes: 'n'.repeat(501) }).success).toBe(false);
  });

  it('accepts only the six moods and known mood contexts', () => {
    for (const mood of MOODS) expect(parse({ mood }).success).toBe(true);
    expect(parse({ mood: 'joyful' }).success).toBe(false);
    expect(
      parse({ mood: 'happy', moodContexts: ['Great news', 'Rough day at work'] }).success,
    ).toBe(true);
    expect(parse({ mood: 'happy', moodContexts: ['made up'] }).success).toBe(false);
  });

  it('limits ratings to integers 0 to 5', () => {
    expect(parse({ satisfactionRating: 0, necessityRating: 5 }).success).toBe(true);
    expect(parse({ satisfactionRating: 6 }).success).toBe(false);
    expect(parse({ necessityRating: -1 }).success).toBe(false);
    expect(parse({ necessityRating: 2.5 }).success).toBe(false);
  });

  it('refuses fields that name an account, user, period or wallet ID, naming them', () => {
    const refused = parse({ accountId: 'x', uid: 'x', userId: 'x', periodId: 'x', walletId: 'x' });
    expect(refused.success).toBe(false);
    expect(refused.error?.issues).toEqual([
      expect.objectContaining({
        code: 'unrecognized_keys',
        message: 'Unknown fields: accountId, uid, userId, periodId, walletId.',
      }),
    ]);
  });

  it('refuses one unknown field with its name', () => {
    expect(parse({ walletName: 'Fun' }).error?.issues[0].message).toBe(
      'Unknown field: walletName.',
    );
  });

  it('limits the amount to 1000000000 after rounding', () => {
    expect(parse({ amount: 1e308 }).success).toBe(false);
    expect(parse({ amount: 1000000000.01 }).success).toBe(false);
    expect(parse({ amount: 1000000000 }).success).toBe(true);
  });

  it('keeps dates within the last 5 years and at most 2 days ahead', () => {
    expect(parse({ date: '2026-12-12T10:30:00Z' }).success).toBe(false);
    expect(parse({ date: '2026-12-13' }).success).toBe(false);
    expect(parse({ date: '2026-12-11T21:30:00Z' }).success).toBe(true);
    expect(parse({ date: '2026-12-10T21:30:00Z' }).success).toBe(true);
    expect(parse({ date: '2020-12-01' }).success).toBe(false);
    expect(parse({ date: '2022-12-10' }).success).toBe(true);
    const refused = parse({ date: '2026-12-13' });
    expect(refused.error?.issues[0]).toMatchObject({
      path: ['date'],
      message: 'must be within the last 5 years and at most 2 days ahead',
    });
  });

  it('limits tags to 30 characters each and 10 items before cleaning', () => {
    expect(parse({ tags: ['a'.repeat(30)] }).success).toBe(true);
    expect(parse({ tags: [` ${'a'.repeat(30)} `] }).success).toBe(true);
    expect(parse({ tags: ['a'.repeat(31)] }).success).toBe(false);
    expect(parse({ tags: Array.from({ length: 10 }, () => 'a') }).success).toBe(true);
    expect(parse({ tags: Array.from({ length: 11 }, () => 'a') }).success).toBe(false);
  });

  it('refuses moodContexts without a mood', () => {
    const refused = parse({ moodContexts: ['Great news'] });
    expect(refused.success).toBe(false);
    expect(refused.error?.issues[0]).toMatchObject({
      path: ['moodContexts'],
      message: 'needs mood',
    });
    expect(parse({ moodContexts: [] }).success).toBe(true);
  });
});

describe('stored instant of a date-only value', () => {
  const storedAt = (now: string, date: string, utcOffsetMinutes?: number) => {
    vi.setSystemTime(new Date(now));
    return expenseInput.parse({ ...base, date, utcOffsetMinutes }).date;
  };

  it('stores now for the local today of a user east of UTC', () => {
    expect(storedAt('2026-12-10T21:00:00Z', '2026-12-11', 600)).toEqual(
      new Date('2026-12-10T21:00:00Z'),
    );
  });

  it('stores local noon for the local tomorrow of a user east of UTC', () => {
    expect(storedAt('2026-12-10T21:00:00Z', '2026-12-12', 600)).toEqual(
      new Date('2026-12-12T02:00:00Z'),
    );
  });

  it('keeps the local tomorrow of a user west of UTC scheduled', () => {
    expect(storedAt('2026-12-10T23:00:00Z', '2026-12-11', -300)).toEqual(
      new Date('2026-12-11T17:00:00Z'),
    );
  });

  it('stores local noon for the local today of a user west of UTC once it has passed', () => {
    expect(storedAt('2026-12-10T23:00:00Z', '2026-12-10', -300)).toEqual(
      new Date('2026-12-10T17:00:00Z'),
    );
  });

  it('stores now for today without an offset when 12:00 UTC is still ahead', () => {
    expect(storedAt('2026-12-10T08:00:00Z', '2026-12-10')).toEqual(
      new Date('2026-12-10T08:00:00Z'),
    );
  });

  it('stores 12:00 UTC for today without an offset when it has passed', () => {
    expect(storedAt('2026-12-10T15:00:00Z', '2026-12-10')).toEqual(
      new Date('2026-12-10T12:00:00Z'),
    );
  });

  it('puts the edge offsets on the right local day', () => {
    expect(storedAt('2026-12-10T10:00:00Z', '2026-12-11', 840)).toEqual(
      new Date('2026-12-10T10:00:00Z'),
    );
    expect(storedAt('2026-12-10T10:00:00Z', '2026-12-10', 840)).toEqual(
      new Date('2026-12-09T22:00:00Z'),
    );
    expect(storedAt('2026-12-09T13:00:00Z', '2026-12-09', -720)).toEqual(
      new Date('2026-12-09T13:00:00Z'),
    );
    expect(storedAt('2026-12-10T11:59:00Z', '2026-12-09', -720)).toEqual(
      new Date('2026-12-10T00:00:00Z'),
    );
    expect(storedAt('2026-12-10T11:59:00Z', '2026-12-10', -720)).toEqual(
      new Date('2026-12-11T00:00:00Z'),
    );
  });

  it('checks the date window on the shifted instant', () => {
    expect(parse({ date: '2026-12-12', utcOffsetMinutes: 840 }).success).toBe(true);
    const refused = parse({ date: '2026-12-12', utcOffsetMinutes: -720 });
    expect(refused.error?.issues[0]).toMatchObject({
      path: ['date'],
      message: 'must be within the last 5 years and at most 2 days ahead',
    });
  });

  it.each([900, -721, 12.5])('refuses the offset %j', (utcOffsetMinutes) => {
    expect(parse({ date: '2026-12-10', utcOffsetMinutes }).success).toBe(false);
  });

  it('keeps a full date-time as given whatever the offset', () => {
    expect(storedAt('2026-12-10T08:00:00Z', '2026-12-10T11:00:00Z', 600)).toEqual(
      new Date('2026-12-10T11:00:00Z'),
    );
  });

  it('drops the offset from the parsed input', () => {
    expect(expenseInput.parse({ ...base, utcOffsetMinutes: 600 })).not.toHaveProperty(
      'utcOffsetMinutes',
    );
  });
});

describe('expenseUpdateInput', () => {
  it('refuses an offset without a field to change', () => {
    const refused = expenseUpdateInput.safeParse({ expenseId: 'e1', utcOffsetMinutes: 600 });
    expect(refused.error?.issues[0].message).toBe('Nothing to update.');
  });

  it('stores a sent date-only value on the local day and leaves a missing date out', () => {
    vi.setSystemTime(new Date('2026-12-10T21:00:00Z'));
    expect(
      expenseUpdateInput.parse({ expenseId: 'e1', date: '2026-12-11', utcOffsetMinutes: 600 }),
    ).toEqual({ expenseId: 'e1', date: new Date('2026-12-10T21:00:00Z') });
    expect(expenseUpdateInput.parse({ expenseId: 'e1', amount: 5, utcOffsetMinutes: 600 })).toEqual(
      { expenseId: 'e1', amount: 5 },
    );
  });
});

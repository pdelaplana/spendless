import { Timestamp } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import { FakeFirestore } from '../testing/fakeFirestore.js';

const { fake } = vi.hoisted(() => ({ fake: { current: undefined as unknown } }));

vi.mock('../firebase.js', () => ({
  db: new Proxy(
    {},
    {
      get: (_target, prop) => {
        const current = fake.current as Record<string | symbol, (...args: unknown[]) => unknown>;
        return (...args: unknown[]) => current[prop](...args);
      },
    },
  ),
}));

import { registerGetProgress } from './getProgress.js';
import { expenseInput } from './schemas.js';

const NOW = new Date('2026-12-10T09:30:00Z');
const DAY = 24 * 60 * 60 * 1000;
const ts = (iso: string) => Timestamp.fromDate(new Date(iso));
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();
const HISTORY_NOTE = 'History older than 30 days needs premium.';
const NO_PERIOD = 'Start a period in the Spendless app first.';

type Progress = {
  period: { name: string; startAt: string; endAt: string; daysLeft: number } | null;
  targetSpend: number | null;
  spent: number;
  scheduled: number;
  left: number | null;
  wallets: Array<{
    name: string;
    limit: number | null;
    spent: number | null;
    available: number | null;
  }>;
  categories: Array<{ category: string; label: string; total: number }>;
  currency: string;
  plan: string;
  pastPeriods: Array<{
    name: string;
    startAt: string;
    endAt: string;
    budget: number | null;
    spent: number;
  }>;
  note?: string;
  message?: string;
};

type Result = {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
  structuredContent?: Progress;
};

type Config = {
  title: string;
  description: string;
  annotations: unknown;
  inputSchema: z.ZodType;
  outputSchema: z.ZodType;
};

let db: FakeFirestore;
let config: Config;
let handler: (input: unknown, ctx: unknown) => Promise<Result>;

const register = (uid = 'u1') => {
  registerGetProgress(
    {
      registerTool: (name: string, cfg: Config, cb: typeof handler) => {
        expect(name).toBe('get_progress');
        config = cfg;
        handler = cb;
      },
    } as never,
    uid,
  );
};

const run = async () => {
  const result = await handler(config.inputSchema.parse({}), {});
  expect(result.isError).toBeUndefined();
  return result.structuredContent as Progress;
};

const account = (premium = true) =>
  db.table('accounts').set('u1', {
    onboardingCompleted: true,
    currency: 'EUR',
    subscriptionTier: premium ? 'premium' : 'essentials',
  });

const period = (id: string, startAt: string, extra: Record<string, unknown> = {}) =>
  db.table('accounts/u1/periods').set(id, {
    name: `Period ${id}`,
    goals: '',
    targetSpend: 1000,
    targetSavings: 0,
    startAt: ts(startAt),
    endAt: ts('2026-12-31T00:00:00Z'),
    closedAt: null,
    ...extra,
  });

const wallet = (periodId: string, id: string, extra: Record<string, unknown> = {}) =>
  db.table(`accounts/u1/periods/${periodId}/wallets`).set(id, {
    name: id,
    isDefault: false,
    spendingLimit: 0,
    currentBalance: 0,
    ...extra,
  });

const spend = (
  id: string,
  amount: number,
  date: string,
  extra: Record<string, unknown> = {},
  uid = 'u1',
) =>
  db.table(`accounts/${uid}/spending`).set(id, {
    accountId: uid,
    periodId: 'p1',
    walletId: 'w1',
    category: 'want',
    amount,
    date: ts(date),
    ...extra,
  });

const closedPeriod = (id: string, startAt: string, extra: Record<string, unknown> = {}) =>
  period(id, startAt, {
    endAt: ts(new Date(new Date(startAt).getTime() + 20 * DAY).toISOString()),
    closedAt: ts(startAt),
    ...extra,
  });

const seedCurrent = (premium = true) => {
  account(premium);
  period('p1', '2026-12-01T00:00:00Z');
  wallet('w1', 'w1', { isDefault: true });
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  db = new FakeFirestore();
  fake.current = db;
  register();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('get_progress registration', () => {
  it('declares read-only annotations, a description and convertible schemas', () => {
    expect(config.title).toBe('Get progress');
    expect(config.annotations).toEqual({
      title: 'Get progress',
      readOnlyHint: true,
      openWorldHint: false,
    });
    expect(config.description).toMatch(/currency/);
    expect(config.description).toMatch(/read-only/i);
    expect(() =>
      config.inputSchema['~standard'].jsonSchema.input({ target: 'draft-2020-12' }),
    ).not.toThrow();
    expect(() =>
      config.outputSchema['~standard'].jsonSchema.output({ target: 'draft-2020-12' }),
    ).not.toThrow();
  });

  it('takes no input fields and ignores unknown ones', () => {
    expect(config.inputSchema.parse({})).toEqual({});
    expect(config.inputSchema.parse({ accountId: 'u2' })).toEqual({});
  });
});

describe('get_progress current period', () => {
  it('sums spent and scheduled and subtracts both from the target', async () => {
    seedCurrent();
    spend('a', 100, '2026-12-05T12:00:00Z');
    spend('b', 40, '2026-12-20T12:00:00Z');
    const result = await handler(config.inputSchema.parse({}), {});
    const progress = result.structuredContent as Progress;
    expect(progress).toMatchObject({
      targetSpend: 1000,
      spent: 100,
      scheduled: 40,
      left: 860,
      currency: 'EUR',
      plan: 'premium',
    });
    expect(JSON.parse(result.content[0].text)).toEqual(progress);
    expect(() => (config.outputSchema as z.ZodType).parse(progress)).not.toThrow();
  });

  it('counts an expense dated exactly now as spent', async () => {
    seedCurrent();
    spend('a', 15, NOW.toISOString());
    const progress = await run();
    expect(progress).toMatchObject({ spent: 15, scheduled: 0 });
  });

  it('returns the period with ISO dates and the days left rounded up', async () => {
    seedCurrent();
    const progress = await run();
    expect(progress.period).toEqual({
      name: 'Period p1',
      startAt: '2026-12-01T00:00:00.000Z',
      endAt: '2026-12-31T00:00:00.000Z',
      daysLeft: 21,
    });
  });

  it('rounds a partial day up and never goes below 0', async () => {
    seedCurrent();
    period('p1', '2026-12-01T00:00:00Z', { endAt: ts('2026-12-10T10:30:00Z') });
    expect((await run()).period?.daysLeft).toBe(1);
    period('p1', '2026-12-01T00:00:00Z', { endAt: ts('2026-12-10T09:30:00Z') });
    expect((await run()).period?.daysLeft).toBe(0);
    period('p1', '2026-12-01T00:00:00Z', { endAt: ts('2026-12-08T00:00:00Z') });
    expect((await run()).period?.daysLeft).toBe(0);
  });

  it('gives a negative left when overspent', async () => {
    seedCurrent();
    period('p1', '2026-12-01T00:00:00Z', { targetSpend: 100 });
    spend('a', 90, '2026-12-05T12:00:00Z');
    spend('b', 30.25, '2026-12-20T12:00:00Z');
    expect(await run()).toMatchObject({ spent: 90, scheduled: 30.25, left: -20.25 });
  });

  it('rounds money to 2 decimals', async () => {
    seedCurrent();
    spend('a', 0.1, '2026-12-05T12:00:00Z');
    spend('b', 0.2, '2026-12-06T12:00:00Z');
    spend('c', 0.1, '2026-12-20T12:00:00Z');
    spend('d', 0.2, '2026-12-21T12:00:00Z');
    expect(await run()).toMatchObject({ spent: 0.3, scheduled: 0.3, left: 999.4 });
  });

  it('gives null target and left when targetSpend is missing or not a number', async () => {
    seedCurrent();
    spend('a', 10, '2026-12-05T12:00:00Z');
    for (const targetSpend of [undefined, 'abc', null]) {
      period('p1', '2026-12-01T00:00:00Z', { targetSpend });
      expect(await run()).toMatchObject({ targetSpend: null, left: null, spent: 10 });
    }
  });

  it('lists the wallets of the period in context order with their stored balance', async () => {
    account();
    period('p1', '2026-12-01T00:00:00Z');
    wallet('p1', 'w1', {
      name: 'Main',
      isDefault: true,
      spendingLimit: 300,
      currentBalance: 120.5,
    });
    wallet('p1', 'w2', { name: 'Fun', spendingLimit: 0, currentBalance: 12 });
    wallet('p1', 'w0', { name: 'Alpha', spendingLimit: 50, currentBalance: 60 });
    db.table('accounts/u1/periods/other/wallets').set('x', { name: 'Elsewhere' });
    const progress = await run();
    expect(progress.wallets).toEqual([
      { name: 'Main', limit: 300, spent: 120.5, available: 179.5 },
      { name: 'Alpha', limit: 50, spent: 60, available: -10 },
      { name: 'Fun', limit: null, spent: 12, available: null },
    ]);
  });

  it('totals categories largest first, labeled, past and future dated', async () => {
    seedCurrent();
    spend('a', 10, '2026-12-05T12:00:00Z', { category: 'want' });
    spend('b', 50, '2026-12-06T12:00:00Z', { category: 'need' });
    spend('c', 5.5, '2026-12-20T12:00:00Z', { category: 'want' });
    spend('d', 20, '2026-12-07T12:00:00Z', { category: 'culture' });
    spend('e', 3, '2026-12-07T12:00:00Z', { category: 'mystery' });
    const progress = await run();
    expect(progress.categories).toEqual([
      { category: 'need', label: 'Essentials', total: 50 },
      { category: 'culture', label: 'Growth', total: 20 },
      { category: 'want', label: 'Rewards', total: 15.5 },
      { category: 'mystery', label: 'mystery', total: 3 },
    ]);
  });

  it('gives empty categories when there is no expense', async () => {
    seedCurrent();
    expect(await run()).toMatchObject({ spent: 0, scheduled: 0, left: 1000, categories: [] });
  });

  it('counts only expenses of the current period', async () => {
    seedCurrent();
    spend('a', 10, '2026-12-05T12:00:00Z');
    spend('b', 999, '2026-11-05T12:00:00Z', { periodId: 'p0' });
    expect(await run()).toMatchObject({ spent: 10 });
  });

  it("never counts another user's expenses", async () => {
    seedCurrent();
    spend('a', 10, '2026-12-05T12:00:00Z');
    spend('z', 777, '2026-12-05T12:00:00Z', {}, 'u2');
    db.table('accounts/u2/periods').set('p1', { name: 'Theirs' });
    closedPeriod('p0', '2026-11-01T00:00:00Z');
    spend('y', 555, '2026-11-05T12:00:00Z', { periodId: 'p0' }, 'u2');
    const progress = await run();
    expect(progress).toMatchObject({ spent: 10, categories: [{ total: 10 }] });
    expect(progress.pastPeriods[0].spent).toBe(0);
  });
});

describe('get_progress free plan', () => {
  it('cuts expenses older than 30 days and adds the note when the period began 45 days ago', async () => {
    account(false);
    period('p1', daysAgo(45));
    wallet('p1', 'w1', { isDefault: true });
    spend('old', 500, daysAgo(40));
    spend('new', 25, daysAgo(5));
    spend('future', 5, '2026-12-20T12:00:00Z');
    const progress = await run();
    expect(progress).toMatchObject({
      spent: 25,
      scheduled: 5,
      left: 970,
      plan: 'essentials',
      note: HISTORY_NOTE,
    });
    expect(progress.categories).toEqual([{ category: 'want', label: 'Rewards', total: 30 }]);
  });

  it('orders the current period query by date descending for both plans', async () => {
    for (const premium of [false, true]) {
      db = new FakeFirestore();
      fake.current = db;
      account(premium);
      period('p1', daysAgo(10));
      const queries: Array<{ filters: unknown[]; orders: unknown[] }> = [];
      const original = db.collection.bind(db);
      db.collection = (name: string) => {
        const collection = original(name);
        if (name !== 'accounts/u1/spending') return collection;
        const record = { filters: [] as unknown[], orders: [] as unknown[] };
        const where = collection.where.bind(collection);
        const orderBy = collection.orderBy.bind(collection);
        const get = collection.get.bind(collection);
        collection.where = (field, op, value) => {
          record.filters.push([field, op]);
          return where(field, op, value);
        };
        collection.orderBy = (field, direction) => {
          record.orders.push([field, direction]);
          return orderBy(field, direction);
        };
        collection.get = () => {
          queries.push(record);
          return get();
        };
        return collection;
      };
      await run();
      expect(queries).toEqual([
        {
          filters: premium
            ? [['periodId', '==']]
            : [
                ['periodId', '=='],
                ['date', '>='],
              ],
          orders: [['date', 'desc']],
        },
      ]);
    }
  });

  it('counts a date-only expense of the local today as spent', async () => {
    account(false);
    period('p1', daysAgo(10));
    vi.setSystemTime(new Date('2026-12-10T21:00:00Z'));
    const { date } = expenseInput.parse({
      amount: 12,
      description: 'Lunch',
      category: 'want',
      date: '2026-12-11',
      utcOffsetMinutes: 600,
    });
    spend('today', 12, (date as Date).toISOString());
    expect(await run()).toMatchObject({ spent: 12, scheduled: 0 });
  });

  it('adds no note when the period began within 30 days', async () => {
    account(false);
    period('p1', daysAgo(10));
    wallet('p1', 'w1', { isDefault: true });
    spend('a', 25, daysAgo(5));
    expect((await run()).note).toBeUndefined();
  });

  it('counts the old expenses and adds no note for a premium user', async () => {
    account(true);
    period('p1', daysAgo(45));
    wallet('p1', 'w1', { isDefault: true });
    spend('old', 500, daysAgo(40));
    spend('new', 25, daysAgo(5));
    const progress = await run();
    expect(progress.spent).toBe(525);
    expect(progress.note).toBeUndefined();
  });

  it('counts every expense of a past period for a free user', async () => {
    account(false);
    period('p1', daysAgo(5));
    wallet('p1', 'w1', { isDefault: true });
    closedPeriod('p0', daysAgo(90));
    spend('old', 300, daysAgo(80), { periodId: 'p0' });
    spend('older', 20.5, daysAgo(75), { periodId: 'p0' });
    const progress = await run();
    expect(progress.pastPeriods).toHaveLength(1);
    expect(progress.pastPeriods[0].spent).toBe(320.5);
    expect(progress.note).toBeUndefined();
  });
});

describe('get_progress past periods', () => {
  it('lists the 5 newest periods before the current one for 7 older periods', async () => {
    seedCurrent();
    for (let i = 1; i <= 7; i++) {
      closedPeriod(`old${i}`, `2026-0${i}-01T00:00:00Z`);
    }
    closedPeriod('later', '2027-01-01T00:00:00Z');
    const progress = await run();
    expect(progress.pastPeriods.map((item) => item.name)).toEqual([
      'Period old7',
      'Period old6',
      'Period old5',
      'Period old4',
      'Period old3',
    ]);
    expect(progress.pastPeriods[0]).toMatchObject({
      startAt: '2026-07-01T00:00:00.000Z',
      endAt: '2026-07-21T00:00:00.000Z',
    });
  });

  it('sums the wallet limits as the budget', async () => {
    seedCurrent();
    closedPeriod('p0', '2026-11-01T00:00:00Z');
    wallet('p0', 'a', { spendingLimit: 300 });
    wallet('p0', 'b', { spendingLimit: 200 });
    wallet('p0', 'c', { spendingLimit: 0 });
    spend('a', 120.1, '2026-11-05T12:00:00Z', { periodId: 'p0' });
    spend('b', 0.2, '2026-11-06T12:00:00Z', { periodId: 'p0' });
    const progress = await run();
    expect(progress.pastPeriods).toEqual([
      {
        name: 'Period p0',
        startAt: '2026-11-01T00:00:00.000Z',
        endAt: '2026-11-21T00:00:00.000Z',
        budget: 500,
        spent: 120.3,
      },
    ]);
  });

  it('uses the targetSpend as the budget when there are no wallets or all limits are 0', async () => {
    seedCurrent();
    closedPeriod('p0', '2026-11-01T00:00:00Z', { targetSpend: 800 });
    closedPeriod('p00', '2026-10-01T00:00:00Z', { targetSpend: 650 });
    wallet('p00', 'a', { spendingLimit: 0 });
    closedPeriod('p000', '2026-09-01T00:00:00Z', { targetSpend: undefined });
    const budgets = (await run()).pastPeriods.map((item) => [item.name, item.budget, item.spent]);
    expect(budgets).toEqual([
      ['Period p0', 800, 0],
      ['Period p00', 650, 0],
      ['Period p000', null, 0],
    ]);
  });

  it('lists the 5 newest periods when there is no open period', async () => {
    account();
    for (let i = 1; i <= 6; i++) {
      closedPeriod(`old${i}`, `2026-0${i}-01T00:00:00Z`);
    }
    spend('a', 12, '2026-06-05T12:00:00Z', { periodId: 'old6' });
    const result = await handler(config.inputSchema.parse({}), {});
    const progress = result.structuredContent as Progress;
    expect(result.isError).toBeUndefined();
    expect(progress).toMatchObject({
      period: null,
      targetSpend: null,
      spent: 0,
      scheduled: 0,
      left: null,
      wallets: [],
      categories: [],
      currency: 'EUR',
      plan: 'premium',
      message: NO_PERIOD,
    });
    expect(progress.pastPeriods.map((item) => item.name)).toEqual([
      'Period old6',
      'Period old5',
      'Period old4',
      'Period old3',
      'Period old2',
    ]);
    expect(progress.pastPeriods[0].spent).toBe(12);
    expect(() => (config.outputSchema as z.ZodType).parse(progress)).not.toThrow();
  });

  it('gives an empty past list when there is no earlier period', async () => {
    seedCurrent();
    expect((await run()).pastPeriods).toEqual([]);
  });
});

describe('get_progress other cases', () => {
  it('reports the setup message when onboarding is not complete', async () => {
    const result = await handler({}, {});
    expect(result).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'Finish setup in the Spendless app first.' }],
    });
  });

  it('writes nothing', async () => {
    seedCurrent();
    closedPeriod('p0', '2026-11-01T00:00:00Z');
    spend('a', 100, '2026-12-05T12:00:00Z');
    const snapshot = () =>
      JSON.stringify(
        [...db.collections]
          .filter(([name, table]) => name !== 'mcpRateLimits' && table.size > 0)
          .map(([name, table]) => [name, [...table]]),
      );
    const before = snapshot();
    await run();
    expect(snapshot()).toBe(before);
  });
});

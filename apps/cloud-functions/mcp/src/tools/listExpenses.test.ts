import { Timestamp } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import type { Expense } from '../data/spending.js';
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

import { registerListExpenses } from './listExpenses.js';

const NOW = new Date('2026-12-10T09:30:00Z');
const DAY = 24 * 60 * 60 * 1000;
const ts = (iso: string) => Timestamp.fromDate(new Date(iso));
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();
const HISTORY_NOTE = 'History older than 30 days needs premium.';
const BAD_CURSOR = 'Invalid cursor. Start again without a cursor.';

type Result = {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
  structuredContent?: { expenses: Expense[]; nextCursor: string | null; note?: string };
};

type Config = {
  title: string;
  description: string;
  annotations: unknown;
  inputSchema: z.ZodType;
  outputSchema: z.ZodType;
};

type Query = { filters: unknown[][]; orders: unknown[][]; max?: number; after?: string };

let db: FakeFirestore;
let config: Config;
let handler: (input: unknown, ctx: unknown) => Promise<Result>;
let queries: Query[];

const register = (uid = 'u1') => {
  registerListExpenses(
    {
      registerTool: (name: string, cfg: Config, cb: typeof handler) => {
        expect(name).toBe('list_expenses');
        config = cfg;
        handler = cb;
      },
    } as never,
    uid,
  );
};

const run = (raw: unknown = {}) => handler(config.inputSchema.parse(raw), {});

const spyOnSpending = () => {
  queries = [];
  const original = db.collection.bind(db);
  db.collection = (name: string) => {
    const collection = original(name);
    if (name !== 'accounts/u1/spending') return collection;
    const record: Query = { filters: [], orders: [] };
    const get = collection.get.bind(collection);
    const where = collection.where.bind(collection);
    const orderBy = collection.orderBy.bind(collection);
    const limit = collection.limit.bind(collection);
    const startAfter = collection.startAfter.bind(collection);
    collection.where = (field, op, value) => {
      record.filters.push([field, op, value]);
      return where(field, op, value);
    };
    collection.orderBy = (field, direction) => {
      record.orders.push([typeof field === 'string' ? field : '__name__', direction]);
      return orderBy(field, direction);
    };
    collection.limit = (count) => {
      record.max = count;
      return limit(count);
    };
    collection.startAfter = (snapshot) => {
      record.after = snapshot.id;
      return startAfter(snapshot);
    };
    collection.get = () => {
      queries.push(record);
      return get();
    };
    return collection;
  };
};

const spend = (overrides: Record<string, unknown> = {}) => ({
  accountId: 'u1',
  periodId: 'p1',
  walletId: 'w1',
  date: ts('2026-12-05T12:00:00Z'),
  category: 'want',
  amount: 20,
  description: 'Lunch',
  notes: '',
  tags: [],
  recurring: false,
  personalReflections: [],
  emotionalState: 'neutral',
  emotionalContext: [],
  satisfactionRating: 0,
  necessityRating: 0,
  createdAt: ts('2026-12-05T12:00:00Z'),
  updatedAt: ts('2026-12-05T12:00:00Z'),
  ...overrides,
});

const add = (id: string, overrides: Record<string, unknown> = {}, uid = 'u1') =>
  db.table(`accounts/${uid}/spending`).set(id, spend(overrides));

const wallet = (periodId: string, id: string, name: string, isDefault = false) =>
  db.table(`accounts/u1/periods/${periodId}/wallets`).set(id, {
    name,
    isDefault,
    spendingLimit: 0,
    currentBalance: 0,
  });

const seed = (premium = true) => {
  db.table('accounts').set('u1', {
    onboardingCompleted: true,
    currency: 'EUR',
    subscriptionTier: premium ? 'premium' : 'essentials',
  });
  db.table('accounts/u1/periods').set('p1', {
    name: 'December',
    startAt: ts('2026-12-01T00:00:00Z'),
    endAt: ts('2026-12-31T00:00:00Z'),
    closedAt: null,
  });
  wallet('p1', 'w1', 'Default Wallet', true);
  wallet('p1', 'w2', 'Fun');
};

const ids = (result: Result) => result.structuredContent?.expenses.map((e) => e.id);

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

describe('list_expenses registration', () => {
  it('declares annotations, description and convertible schemas', () => {
    expect(config.title).toBe('List expenses');
    expect(config.annotations).toEqual({
      title: 'List expenses',
      readOnlyHint: true,
      openWorldHint: false,
    });
    expect(config.description).toMatch(/newest first/);
    expect(config.description).toMatch(/nextCursor/);
    expect(() =>
      config.inputSchema['~standard'].jsonSchema.input({ target: 'draft-2020-12' }),
    ).not.toThrow();
    expect(() =>
      config.outputSchema['~standard'].jsonSchema.output({ target: 'draft-2020-12' }),
    ).not.toThrow();
  });
});

describe('list_expenses input', () => {
  it('uses limit 20 by default and refuses 0, 101, 500 and 1.5', () => {
    expect(config.inputSchema.parse({})).toMatchObject({ limit: 20 });
    for (const limit of [0, 101, 500, 1.5]) {
      expect(() => config.inputSchema.parse({ limit })).toThrow();
    }
    expect(config.inputSchema.parse({ limit: 100 })).toMatchObject({ limit: 100 });
  });

  it('refuses from after to, bad dates, bad categories and a long cursor', () => {
    expect(() => config.inputSchema.parse({ from: '2026-12-05', to: '2026-12-04' })).toThrow();
    expect(() => config.inputSchema.parse({ from: 'yesterday' })).toThrow();
    expect(() => config.inputSchema.parse({ from: '2026-02-30' })).toThrow();
    expect(() => config.inputSchema.parse({ category: 'food' })).toThrow();
    expect(() => config.inputSchema.parse({ cursor: 'a'.repeat(301) })).toThrow();
    expect(config.inputSchema.parse({ cursor: 'a'.repeat(300) })).toBeDefined();
  });

  it('accepts a same-day range and does not limit dates to a window', () => {
    expect(config.inputSchema.parse({ from: '2026-12-05', to: '2026-12-05' })).toBeDefined();
    expect(config.inputSchema.parse({ from: '2001-01-01', to: '2040-01-01' })).toBeDefined();
    expect(
      config.inputSchema.parse({ from: '2026-12-05T10:00:00+02:00', to: '2026-12-05T09:00:00Z' }),
    ).toBeDefined();
  });

  it('takes no account, user, period or wallet id', () => {
    const published = config.inputSchema['~standard'].jsonSchema.input({
      target: 'draft-2020-12',
    }) as { properties: object };
    expect(Object.keys(published.properties).sort()).toEqual([
      'category',
      'cursor',
      'from',
      'limit',
      'to',
      'utcOffsetMinutes',
      'walletName',
    ]);
  });

  it('refuses an offset outside -720 to 840 or with a fraction', () => {
    for (const utcOffsetMinutes of [900, -721, 12.5]) {
      expect(() => config.inputSchema.parse({ from: '2026-12-05', utcOffsetMinutes })).toThrow();
    }
  });

  it('compares from and to after the offset shift', () => {
    expect(() =>
      config.inputSchema.parse({
        from: '2026-12-05',
        to: '2026-12-05T05:00:00Z',
        utcOffsetMinutes: 600,
      }),
    ).not.toThrow();
  });
});

describe('list_expenses current period', () => {
  it('filters on the current period, newest first, with wallet names', async () => {
    seed();
    add('old', { date: ts('2026-12-02T12:00:00Z') });
    add('new', { date: ts('2026-12-08T12:00:00Z'), walletId: 'w2', tags: ['Food'] });
    add('other-period', { periodId: 'p0', date: ts('2026-11-20T12:00:00Z') });
    spyOnSpending();
    const result = await run();
    expect(ids(result)).toEqual(['new', 'old']);
    expect(result.structuredContent?.nextCursor).toBeNull();
    expect(result.structuredContent?.note).toBeUndefined();
    expect(result.structuredContent?.expenses[0]).toMatchObject({
      wallet: 'Fun',
      category: 'want',
      categoryLabel: 'Rewards',
      date: '2026-12-08T12:00:00.000Z',
      tags: ['Food'],
    });
    expect(result.structuredContent?.expenses[1].wallet).toBe('Default Wallet');
    expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
    expect(queries).toEqual([
      {
        filters: [['periodId', '==', 'p1']],
        orders: [
          ['date', 'desc'],
          ['__name__', 'desc'],
        ],
        max: 21,
      },
    ]);
  });

  it('returns the open-period note when no period is open and no dates are given', async () => {
    seed();
    db.table('accounts/u1/periods').set('p1', {
      name: 'December',
      startAt: ts('2026-12-01T00:00:00Z'),
      endAt: ts('2026-12-31T00:00:00Z'),
      closedAt: ts('2026-12-09T00:00:00Z'),
    });
    add('e1');
    spyOnSpending();
    const result = await run();
    expect(result.structuredContent).toEqual({
      expenses: [],
      nextCursor: null,
      note: 'No open period. Give a date range to read older expenses.',
    });
    expect(queries).toEqual([]);
  });

  it('filters by category', async () => {
    seed();
    add('a', { category: 'need' });
    add('b', { category: 'want' });
    expect(ids(await run({ category: 'need' }))).toEqual(['a']);
  });

  it('filters by wallet name, trimmed and in any case, across all matching wallets', async () => {
    seed();
    wallet('p1', 'w3', 'fun');
    add('a', { walletId: 'w1' });
    add('b', { walletId: 'w2', date: ts('2026-12-06T12:00:00Z') });
    add('c', { walletId: 'w3', date: ts('2026-12-07T12:00:00Z') });
    spyOnSpending();
    const result = await run({ walletName: '  FUN ' });
    expect(ids(result)).toEqual(['c', 'b']);
    expect(queries[0].filters).toContainEqual(['walletId', 'in', ['w2', 'w3']]);
  });

  it('lists the wallet names when none matches', async () => {
    seed();
    const result = await run({ walletName: 'Holiday' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe('No wallet named "Holiday". Wallets: Default Wallet, Fun');
  });

  it('does not show another user expenses', async () => {
    seed();
    add('mine');
    add('theirs', {}, 'u2');
    add('forged', { accountId: 'u2' }, 'u2');
    expect(ids(await run())).toEqual(['mine']);
  });
});

describe('list_expenses date range', () => {
  const seedPeriods = () => {
    seed();
    db.table('accounts/u1/periods').set('p0', {
      name: 'November',
      startAt: ts('2026-11-01T00:00:00Z'),
      endAt: ts('2026-11-30T23:59:59Z'),
      closedAt: ts('2026-12-01T00:00:00Z'),
    });
    wallet('p0', 'v1', 'Default Wallet', true);
    wallet('p0', 'v2', 'Fun');
  };

  it('reads across two periods, filtering on date only', async () => {
    seedPeriods();
    add('dec', { date: ts('2026-12-02T12:00:00Z'), walletId: 'w2' });
    add('nov', { date: ts('2026-11-20T12:00:00Z'), periodId: 'p0', walletId: 'v1' });
    add('before', { date: ts('2026-10-20T12:00:00Z'), periodId: 'p0' });
    spyOnSpending();
    const result = await run({ from: '2026-11-15', to: '2026-12-31' });
    expect(ids(result)).toEqual(['dec', 'nov']);
    expect(result.structuredContent?.expenses.map((e) => e.wallet)).toEqual([
      'Fun',
      'Default Wallet',
    ]);
    expect(queries[0].filters).toEqual([
      ['date', '>=', new Date('2026-11-15T00:00:00.000Z')],
      ['date', '<=', new Date('2026-12-31T23:59:59.999Z')],
    ]);
  });

  it('includes an expense at 23:30 UTC of a date-only to, and excludes the next day', async () => {
    seed();
    add('late', { date: ts('2026-12-05T23:30:00Z') });
    add('next', { date: ts('2026-12-06T00:00:00Z') });
    add('early', { date: ts('2026-12-05T00:00:00Z') });
    expect(ids(await run({ from: '2026-12-05', to: '2026-12-05' }))).toEqual(['late', 'early']);
  });

  it('reads a date-only range as the local day of the offset', async () => {
    seed();
    add('morning', { date: ts('2026-12-10T21:00:00Z') });
    add('next-day', { date: ts('2026-12-11T14:30:00Z') });
    add('day-before', { date: ts('2026-12-10T13:59:59Z') });
    vi.setSystemTime(new Date('2026-12-10T21:00:00Z'));
    spyOnSpending();
    const result = await run({ from: '2026-12-11', to: '2026-12-11', utcOffsetMinutes: 600 });
    expect(ids(result)).toEqual(['morning']);
    expect(queries[0].filters).toEqual([
      ['date', '>=', new Date('2026-12-10T14:00:00.000Z')],
      ['date', '<=', new Date('2026-12-11T13:59:59.999Z')],
    ]);
  });

  it('returns a legacy document that passes the output schema', async () => {
    seed();
    add('legacy', { amount: '12.50', description: 123, tags: null });
    const result = await run({ from: '2026-12-01' });
    expect(() => config.outputSchema.parse(result.structuredContent)).not.toThrow();
    expect(result.structuredContent?.expenses[0]).toMatchObject({
      amount: 12.5,
      description: '123',
      tags: [],
    });
  });

  it('accepts a date-time with offset', async () => {
    seed();
    add('a', { date: ts('2026-12-05T10:00:00Z') });
    add('b', { date: ts('2026-12-05T12:00:00Z') });
    expect(ids(await run({ from: '2026-12-05T13:00:00+02:00' }))).toEqual(['b']);
  });

  it('works with only from or only to, and with no open period', async () => {
    seed();
    db.table('accounts/u1/periods').set('p1', {
      name: 'December',
      startAt: ts('2026-12-01T00:00:00Z'),
      endAt: ts('2026-12-31T00:00:00Z'),
      closedAt: ts('2026-12-09T00:00:00Z'),
    });
    add('a', { date: ts('2026-12-02T12:00:00Z') });
    add('b', { date: ts('2026-12-06T12:00:00Z') });
    expect(ids(await run({ from: '2026-12-05' }))).toEqual(['b']);
    expect(ids(await run({ to: '2026-12-05' }))).toEqual(['a']);
  });

  it('filters by category together with the range', async () => {
    seed();
    add('a', { category: 'need' });
    add('b', { category: 'culture' });
    expect(ids(await run({ from: '2026-12-01', category: 'culture' }))).toEqual(['b']);
  });

  it('uses the wallet ids of both periods when each has a Fun wallet', async () => {
    seedPeriods();
    add('dec', { date: ts('2026-12-02T12:00:00Z'), walletId: 'w2' });
    add('nov', { date: ts('2026-11-20T12:00:00Z'), periodId: 'p0', walletId: 'v2' });
    add('main', { date: ts('2026-11-21T12:00:00Z'), periodId: 'p0', walletId: 'v1' });
    spyOnSpending();
    const result = await run({ from: '2026-11-01', walletName: 'fun' });
    expect(ids(result)).toEqual(['dec', 'nov']);
    const wallets = queries[0].filters.find(([field]) => field === 'walletId');
    expect([...(wallets?.[2] as string[])].sort()).toEqual(['v2', 'w2']);
  });

  it('reads the wallets of closed periods outside the range too', async () => {
    seedPeriods();
    db.table('accounts/u1/periods').set('p-old', {
      name: 'Old',
      startAt: ts('2026-01-01T00:00:00Z'),
      endAt: ts('2026-01-31T00:00:00Z'),
      closedAt: ts('2026-02-01T00:00:00Z'),
    });
    wallet('p-old', 'o1', 'Fun');
    add('dec', { date: ts('2026-12-02T12:00:00Z'), walletId: 'w2' });
    spyOnSpending();
    const result = await run({ from: '2026-11-01', walletName: 'Fun' });
    expect(ids(result)).toEqual(['dec']);
    const wallets = queries[0].filters.find(([field]) => field === 'walletId');
    expect([...(wallets?.[2] as string[])].sort()).toEqual(['o1', 'v2', 'w2']);
  });

  it('returns a statement line dated inside the range but stored under a closed period', async () => {
    seedPeriods();
    db.table('accounts/u1/periods').set('p-old', {
      name: 'Old',
      startAt: ts('2026-01-01T00:00:00Z'),
      endAt: ts('2026-01-31T00:00:00Z'),
      closedAt: ts('2026-02-01T00:00:00Z'),
    });
    wallet('p-old', 'o1', 'Fun');
    add('line', { date: ts('2026-11-20T12:00:00Z'), periodId: 'p-old', walletId: 'o1' });
    const result = await run({ from: '2026-11-01', to: '2026-11-30', walletName: 'Fun' });
    expect(ids(result)).toEqual(['line']);
  });

  it('reads the wallets of the 60 newest periods only', async () => {
    seed();
    for (let i = 0; i < 61; i++) {
      const start = new Date(Date.UTC(2020, 0, 1) + i * DAY).toISOString();
      db.table('accounts/u1/periods').set(`old${i}`, {
        name: `Old ${i}`,
        startAt: ts(start),
        endAt: ts(start),
        closedAt: ts(start),
      });
      wallet(`old${i}`, `ow${i}`, `Wallet ${i}`);
    }
    const oldest = await run({ from: '2026-12-01', walletName: 'Wallet 0' });
    expect(oldest.isError).toBe(true);
    const sixtieth = await run({ from: '2026-12-01', walletName: 'Wallet 2' });
    expect(sixtieth.isError).toBeUndefined();
  });

  it('lists the distinct wallet names found when none matches', async () => {
    seedPeriods();
    const result = await run({ from: '2026-11-01', walletName: 'Holiday' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe('No wallet named "Holiday". Wallets: Default Wallet, Fun');
  });

  it('refuses more than 90 matching wallets', async () => {
    seed();
    for (let i = 0; i < 91; i++) wallet('p1', `x${i}`, 'Same');
    const result = await run({ from: '2026-12-01', walletName: 'same' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(
      'Too many wallets match. Leave out walletName and filter the result yourself.',
    );
  });

  it('says that only 60 periods were searched when none matches', async () => {
    seed();
    for (let i = 0; i < 61; i++) {
      const start = ts(new Date(Date.UTC(2020, 0, 1) + i * DAY).toISOString());
      db.table('accounts/u1/periods').set(`old${i}`, {
        name: `Old ${i}`,
        startAt: start,
        endAt: start,
        closedAt: start,
      });
    }
    const result = await run({ from: '2026-12-01', walletName: 'Nope' });
    expect(result.content[0].text).toBe(
      'No wallet named "Nope". Wallets: Default Wallet, Fun Only the 60 newest periods were searched.',
    );
    const few = await run({ walletName: 'Nope' });
    expect(few.content[0].text).not.toContain('searched');
  });

  it('takes the wallet name from the expense period when the wallet is not loaded', async () => {
    seedPeriods();
    add('nov', { date: ts('2026-11-20T12:00:00Z'), periodId: 'p0', walletId: 'v2' });
    add('gone', { date: ts('2026-11-21T12:00:00Z'), periodId: 'missing', walletId: 'zz' });
    const result = await run({ from: '2026-11-01', to: '2026-11-30' });
    expect(result.structuredContent?.expenses.map((e) => e.wallet)).toEqual(['', 'Fun']);
  });
});

describe('list_expenses free plan', () => {
  it('starts the query at historyStart and adds the note when from is earlier', async () => {
    seed(false);
    add('recent', { date: ts(daysAgo(5)) });
    add('old', { date: ts(daysAgo(40)) });
    spyOnSpending();
    const result = await run({ from: daysAgo(60) });
    expect(ids(result)).toEqual(['recent']);
    expect(result.structuredContent?.note).toBe(HISTORY_NOTE);
    expect(queries[0].filters[0]).toEqual(['date', '>=', new Date(NOW.getTime() - 30 * DAY)]);
  });

  it('adds the note when only to is given, since the floor applies', async () => {
    seed(false);
    add('recent', { date: ts(daysAgo(5)) });
    add('old', { date: ts(daysAgo(40)) });
    const result = await run({ to: '2026-12-31' });
    expect(ids(result)).toEqual(['recent']);
    expect(result.structuredContent?.note).toBe(HISTORY_NOTE);
  });

  it('adds no note when from is inside the window', async () => {
    seed(false);
    add('recent', { date: ts(daysAgo(5)) });
    const result = await run({ from: '2026-12-01' });
    expect(ids(result)).toEqual(['recent']);
    expect(result.structuredContent?.note).toBeUndefined();
  });

  it('hides expenses older than 30 days in a long current period and adds the note', async () => {
    seed(false);
    db.table('accounts/u1/periods').set('p1', {
      name: 'Long',
      startAt: ts(daysAgo(45)),
      endAt: ts('2026-12-31T00:00:00Z'),
      closedAt: null,
    });
    add('recent', { date: ts(daysAgo(5)) });
    add('old', { date: ts(daysAgo(40)) });
    spyOnSpending();
    const result = await run();
    expect(ids(result)).toEqual(['recent']);
    expect(result.structuredContent?.note).toBe(HISTORY_NOTE);
    expect(queries[0].filters).toEqual([
      ['periodId', '==', 'p1'],
      ['date', '>=', new Date(NOW.getTime() - 30 * DAY)],
    ]);
  });

  it('adds no note in current-period mode when the period started inside the window', async () => {
    seed(false);
    add('a');
    const result = await run();
    expect(ids(result)).toEqual(['a']);
    expect(result.structuredContent?.note).toBeUndefined();
  });

  it('returns an empty list with the note and runs no query when to is before historyStart', async () => {
    seed(false);
    add('old', { date: ts(daysAgo(40)) });
    spyOnSpending();
    const result = await run({ to: daysAgo(35) });
    expect(result.structuredContent).toEqual({
      expenses: [],
      nextCursor: null,
      note: HISTORY_NOTE,
    });
    expect(queries).toEqual([]);
  });

  it('gives a premium user the full history with no note', async () => {
    seed(true);
    add('old', { date: ts(daysAgo(400)) });
    const result = await run({ from: daysAgo(500) });
    expect(ids(result)).toEqual(['old']);
    expect(result.structuredContent?.note).toBeUndefined();
  });
});

describe('list_expenses paging', () => {
  const seedFive = () => {
    seed();
    add('e1', { date: ts('2026-12-01T12:00:00Z') });
    add('e2', { date: ts('2026-12-02T12:00:00Z') });
    add('e3', { date: ts('2026-12-03T12:00:00Z') });
    add('e4', { date: ts('2026-12-03T12:00:00Z') });
    add('e5', { date: ts('2026-12-04T12:00:00Z') });
  };

  it('walks 5 expenses with limit 2 and returns each exactly once', async () => {
    seedFive();
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const result = await run({ limit: 2, ...(cursor ? { cursor } : {}) });
      seen.push(...(ids(result) ?? []));
      cursor = result.structuredContent?.nextCursor ?? undefined;
      pages++;
    } while (cursor && pages < 10);
    expect(seen).toEqual(['e5', 'e4', 'e3', 'e2', 'e1']);
    expect(pages).toBe(3);
  });

  it('gives a base64url cursor of the last id, and null on the last page', async () => {
    seedFive();
    spyOnSpending();
    const first = await run({ limit: 2 });
    expect(first.structuredContent?.nextCursor).toBe(Buffer.from('e4').toString('base64url'));
    const exact = await run({ limit: 5 });
    expect(exact.structuredContent?.nextCursor).toBeNull();
    expect(queries[0].max).toBe(3);
    const second = await run({ limit: 2, cursor: first.structuredContent?.nextCursor });
    expect(queries.at(-1)?.after).toBe('e4');
    expect(ids(second)).toEqual(['e3', 'e2']);
    const last = await run({ limit: 2, cursor: second.structuredContent?.nextCursor });
    expect(ids(last)).toEqual(['e1']);
    expect(last.structuredContent?.nextCursor).toBeNull();
  });

  it('refuses a cursor that does not decode or whose document does not exist', async () => {
    seedFive();
    for (const cursor of [
      '!!!',
      'not base64 at all',
      Buffer.from('a/b').toString('base64url'),
      Buffer.from('x'.repeat(129)).toString('base64url'),
      Buffer.from('missing').toString('base64url'),
      Buffer.from('.').toString('base64url'),
      Buffer.from('..').toString('base64url'),
      Buffer.from('__x__').toString('base64url'),
      Buffer.from('__name__').toString('base64url'),
    ]) {
      const result = await run({ cursor });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe(BAD_CURSOR);
    }
  });

  it('does not read a cursor document of another user', async () => {
    seedFive();
    add('theirs', {}, 'u2');
    const result = await run({ cursor: Buffer.from('theirs').toString('base64url') });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(BAD_CURSOR);
  });
});

describe('list_expenses stored data', () => {
  it('fills defaults for fields an older expense lacks', async () => {
    seed();
    db.table('accounts/u1/spending').set('legacy', {
      periodId: 'p1',
      walletId: 'w1',
      date: ts('2026-12-02T12:00:00Z'),
      category: 'need',
      amount: 5,
      description: 'Old one',
      emotionalState: 'calm',
    });
    const result = await run();
    expect(result.structuredContent?.expenses[0]).toMatchObject({
      notes: '',
      tags: [],
      mood: 'calm',
      moodContexts: [],
      satisfactionRating: 0,
      necessityRating: 0,
    });
    expect(() => config.outputSchema.parse(result.structuredContent)).not.toThrow();
  });

  it('returns neutral when the mood is missing', async () => {
    seed();
    add('nomood', { emotionalState: undefined });
    const result = await run();
    expect(result.structuredContent?.expenses[0].mood).toBe('neutral');
  });
});

describe('list_expenses tolerance of old data', () => {
  it('returns every expense of a page that holds a legacy document', async () => {
    seed();
    add('new', { date: ts('2026-12-03T12:00:00Z') });
    db.table('accounts/u1/spending').set('legacy', {
      accountId: 'u1',
      periodId: 'p1',
      walletId: 'w1',
      date: ts('2026-12-02T12:00:00Z'),
      category: 'misc',
      amount: 5,
      description: 'Old one',
    });
    const result = await run();
    expect(ids(result)).toEqual(['new', 'legacy']);
    expect(result.structuredContent?.expenses[1]).toMatchObject({
      category: 'misc',
      categoryLabel: 'misc',
      notes: '',
      tags: [],
      mood: 'neutral',
      moodContexts: [],
      satisfactionRating: 0,
      necessityRating: 0,
    });
    expect(() => config.outputSchema.parse(result.structuredContent)).not.toThrow();
  });

  it('keeps the label of a known category', async () => {
    seed();
    add('known', { category: 'culture' });
    const result = await run();
    expect(result.structuredContent?.expenses[0]).toMatchObject({
      category: 'culture',
      categoryLabel: 'Growth',
    });
  });
});

describe('list_expenses wallet filter over many periods', () => {
  const seedMany = () => {
    seed();
    for (let i = 0; i < 35; i++) {
      const start = ts(new Date(Date.UTC(2026, 0, 1) + i * DAY).toISOString());
      db.table('accounts/u1/periods').set(`m${i}`, {
        name: `M ${i}`,
        startAt: start,
        endAt: start,
        closedAt: start,
      });
      wallet(`m${i}`, `mw${i}`, 'Fun');
    }
  };
  const walk = async (limit: number) => {
    const pages: string[][] = [];
    let cursor: string | undefined;
    do {
      const result = await run({ from: '2026-01-01', walletName: 'fun', limit, cursor });
      pages.push(ids(result) as string[]);
      cursor = result.structuredContent?.nextCursor ?? undefined;
    } while (cursor);
    return pages;
  };

  it('walks 35 expenses over 4 pages across the chunk boundary, newest first', async () => {
    seedMany();
    for (let i = 0; i < 35; i++) {
      add(`e${String(i).padStart(2, '0')}`, {
        date: ts(new Date(Date.UTC(2026, 5, 1) + i * DAY).toISOString()),
        periodId: `m${i}`,
        walletId: `mw${i}`,
      });
    }
    const pages = await walk(10);
    expect(pages.map((page) => page.length)).toEqual([10, 10, 10, 5]);
    const expected = Array.from({ length: 35 }, (_, i) => `e${String(34 - i).padStart(2, '0')}`);
    expect(pages.flat()).toEqual(expected);
  });

  it('keeps a stable order for equal dates held by different chunks', async () => {
    seedMany();
    const date = ts('2026-06-01T12:00:00Z');
    add('a-new', { date, periodId: 'm34', walletId: 'mw34' });
    add('z-old', { date, periodId: 'm0', walletId: 'mw0' });
    add('m-mid', { date, periodId: 'm10', walletId: 'mw10' });
    const pages = await walk(1);
    expect(pages.flat()).toEqual(['z-old', 'm-mid', 'a-new']);
  });

  it('orders dates that differ only in nanoseconds like Firestore and loses none', async () => {
    seedMany();
    add('a-hi', { date: new Timestamp(1780315200, 500), periodId: 'm34', walletId: 'mw34' });
    add('z-lo', { date: new Timestamp(1780315200, 100), periodId: 'm0', walletId: 'mw0' });
    const pages = await walk(1);
    expect(pages.flat()).toEqual(['a-hi', 'z-lo']);
  });

  it('orders document ids by UTF-8 bytes across chunks', async () => {
    seedMany();
    const date = ts('2026-06-01T12:00:00Z');
    add('\uE000', { date, periodId: 'm34', walletId: 'mw34' });
    add('\u{10000}', { date, periodId: 'm0', walletId: 'mw0' });
    const pages = await walk(1);
    expect(pages.flat()).toEqual(['\u{10000}', '\uE000']);
  });

  it('runs 2 spending queries per page for 36 wallets', async () => {
    seedMany();
    add('e1', { periodId: 'm1', walletId: 'mw1' });
    spyOnSpending();
    await run({ from: '2026-01-01', walletName: 'fun' });
    expect(queries).toHaveLength(2);
    expect(
      queries.map((q) => (q.filters.find(([f]) => f === 'walletId')?.[2] as []).length),
    ).toEqual([30, 6]);
  });
});

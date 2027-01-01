import * as Sentry from '@sentry/node';
import { Timestamp } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import type { Expense } from '../data/spending.js';
import { FakeFirestore } from '../testing/fakeFirestore.js';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));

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

import { registerAddExpense } from './addExpense.js';

const NOW = new Date('2026-12-10T09:30:00Z');
const DAY = 24 * 60 * 60 * 1000;
const ts = (iso: string) => Timestamp.fromDate(new Date(iso));
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();

type Handler = (input: unknown) => Promise<{
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
  structuredContent?: { expense: Expense; wallet: Record<string, unknown>; moodMissing: boolean };
}>;

type Config = {
  title: string;
  description: string;
  annotations: unknown;
  inputSchema: z.ZodType;
  outputSchema: z.ZodType;
};

let db: FakeFirestore;
let config: Config;
let run: Handler;

const register = (uid = 'u1') => {
  let handler!: (input: unknown, ctx: unknown) => ReturnType<Handler>;
  registerAddExpense(
    {
      registerTool: (name: string, cfg: Config, cb: typeof handler) => {
        expect(name).toBe('add_expense');
        config = cfg;
        handler = cb;
      },
    } as never,
    uid,
  );
  run = (raw) => handler(config.inputSchema.parse(raw), {});
};

const seed = (wallet: Record<string, unknown> = {}, closed = false) => {
  db.table('accounts').set('u1', { onboardingCompleted: true, currency: 'EUR' });
  db.table('accounts/u1/periods').set('p1', {
    name: 'P',
    startAt: ts('2026-12-01T00:00:00Z'),
    endAt: ts('2026-12-31T00:00:00Z'),
    closedAt: closed ? ts('2026-12-05T00:00:00Z') : null,
    targetSpend: 1000,
  });
  db.table('accounts/u1/periods/p1/wallets').set('w1', {
    name: 'Default Wallet',
    isDefault: true,
    spendingLimit: 100,
    currentBalance: 0,
    ...wallet,
  });
};

const failWalletUpdate = (walletId: string) => {
  const original = db.collection.bind(db);
  db.collection = (name: string) => {
    const collection = original(name);
    if (!name.endsWith('/wallets')) return collection;
    const doc = collection.doc.bind(collection);
    collection.doc = (id?: string) => {
      const ref = doc(id);
      if (id === walletId) ref.update = async () => Promise.reject(new Error('update failed'));
      return ref;
    };
    return collection;
  };
};

const spending = () => [...db.table('accounts/u1/spending')];
const valid = { amount: 12.345, description: 'Lunch', category: 'want' };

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

describe('add_expense registration', () => {
  it('declares annotations, description and a convertible input schema', () => {
    expect(config.title).toBe('Add expense');
    expect(config.annotations).toEqual({
      title: 'Add expense',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    });
    expect(config.description).toMatch(/confirm/i);
    expect(config.description).toMatch(/moodMissing/);
    expect(config.description).toMatch(/update_expense/);
    expect(config.description).toMatch(/split/i);
    expect(() =>
      config.inputSchema['~standard'].jsonSchema.input({ target: 'draft-2020-12' }),
    ).not.toThrow();
    expect(() =>
      config.outputSchema['~standard'].jsonSchema.output({ target: 'draft-2020-12' }),
    ).not.toThrow();
  });
});

describe('add_expense', () => {
  it('saves the expense and returns it with the wallet figures', async () => {
    seed();
    const result = await run({ ...valid, mood: 'stressed' });
    expect(result.isError).toBeUndefined();
    const [[id, doc]] = spending();
    expect(doc).toMatchObject({
      accountId: 'u1',
      periodId: 'p1',
      walletId: 'w1',
      amount: 12.35,
      emotionalState: 'stressed',
      recurring: false,
      personalReflections: [],
    });
    expect(result.structuredContent).toEqual({
      expense: {
        id,
        date: NOW.toISOString(),
        amount: 12.35,
        description: 'Lunch',
        category: 'want',
        categoryLabel: 'Rewards',
        wallet: 'Default Wallet',
        notes: '',
        tags: [],
        mood: 'stressed',
        moodContexts: [],
        satisfactionRating: 0,
        necessityRating: 0,
      },
      wallet: { name: 'Default Wallet', limit: 100, spent: 12.35, available: 87.65 },
      moodMissing: false,
      balancePending: false,
    });
    expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
  });

  it('reports a saved expense with balancePending when the balance update fails', async () => {
    seed();
    failWalletUpdate('w1');
    const result = await run(valid);
    expect(result.isError).toBeUndefined();
    expect(spending()).toHaveLength(1);
    expect(result.structuredContent).toMatchObject({
      expense: { id: spending()[0][0], amount: 12.35 },
      wallet: { name: 'Default Wallet', limit: 100, spent: null, available: null },
      balancePending: true,
    });
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    expect(config.description).toMatch(/balancePending/);
    expect(config.description).toMatch(/must not be saved again/);
  });

  it('includes earlier expenses in the wallet balance', async () => {
    seed();
    db.table('accounts/u1/spending').set('old', { periodId: 'p1', walletId: 'w1', amount: 20 });
    const result = await run({ ...valid, amount: 5 });
    expect(result.structuredContent?.wallet).toMatchObject({ spent: 25, available: 75 });
    expect(db.table('accounts/u1/periods/p1/wallets').get('w1')?.currentBalance).toBe(25);
  });

  it('stores neutral and flags moodMissing when no mood is given', async () => {
    seed();
    const result = await run(valid);
    expect(spending()[0][1].emotionalState).toBe('neutral');
    expect(result.structuredContent?.moodMissing).toBe(true);
    expect(result.structuredContent?.expense.mood).toBe('neutral');
  });

  it('saves a date-only value at 12:00 UTC and a date-time as given', async () => {
    seed();
    await run({ ...valid, date: '2026-12-03' });
    await run({ ...valid, date: '2026-12-03T23:30:00+02:00' });
    const dates = spending().map(([, doc]) => (doc.date as Timestamp).toDate().toISOString());
    expect(dates).toEqual(['2026-12-03T12:00:00.000Z', '2026-12-03T21:30:00.000Z']);
  });

  it('saves now when there is no date', async () => {
    seed();
    await run(valid);
    expect((spending()[0][1].date as Timestamp).toDate()).toEqual(NOW);
  });

  it('cleans the tags', async () => {
    seed();
    await run({ ...valid, tags: [' Food ', 'food', ''] });
    expect(spending()[0][1].tags).toEqual(['Food']);
  });

  it('uses a named wallet', async () => {
    seed();
    db.table('accounts/u1/periods/p1/wallets').set('w2', {
      name: 'Fun',
      isDefault: false,
      spendingLimit: 50,
      currentBalance: 0,
    });
    const result = await run({ ...valid, wallet: ' fun ' });
    expect(spending()[0][1].walletId).toBe('w2');
    expect(result.structuredContent?.wallet).toMatchObject({ name: 'Fun', limit: 50 });
  });

  it('gives null limit and available for a wallet with no limit', async () => {
    seed({ spendingLimit: undefined });
    const result = await run({ ...valid, amount: 5 });
    expect(result.structuredContent?.wallet).toEqual({
      name: 'Default Wallet',
      limit: null,
      spent: 5,
      available: null,
    });
  });

  it('saves nothing and returns an error for an unknown wallet', async () => {
    seed();
    const result = await run({ ...valid, wallet: 'Savings' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe('No wallet named "Savings". Wallets: Default Wallet');
    expect(spending()).toEqual([]);
  });

  it('saves nothing and returns the period message when no period is open', async () => {
    seed({}, true);
    const result = await run(valid);
    expect(result).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'Start a period in the Spendless app first.' }],
    });
    expect(spending()).toEqual([]);
  });

  it('refuses invalid input before writing anything', () => {
    seed();
    expect(() => run({ ...valid, description: 'ab' })).toThrow();
    expect(() => run({ ...valid, tags: ['a', 'b', 'c', 'd'] })).toThrow();
    expect(() => run({ ...valid, amount: 0.004 })).toThrow();
    expect(() => run({ ...valid, date: '2026-02-30' })).toThrow();
    expect(() => run({ ...valid, date: 'yesterday' })).toThrow();
    expect(spending()).toEqual([]);
  });

  it('refuses account, user, period and wallet IDs in the input and writes nothing', () => {
    seed();
    expect(() =>
      run({ ...valid, accountId: 'u2', uid: 'u2', periodId: 'other', walletId: 'other' }),
    ).toThrow('Unknown fields: accountId, uid, periodId, walletId.');
    expect(() => run({ ...valid, walletName: 'Fun' })).toThrow('Unknown field: walletName.');
    expect(db.table('accounts/u2/spending').size).toBe(0);
    expect(spending()).toEqual([]);
  });

  it('refuses a free user expense dated 45 days ago and writes nothing', async () => {
    seed();
    const result = await run({ ...valid, date: daysAgo(45) });
    expect(result).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'Older than 30 days. Older history needs premium.' }],
    });
    expect(spending()).toEqual([]);
  });

  it('saves a premium user expense dated 45 days ago', async () => {
    seed();
    db.table('accounts').set('u1', {
      onboardingCompleted: true,
      currency: 'EUR',
      subscriptionTier: 'premium',
    });
    const result = await run({ ...valid, date: daysAgo(45) });
    expect(result.isError).toBeUndefined();
    expect((spending()[0][1].date as Timestamp).toDate().toISOString()).toBe(daysAgo(45));
  });

  it('saves a free user expense dated exactly at historyStart', async () => {
    seed();
    const result = await run({ ...valid, date: daysAgo(30) });
    expect(result.isError).toBeUndefined();
    expect(spending()).toHaveLength(1);
  });

  it('saves a date-only today as now while 12:00 UTC is still ahead', async () => {
    seed();
    await run({ ...valid, date: '2026-12-10' });
    expect((spending()[0][1].date as Timestamp).toDate()).toEqual(NOW);
  });

  it('saves the local today of the offset as now', async () => {
    seed();
    vi.setSystemTime(new Date('2026-12-10T21:00:00Z'));
    await run({ ...valid, date: '2026-12-11', utcOffsetMinutes: 600 });
    expect((spending()[0][1].date as Timestamp).toDate()).toEqual(new Date('2026-12-10T21:00:00Z'));
  });

  it('publishes utcOffsetMinutes and keeps the date description', () => {
    const published = config.inputSchema['~standard'].jsonSchema.input({
      target: 'draft-2020-12',
    }) as { properties: Record<string, { description?: string }> };
    expect(published.properties.utcOffsetMinutes.description).toMatch(/UTC offset in minutes/);
    expect(published.properties.date.description).toMatch(/Omit for now\.$/);
  });

  it('saves the accountId of the token uid', async () => {
    db.table('accounts').set('u9', { onboardingCompleted: true });
    db.table('accounts/u9/periods').set('p9', {
      name: 'P',
      startAt: ts('2026-12-01T00:00:00Z'),
      endAt: ts('2026-12-31T00:00:00Z'),
      closedAt: null,
    });
    db.table('accounts/u9/periods/p9/wallets').set('w9', { name: 'W', isDefault: true });
    register('u9');
    await run(valid);
    expect([...db.table('accounts/u9/spending').values()][0].accountId).toBe('u9');
  });
});

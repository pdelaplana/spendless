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

import { registerUpdateExpense } from './updateExpense.js';

const NOW = new Date('2026-12-10T09:30:00Z');
const ts = (iso: string) => Timestamp.fromDate(new Date(iso));

type Handler = (input: unknown) => Promise<{
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
  structuredContent?: {
    expense: Expense;
    wallet: Record<string, unknown>;
    balancePending: boolean;
  };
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
  registerUpdateExpense(
    {
      registerTool: (name: string, cfg: Config, cb: typeof handler) => {
        expect(name).toBe('update_expense');
        config = cfg;
        handler = cb;
      },
    } as never,
    uid,
  );
  run = (raw) => handler(config.inputSchema.parse(raw), {});
};

const storedExpense = (overrides: Record<string, unknown> = {}) => ({
  accountId: 'u1',
  periodId: 'p1',
  walletId: 'w1',
  date: ts('2026-12-05T12:00:00Z'),
  category: 'want',
  amount: 20,
  description: 'Lunch',
  notes: 'n',
  tags: ['Food'],
  recurring: false,
  personalReflections: [],
  emotionalState: 'neutral',
  emotionalContext: ['Just because'],
  satisfactionRating: 3,
  necessityRating: 2,
  createdAt: ts('2026-12-05T12:00:00Z'),
  updatedAt: ts('2026-12-05T12:00:00Z'),
  ...overrides,
});

const seed = (premium = false) => {
  db.table('accounts').set('u1', {
    onboardingCompleted: true,
    currency: 'EUR',
    subscriptionTier: premium ? 'premium' : 'essentials',
  });
  db.table('accounts/u1/periods').set('p1', {
    name: 'P',
    startAt: ts('2026-12-01T00:00:00Z'),
    endAt: ts('2026-12-31T00:00:00Z'),
    closedAt: null,
  });
  db.table('accounts/u1/periods/p1/wallets').set('w1', {
    name: 'Default Wallet',
    isDefault: true,
    spendingLimit: 100,
    currentBalance: 20,
  });
  db.table('accounts/u1/periods/p1/wallets').set('w2', {
    name: 'Fun',
    isDefault: false,
    spendingLimit: 50,
    currentBalance: 0,
  });
  db.table('accounts/u1/spending').set('e1', storedExpense());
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

const countWalletUpdates = () => {
  const calls: string[] = [];
  const original = db.collection.bind(db);
  db.collection = (name: string) => {
    const collection = original(name);
    if (!name.endsWith('/wallets')) return collection;
    const doc = collection.doc.bind(collection);
    collection.doc = (id?: string) => {
      const ref = doc(id);
      const update = ref.update.bind(ref);
      ref.update = async (data) => {
        calls.push(id ?? '');
        return update(data);
      };
      return ref;
    };
    return collection;
  };
  return calls;
};

const stored = () => db.table('accounts/u1/spending').get('e1') as Record<string, unknown>;
const wallet = (id: string) => db.table('accounts/u1/periods/p1/wallets').get(id);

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

describe('update_expense registration', () => {
  it('declares annotations, description and convertible schemas', () => {
    expect(config.title).toBe('Update expense');
    expect(config.annotations).toEqual({
      title: 'Update expense',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(config.description).toMatch(/add_expense/);
    expect(config.description).toMatch(/list_expenses/);
    expect(config.description).toMatch(/cannot delete/);
    expect(() =>
      config.inputSchema['~standard'].jsonSchema.input({ target: 'draft-2020-12' }),
    ).not.toThrow();
    expect(() =>
      config.outputSchema['~standard'].jsonSchema.output({ target: 'draft-2020-12' }),
    ).not.toThrow();
  });
});

describe('update_expense input', () => {
  it('refuses an input with only expenseId', () => {
    expect(() => config.inputSchema.parse({ expenseId: 'e1' })).toThrow('Nothing to update.');
  });

  it('refuses an expenseId with a slash, an empty one and a long one', () => {
    expect(() => config.inputSchema.parse({ expenseId: 'a/b', mood: 'happy' })).toThrow();
    expect(() => config.inputSchema.parse({ expenseId: '', mood: 'happy' })).toThrow();
    expect(() => config.inputSchema.parse({ expenseId: 'x'.repeat(129), mood: 'happy' })).toThrow();
  });

  it('refuses the expenseId values . and ..', () => {
    expect(() => config.inputSchema.parse({ expenseId: '.', mood: 'happy' })).toThrow();
    expect(() => config.inputSchema.parse({ expenseId: '..', mood: 'happy' })).toThrow();
    expect(config.inputSchema.parse({ expenseId: '.a', mood: 'happy' })).toMatchObject({
      expenseId: '.a',
    });
  });

  it('allows moodContexts without mood', () => {
    expect(
      config.inputSchema.parse({ expenseId: 'e1', moodContexts: ['Just because'] }),
    ).toMatchObject({ moodContexts: ['Just because'] });
  });

  it('refuses unknown keys, naming them, and applies the field rules', () => {
    expect(() =>
      config.inputSchema.parse({ expenseId: 'e1', mood: 'happy', periodId: 'x', accountId: 'u2' }),
    ).toThrow('Unknown fields: periodId, accountId.');
    expect(() => config.inputSchema.parse({ expenseId: 'e1', walletName: 'Fun' })).toThrow(
      'Unknown field: walletName.',
    );
    expect(config.inputSchema.parse({ expenseId: 'e1', mood: 'happy', amount: 1.005 })).toEqual({
      expenseId: 'e1',
      mood: 'happy',
      amount: 1.01,
    });
  });
});

describe('update_expense', () => {
  it('a mood update writes only emotionalState and updatedAt, with no balance update', async () => {
    seed();
    const before = stored();
    const updates = countWalletUpdates();
    const result = await run({ expenseId: 'e1', mood: 'happy' });
    expect(result.isError).toBeUndefined();
    const after = stored();
    const { emotionalState, updatedAt, ...rest } = after;
    const { emotionalState: _e, updatedAt: _u, ...restBefore } = before;
    expect(emotionalState).toBe('happy');
    expect((updatedAt as Timestamp).toDate()).toEqual(NOW);
    expect(rest).toEqual(restBefore);
    expect(updates).toEqual([]);
    expect(result.structuredContent).toMatchObject({
      expense: { id: 'e1', mood: 'happy', wallet: 'Default Wallet', amount: 20 },
      wallet: { name: 'Default Wallet', limit: 100, spent: 20, available: 80 },
      balancePending: false,
    });
    expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
  });

  it('a mood update leaves a non-empty emotionalContext unchanged', async () => {
    seed();
    await run({ expenseId: 'e1', mood: 'sad' });
    expect(stored().emotionalContext).toEqual(['Just because']);
  });

  it('writes moodContexts to emotionalContext', async () => {
    seed();
    await run({ expenseId: 'e1', moodContexts: ['Great news'] });
    expect(stored().emotionalContext).toEqual(['Great news']);
  });

  it('an amount change recomputes the wallet once', async () => {
    seed();
    const updates = countWalletUpdates();
    const result = await run({ expenseId: 'e1', amount: 35.5 });
    expect(stored().amount).toBe(35.5);
    expect(updates).toEqual(['w1']);
    expect(wallet('w1')?.currentBalance).toBe(35.5);
    expect(result.structuredContent?.wallet).toMatchObject({ spent: 35.5, available: 64.5 });
  });

  it('a wallet change recomputes the old and the new wallet', async () => {
    seed();
    const updates = countWalletUpdates();
    const result = await run({ expenseId: 'e1', wallet: ' fun ' });
    expect(stored().walletId).toBe('w2');
    expect([...updates].sort()).toEqual(['w1', 'w2']);
    expect(wallet('w1')?.currentBalance).toBe(0);
    expect(wallet('w2')?.currentBalance).toBe(20);
    expect(result.structuredContent?.expense.wallet).toBe('Fun');
    expect(result.structuredContent?.wallet).toMatchObject({ name: 'Fun', spent: 20 });
  });

  it('an amount and a wallet change recompute each of the two wallets exactly once', async () => {
    seed();
    const updates = countWalletUpdates();
    const result = await run({ expenseId: 'e1', amount: 35, wallet: 'Fun' });
    expect([...updates].sort()).toEqual(['w1', 'w2']);
    expect(wallet('w1')?.currentBalance).toBe(0);
    expect(wallet('w2')?.currentBalance).toBe(35);
    expect(result.structuredContent?.balancePending).toBe(false);
  });

  it('naming the current wallet changes no balance', async () => {
    seed();
    const updates = countWalletUpdates();
    await run({ expenseId: 'e1', wallet: 'Default Wallet' });
    expect(updates).toEqual([]);
  });

  it('writes the other fields under their stored names', async () => {
    seed();
    await run({
      expenseId: 'e1',
      description: ' Dinner ',
      category: 'rituals',
      date: '2026-12-03',
      notes: 'x',
      tags: [' a ', 'A', 'b'],
      satisfactionRating: 5,
      necessityRating: 1,
    });
    expect(stored()).toMatchObject({
      description: 'Dinner',
      category: 'rituals',
      notes: 'x',
      tags: ['a', 'b'],
      satisfactionRating: 5,
      necessityRating: 1,
    });
    expect((stored().date as Timestamp).toDate().toISOString()).toBe('2026-12-03T12:00:00.000Z');
  });

  it('rewrites a sent date-only value on the local day of the offset', async () => {
    seed();
    vi.setSystemTime(new Date('2026-12-10T21:00:00Z'));
    await run({ expenseId: 'e1', date: '2026-12-11', utcOffsetMinutes: 600 });
    expect((stored().date as Timestamp).toDate()).toEqual(new Date('2026-12-10T21:00:00Z'));
  });

  it('keeps the stored date when only an offset comes with another field', async () => {
    seed();
    const before = (stored().date as Timestamp).toDate();
    await run({ expenseId: 'e1', mood: 'sad', utcOffsetMinutes: 600 });
    expect((stored().date as Timestamp).toDate()).toEqual(before);
  });

  it('refuses periodId, createdAt, accountId and recurring and writes nothing', () => {
    seed();
    const before = structuredClone(stored());
    expect(() =>
      run({
        expenseId: 'e1',
        mood: 'sad',
        periodId: 'p2',
        accountId: 'u2',
        createdAt: '2020-01-01',
        recurring: true,
      }),
    ).toThrow('Unknown fields: periodId, accountId, createdAt, recurring.');
    expect(stored()).toEqual(before);
  });

  it('refuses a description of 2 characters and writes nothing', () => {
    seed();
    const before = stored();
    expect(() => run({ expenseId: 'e1', description: 'ab' })).toThrow();
    expect(stored()).toEqual(before);
  });

  it('is not found for an unknown id', async () => {
    seed();
    const result = await run({ expenseId: 'nope', mood: 'happy' });
    expect(result).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'Expense not found.' }],
    });
  });

  it('updates a legacy expense without accountId under the user path', async () => {
    seed();
    const { accountId: _accountId, ...legacy } = storedExpense();
    db.table('accounts/u1/spending').set('e2', legacy);
    const result = await run({ expenseId: 'e2', mood: 'happy' });
    expect(result.isError).toBeUndefined();
    expect(db.table('accounts/u1/spending').get('e2')?.emotionalState).toBe('happy');
  });

  it('is not found when the expense exists only under another user path', async () => {
    seed();
    db.table('accounts/u2/spending').set('e2', storedExpense({ accountId: 'u2' }));
    const result = await run({ expenseId: 'e2', mood: 'happy' });
    expect(result.content[0].text).toBe('Expense not found.');
    expect(db.table('accounts/u2/spending').get('e2')?.emotionalState).toBe('neutral');
  });

  it('is not found for a free user when the expense is 45 days old, found for premium', async () => {
    seed();
    const old = storedExpense({ date: ts('2026-10-26T12:00:00Z') });
    db.table('accounts/u1/spending').set('old', old);
    const free = await run({ expenseId: 'old', mood: 'happy' });
    expect(free.content[0].text).toBe('Expense not found.');
    expect(db.table('accounts/u1/spending').get('old')).toEqual(old);

    seed(true);
    db.table('accounts/u1/spending').set('old', old);
    const premium = await run({ expenseId: 'old', mood: 'happy' });
    expect(premium.isError).toBeUndefined();
    expect(db.table('accounts/u1/spending').get('old')?.emotionalState).toBe('happy');
  });

  it('refuses a free user moving the date before the history window', async () => {
    seed();
    const before = stored();
    const result = await run({ expenseId: 'e1', date: '2026-10-26' });
    expect(result).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'Older than 30 days. Older history needs premium.' }],
    });
    expect(stored()).toEqual(before);
  });

  it('lets a premium user move the date back', async () => {
    seed(true);
    const result = await run({ expenseId: 'e1', date: '2026-10-26' });
    expect(result.isError).toBeUndefined();
  });

  it('resolves a wallet of the period of the expense when it is not the current one', async () => {
    seed();
    db.table('accounts/u1/periods').set('p0', {
      name: 'Old',
      startAt: ts('2026-11-01T00:00:00Z'),
      endAt: ts('2026-11-30T00:00:00Z'),
      closedAt: ts('2026-11-30T00:00:00Z'),
    });
    db.table('accounts/u1/periods/p0/wallets').set('o1', {
      name: 'Default Wallet',
      isDefault: true,
      currentBalance: 20,
    });
    db.table('accounts/u1/periods/p0/wallets').set('o2', {
      name: 'Past only',
      isDefault: false,
      currentBalance: 0,
    });
    db.table('accounts/u1/spending').set(
      'e0',
      storedExpense({ periodId: 'p0', walletId: 'o1', date: ts('2026-12-02T12:00:00Z') }),
    );
    const result = await run({ expenseId: 'e0', wallet: 'Past only' });
    expect(result.isError).toBeUndefined();
    expect(db.table('accounts/u1/spending').get('e0')?.walletId).toBe('o2');
    expect(db.table('accounts/u1/periods/p0/wallets').get('o2')?.currentBalance).toBe(20);
    expect(db.table('accounts/u1/periods/p0/wallets').get('o1')?.currentBalance).toBe(0);
    expect(wallet('w1')?.currentBalance).toBe(20);
  });

  it('writes nothing for an unknown wallet', async () => {
    seed();
    const before = stored();
    const result = await run({ expenseId: 'e1', wallet: 'Savings', mood: 'happy' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe('No wallet named "Savings". Wallets: Default Wallet, Fun');
    expect(stored()).toEqual(before);
  });

  it('stores the new amount once and reports balancePending when the recompute fails', async () => {
    seed();
    failWalletUpdate('w1');
    const result = await run({ expenseId: 'e1', amount: 35 });
    expect(result.isError).toBeUndefined();
    expect(stored().amount).toBe(35);
    expect(result.structuredContent).toMatchObject({
      expense: { amount: 35 },
      wallet: { name: 'Default Wallet', spent: null, available: null },
      balancePending: true,
    });
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    expect(config.description).toMatch(/balancePending/);
  });

  it('recomputes the other wallet when one of the two recomputes fails', async () => {
    seed();
    failWalletUpdate('w1');
    const updates = countWalletUpdates();
    const result = await run({ expenseId: 'e1', wallet: 'Fun' });
    expect(updates).toEqual(['w2', 'w1']);
    expect(wallet('w2')?.currentBalance).toBe(20);
    expect(result.structuredContent).toMatchObject({
      wallet: { name: 'Fun', spent: 20 },
      balancePending: true,
    });
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
  });

  it('still recomputes the old wallet when the new wallet recompute fails', async () => {
    seed();
    failWalletUpdate('w2');
    const result = await run({ expenseId: 'e1', wallet: 'Fun' });
    expect(wallet('w1')?.currentBalance).toBe(0);
    expect(result.structuredContent).toMatchObject({
      wallet: { name: 'Fun', spent: null, available: null },
      balancePending: true,
    });
  });

  it('skips the balance recompute for an expense with no walletId', async () => {
    seed();
    for (const walletId of ['', undefined]) {
      db.table('accounts/u1/spending').set('e3', storedExpense({ walletId }));
      const updates = countWalletUpdates();
      const result = await run({ expenseId: 'e3', amount: 50 });
      expect(updates).toEqual([]);
      expect(result.isError).toBeUndefined();
      expect(result.structuredContent?.balancePending).toBe(false);
      expect(Sentry.captureException).not.toHaveBeenCalled();
    }
  });

  it('recomputes only the new wallet when the stored walletId is empty', async () => {
    seed();
    db.table('accounts/u1/spending').set('e3', storedExpense({ walletId: '' }));
    const updates = countWalletUpdates();
    const result = await run({ expenseId: 'e3', wallet: 'Fun' });
    expect(updates).toEqual(['w2']);
    expect(result.structuredContent?.balancePending).toBe(false);
  });

  it('treats a blank wallet as absent', async () => {
    seed();
    db.table('accounts/u1/spending').set('e3', storedExpense({ walletId: 'w2' }));
    const updates = countWalletUpdates();
    const result = await run({ expenseId: 'e3', wallet: '   ', mood: 'happy' });
    expect(result.isError).toBeUndefined();
    expect(db.table('accounts/u1/spending').get('e3')?.walletId).toBe('w2');
    expect(updates).toEqual([]);
  });

  it('is not found when the expense is deleted between the read and the write', async () => {
    seed();
    const original = db.collection.bind(db);
    db.collection = (name: string) => {
      const collection = original(name);
      if (name !== 'accounts/u1/spending') return collection;
      const doc = collection.doc.bind(collection);
      collection.doc = (id?: string) => {
        const ref = doc(id);
        const get = ref.get.bind(ref);
        ref.get = async () => {
          const snapshot = await get();
          db.table('accounts/u1/spending').delete('e1');
          return snapshot;
        };
        return ref;
      };
      return collection;
    };
    const result = await run({ expenseId: 'e1', mood: 'happy' });
    expect(result).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'Expense not found.' }],
    });
  });

  it('returns the generic message for other errors of the update call', async () => {
    seed();
    const original = db.collection.bind(db);
    db.collection = (name: string) => {
      const collection = original(name);
      if (name !== 'accounts/u1/spending') return collection;
      const doc = collection.doc.bind(collection);
      collection.doc = (id?: string) => {
        const ref = doc(id);
        ref.update = async () => Promise.reject(new Error('boom'));
        return ref;
      };
      return collection;
    };
    const result = await run({ expenseId: 'e1', mood: 'happy' });
    expect(result).toEqual({
      content: [{ type: 'text', text: 'Something went wrong. Try again later.' }],
      isError: true,
    });
  });

  it('reports the message when no account setup exists', async () => {
    const result = await run({ expenseId: 'e1', mood: 'happy' });
    expect(result.content[0].text).toBe('Finish setup in the Spendless app first.');
  });
});

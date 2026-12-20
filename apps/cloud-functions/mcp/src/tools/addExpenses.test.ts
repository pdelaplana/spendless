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

import { registerAddExpenses } from './addExpenses.js';

const NOW = new Date('2026-12-10T09:30:00Z');
const DAY = 24 * 60 * 60 * 1000;
const ts = (iso: string) => Timestamp.fromDate(new Date(iso));

type Result = {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
  structuredContent?: {
    saved: Expense[];
    skipped: Array<{ index: number; reason: string }>;
    wallets: Array<Record<string, unknown>>;
  };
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
let run: (input: unknown) => Promise<Result>;
let commits: number;
let setCalls: number;
let updateCalls: number;

const register = (uid = 'u1') => {
  let handler!: (input: unknown, ctx: unknown) => Promise<Result>;
  registerAddExpenses(
    {
      registerTool: (name: string, cfg: Config, cb: typeof handler) => {
        expect(name).toBe('add_expenses');
        config = cfg;
        handler = cb;
      },
    } as never,
    uid,
  );
  run = (raw) => handler(config.inputSchema.parse(raw), {});
};

const trackBatches = () => {
  commits = 0;
  setCalls = 0;
  updateCalls = 0;
  const original = db.batch.bind(db);
  db.batch = () => {
    const batch = original();
    const { set, update, commit } = batch;
    let hasSet = false;
    batch.set = (ref, data) => {
      hasSet = true;
      setCalls += 1;
      return set(ref, data);
    };
    batch.update = (ref, data) => {
      updateCalls += 1;
      return update(ref, data);
    };
    batch.commit = async () => {
      if (hasSet) commits += 1;
      return commit();
    };
    return batch;
  };
};

const seed = ({ premium = false, open = true } = {}) => {
  db.table('accounts').set('u1', {
    onboardingCompleted: true,
    currency: 'EUR',
    ...(premium ? { subscriptionTier: 'premium' } : {}),
  });
  if (open) {
    db.table('accounts/u1/periods').set('p1', {
      name: 'P',
      startAt: ts('2026-12-01T00:00:00Z'),
      endAt: ts('2026-12-31T00:00:00Z'),
      closedAt: null,
      targetSpend: 1000,
    });
    db.table('accounts/u1/periods/p1/wallets').set('w1', {
      name: 'Default Wallet',
      isDefault: true,
      spendingLimit: 100,
      currentBalance: 0,
    });
  }
};

const addSecondWallet = () =>
  db.table('accounts/u1/periods/p1/wallets').set('w2', {
    name: 'Fun',
    isDefault: false,
    spendingLimit: 0,
    currentBalance: 0,
  });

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
const line = (extra: Record<string, unknown> = {}) => ({
  amount: 10,
  description: 'Lunch',
  category: 'want',
  date: '2026-12-05',
  ...extra,
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  db = new FakeFirestore();
  fake.current = db;
  trackBatches();
  register();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('add_expenses registration', () => {
  it('declares annotations, description and convertible schemas', () => {
    expect(config.title).toBe('Add expenses');
    expect(config.annotations).toEqual({
      title: 'Add expenses',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    });
    expect(config.description).toMatch(/several expenses/i);
    expect(config.description).toMatch(/date/i);
    expect(config.description).toMatch(/approval/i);
    expect(config.description).toMatch(/do not ask/i);
    expect(() =>
      config.inputSchema['~standard'].jsonSchema.input({ target: 'draft-2020-12' }),
    ).not.toThrow();
    expect(() =>
      config.outputSchema['~standard'].jsonSchema.output({ target: 'draft-2020-12' }),
    ).not.toThrow();
  });

  it('publishes one top-level offset and a date description for lines', () => {
    const published = config.inputSchema['~standard'].jsonSchema.input({
      target: 'draft-2020-12',
    }) as {
      properties: {
        utcOffsetMinutes: { description: string };
        expenses: { items: { properties: Record<string, { description?: string }> } };
      };
    };
    expect(published.properties.utcOffsetMinutes.description).toMatch(/UTC offset in minutes/);
    const lineProperties = published.properties.expenses.items.properties;
    expect(lineProperties.date.description).toBe("The line's date as YYYY-MM-DD.");
    expect(lineProperties).not.toHaveProperty('utcOffsetMinutes');
  });

  it('accepts no account, user, period or wallet id', () => {
    const shape = JSON.stringify(
      config.inputSchema['~standard'].jsonSchema.input({ target: 'draft-2020-12' }),
    );
    expect(shape).not.toMatch(/accountId|userId|uid|periodId|walletId/);
  });
});

describe('add_expenses input limits', () => {
  it('refuses 101 lines and zero lines', () => {
    seed();
    expect(() => run({ expenses: Array.from({ length: 101 }, () => line()) })).toThrow();
    expect(() => run({ expenses: [] })).toThrow();
    expect(spending()).toEqual([]);
  });

  it('accepts exactly 100 lines in one batch', async () => {
    seed();
    const result = await run({ expenses: Array.from({ length: 100 }, () => line()) });
    expect(result.structuredContent?.saved).toHaveLength(100);
    expect(commits).toBe(1);
  });
});

describe('add_expenses', () => {
  it('saves valid lines and skips a bad one with its index', async () => {
    seed();
    const result = await run({
      expenses: [line(), line({ description: 'x' }), line({ description: 'Coffee', amount: 5 })],
    });
    expect(result.isError).toBeUndefined();
    const out = result.structuredContent;
    expect(out?.saved.map((e) => e.description)).toEqual(['Lunch', 'Coffee']);
    expect(out?.skipped).toHaveLength(1);
    expect(out?.skipped[0].index).toBe(1);
    expect(out?.skipped[0].reason).toMatch(/^description: /);
    expect(spending()).toHaveLength(2);
    expect(JSON.parse(result.content[0].text)).toEqual(out);
  });

  it('skips a line with no date without refusing the call', async () => {
    seed();
    const { date: _date, ...noDate } = line();
    const result = await run({ expenses: [noDate, line()] });
    expect(result.structuredContent?.skipped).toEqual([{ index: 0, reason: 'date: is required' }]);
    const moodless = await run({ expenses: [line({ moodContexts: ['Great news'] })] });
    expect(moodless.structuredContent?.skipped).toEqual([
      { index: 0, reason: 'moodContexts: needs mood' },
    ]);
    expect(result.structuredContent?.saved).toHaveLength(1);
  });

  it('skips a line with an unknown field and saves nothing of it', async () => {
    seed();
    addSecondWallet();
    const result = await run({
      expenses: [line({ walletName: 'Fun' }), line({ accountId: 'u2', periodId: 'p9' }), line()],
    });
    expect(result.structuredContent?.skipped).toEqual([
      { index: 0, reason: 'Unknown field: walletName.' },
      { index: 1, reason: 'Unknown fields: accountId, periodId.' },
    ]);
    expect(spending()).toHaveLength(1);
    expect(spending()[0][1].walletId).toBe('w1');
  });

  it('gives a wrong type as a type error, not as a missing field', async () => {
    seed();
    const result = await run({ expenses: [line({ amount: '10' }), line({ date: 5 })] });
    const reasons = result.structuredContent?.skipped.map((s) => s.reason) ?? [];
    expect(reasons).toHaveLength(2);
    expect(reasons[0]).toMatch(/^amount: /);
    expect(reasons[1]).toMatch(/^date: /);
    expect(reasons).not.toContain('amount: is required');
    expect(reasons).not.toContain('date: is required');
  });

  it('keeps input order in saved and input positions in skipped', async () => {
    seed();
    const result = await run({
      expenses: [
        line({ description: 'First' }),
        line({ wallet: 'Nope' }),
        line({ description: 'Third' }),
        line({ amount: 0 }),
        line({ description: 'Fifth' }),
      ],
    });
    expect(result.structuredContent?.saved.map((e) => e.description)).toEqual([
      'First',
      'Third',
      'Fifth',
    ]);
    expect(result.structuredContent?.skipped.map((s) => s.index)).toEqual([1, 3]);
  });

  it('skips only the line whose wallet is unknown, with the wallet message', async () => {
    seed();
    const result = await run({ expenses: [line({ wallet: 'Savings' }), line()] });
    expect(result.structuredContent?.skipped).toEqual([
      { index: 0, reason: 'No wallet named "Savings". Wallets: Default Wallet' },
    ]);
    expect(result.structuredContent?.saved).toHaveLength(1);
  });

  it('saves a line dated before the period start into the current period with its own date', async () => {
    seed();
    const result = await run({ expenses: [line({ date: '2026-11-28' })] });
    const [[, doc]] = spending();
    expect(doc.periodId).toBe('p1');
    expect((doc.date as Timestamp).toDate().toISOString()).toBe('2026-11-28T12:00:00.000Z');
    expect(result.structuredContent?.saved[0].date).toBe('2026-11-28T12:00:00.000Z');
  });

  it('stores the same instant for two lines dated the local today', async () => {
    seed();
    vi.setSystemTime(new Date('2026-12-10T21:00:00Z'));
    const later = {
      ...line({ date: '2026-12-11' }),
      get description() {
        vi.setSystemTime(new Date('2026-12-10T21:05:00Z'));
        return 'Coffee';
      },
    };
    const result = await run({
      expenses: [line({ date: '2026-12-11' }), later],
      utcOffsetMinutes: 600,
    });
    expect(result.structuredContent?.saved.map((e) => e.date)).toEqual([
      '2026-12-10T21:00:00.000Z',
      '2026-12-10T21:00:00.000Z',
    ]);
  });

  it('keeps a line on the local tomorrow of a user west of UTC', async () => {
    seed();
    vi.setSystemTime(new Date('2026-12-10T23:00:00Z'));
    const result = await run({
      expenses: [line({ date: '2026-12-11' })],
      utcOffsetMinutes: -300,
    });
    expect(result.structuredContent?.saved[0].date).toBe('2026-12-11T17:00:00.000Z');
  });

  it('skips a line outside the date window with the window message', async () => {
    seed();
    const result = await run({ expenses: [line({ date: '2026-12-13' }), line()] });
    expect(result.structuredContent?.skipped).toEqual([
      { index: 0, reason: 'date: must be within the last 5 years and at most 2 days ahead' },
    ]);
    expect(result.structuredContent?.saved).toHaveLength(1);
  });

  it('refuses an offset outside -720 to 840', () => {
    seed();
    expect(() => run({ expenses: [line()], utcOffsetMinutes: 900 })).toThrow();
  });

  it('saves a line dated after the period end', async () => {
    seed();
    vi.setSystemTime(new Date('2027-01-15T10:00:00Z'));
    await run({ expenses: [line({ date: '2027-01-14' })] });
    expect(spending()[0][1].periodId).toBe('p1');
  });

  it('stamps accountId and periodId on every saved document', async () => {
    seed();
    await run({ expenses: [line(), line(), line()] });
    expect(spending()).toHaveLength(3);
    for (const [, doc] of spending()) {
      expect(doc).toMatchObject({ accountId: 'u1', periodId: 'p1', walletId: 'w1' });
    }
  });

  it('skips a free user line dated 45 days ago with the premium message', async () => {
    seed();
    const old = new Date(NOW.getTime() - 45 * DAY).toISOString();
    const result = await run({ expenses: [line({ date: old }), line()] });
    expect(result.structuredContent?.skipped).toEqual([
      { index: 0, reason: 'Older than 30 days. Older history needs premium.' },
    ]);
    expect(result.structuredContent?.saved).toHaveLength(1);
  });

  it('saves a free user line dated exactly at historyStart', async () => {
    seed();
    const edge = new Date(NOW.getTime() - 30 * DAY).toISOString();
    const result = await run({ expenses: [line({ date: edge })] });
    expect(result.structuredContent?.skipped).toEqual([]);
    expect(result.structuredContent?.saved).toHaveLength(1);
  });

  it('saves a premium user line dated 45 days ago', async () => {
    seed({ premium: true });
    const old = new Date(NOW.getTime() - 45 * DAY).toISOString();
    const result = await run({ expenses: [line({ date: old })] });
    expect(result.structuredContent?.saved).toHaveLength(1);
    expect(result.structuredContent?.skipped).toEqual([]);
  });

  it('updates the balance once for two lines in one wallet', async () => {
    seed();
    const result = await run({ expenses: [line({ amount: 10 }), line({ amount: 15.5 })] });
    expect(updateCalls).toBe(1);
    expect(result.structuredContent?.wallets).toEqual([
      { name: 'Default Wallet', limit: 100, spent: 25.5, available: 74.5, balancePending: false },
    ]);
    expect(db.table('accounts/u1/periods/p1/wallets').get('w1')?.currentBalance).toBe(25.5);
  });

  it('updates two wallets once each and returns two wallet entries', async () => {
    seed();
    addSecondWallet();
    const result = await run({
      expenses: [line({ amount: 10 }), line({ amount: 4, wallet: 'Fun' }), line({ amount: 6 })],
    });
    expect(updateCalls).toBe(2);
    expect(result.structuredContent?.wallets).toEqual([
      { name: 'Default Wallet', limit: 100, spent: 16, available: 84, balancePending: false },
      { name: 'Fun', limit: null, spent: 4, available: null, balancePending: false },
    ]);
  });

  it('keeps saved lines and flags only the wallet whose balance update failed', async () => {
    seed();
    addSecondWallet();
    failWalletUpdate('w1');
    const result = await run({
      expenses: [line({ amount: 10 }), line({ amount: 4, wallet: 'Fun' })],
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent?.saved).toHaveLength(2);
    expect(spending()).toHaveLength(2);
    expect(result.structuredContent?.wallets).toEqual([
      { name: 'Default Wallet', limit: 100, spent: null, available: null, balancePending: true },
      { name: 'Fun', limit: null, spent: 4, available: null, balancePending: false },
    ]);
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    expect(config.description).toMatch(/balancePending/);
    expect(config.description).toMatch(/must not be saved again/);
  });

  it('stores neutral for a line with no mood and has no moodMissing key', async () => {
    seed();
    const result = await run({ expenses: [line(), line({ mood: 'happy' })] });
    expect(spending().map(([, doc]) => doc.emotionalState)).toEqual(['neutral', 'happy']);
    expect(result.structuredContent).not.toHaveProperty('moodMissing');
    expect(result.content[0].text).not.toMatch(/moodMissing/);
  });

  it('writes all valid lines in one batch commit', async () => {
    seed();
    await run({ expenses: [line(), line(), line({ description: 'x' })] });
    expect(setCalls).toBe(2);
    expect(commits).toBe(1);
  });

  it('returns a normal result and updates no balance when every line is skipped', async () => {
    seed();
    const result = await run({ expenses: [line({ description: 'x' }), line({ wallet: 'Nope' })] });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent?.saved).toEqual([]);
    expect(result.structuredContent?.skipped).toHaveLength(2);
    expect(result.structuredContent?.wallets).toEqual([]);
    expect(updateCalls).toBe(0);
    expect(commits).toBe(0);
  });

  it('saves nothing and returns a message when there is no open period', async () => {
    seed({ open: false });
    const result = await run({ expenses: [line()] });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe('Start a period in the Spendless app first.');
    expect(spending()).toEqual([]);
    expect(commits).toBe(0);
  });

  it('saves nothing and returns the generic message when the batch commit fails', async () => {
    seed();
    const original = db.batch.bind(db);
    db.batch = () => {
      const batch = original();
      batch.commit = async () => {
        throw new Error('commit failed');
      };
      return batch;
    };
    const result = await run({ expenses: [line()] });
    expect(result).toEqual({
      content: [{ type: 'text', text: 'Something went wrong. Try again later.' }],
      isError: true,
    });
    expect(spending()).toEqual([]);
    expect(Sentry.captureException).toHaveBeenCalledWith(expect.any(Error), {
      tags: { tool: 'add_expenses' },
    });
  });
});

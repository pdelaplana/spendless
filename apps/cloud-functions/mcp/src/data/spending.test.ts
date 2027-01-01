import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFirestore } from '../testing/fakeFirestore.js';
import { expenseInput } from '../tools/schemas.js';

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

import type { UserContext, Wallet } from './context.js';
import { buildSpendDoc, saveSpend, toExpense } from './spending.js';

const NOW = new Date('2026-12-10T09:30:00Z');

const wallet: Wallet = {
  id: 'w1',
  name: 'Default Wallet',
  isDefault: true,
  currentBalance: 0,
  spendingLimit: 500,
};

const ctx: UserContext = {
  uid: 'u1',
  currency: 'EUR',
  plan: 'essentials',
  historyStart: null,
  period: {
    id: 'p1',
    name: 'P',
    goals: '',
    targetSpend: 0,
    targetSavings: 0,
    startAt: new Date(),
    endAt: new Date(),
  },
  wallets: [wallet],
};

const input = (extra: Record<string, unknown> = {}) =>
  expenseInput.parse({ amount: 12.345, description: 'Lunch', category: 'want', ...extra });

describe('buildSpendDoc', () => {
  it('matches the mapToFirestore shape for a full input', () => {
    const doc = buildSpendDoc(
      ctx,
      wallet,
      input({
        date: '2026-12-03',
        notes: 'with Ana',
        tags: ['Food'],
        mood: 'stressed',
        moodContexts: ['Rough day at work'],
        satisfactionRating: 4,
        necessityRating: 2,
      }),
      NOW,
    );
    expect(doc).toEqual({
      accountId: 'u1',
      date: Timestamp.fromDate(new Date('2026-12-03T12:00:00Z')),
      category: 'want',
      amount: 12.35,
      description: 'Lunch',
      notes: 'with Ana',
      periodId: 'p1',
      walletId: 'w1',
      recurring: false,
      emotionalState: 'stressed',
      emotionalContext: ['Rough day at work'],
      satisfactionRating: 4,
      necessityRating: 2,
      personalReflections: [],
      tags: ['Food'],
      createdAt: Timestamp.fromDate(NOW),
      updatedAt: Timestamp.fromDate(NOW),
    });
    expect(Object.keys(doc).sort()).toEqual(
      [
        'accountId',
        'date',
        'category',
        'amount',
        'description',
        'notes',
        'periodId',
        'walletId',
        'recurring',
        'emotionalState',
        'emotionalContext',
        'satisfactionRating',
        'necessityRating',
        'personalReflections',
        'tags',
        'createdAt',
        'updatedAt',
      ].sort(),
    );
  });

  it('applies the defaults and uses now when there is no date', () => {
    const doc = buildSpendDoc(ctx, wallet, input(), NOW);
    expect(doc).toMatchObject({
      date: Timestamp.fromDate(NOW),
      notes: '',
      tags: [],
      emotionalState: 'neutral',
      emotionalContext: [],
      satisfactionRating: 0,
      necessityRating: 0,
    });
  });

  it('keeps a full ISO date-time as given', () => {
    const doc = buildSpendDoc(ctx, wallet, input({ date: '2026-12-03T23:30:00+02:00' }), NOW);
    expect(doc.date.toDate()).toEqual(new Date('2026-12-03T21:30:00Z'));
  });
});

describe('saveSpend', () => {
  let db: FakeFirestore;

  beforeEach(() => {
    db = new FakeFirestore();
    fake.current = db;
  });

  it('writes under the account spending collection and returns the id and doc', async () => {
    const doc = buildSpendDoc(ctx, wallet, input(), NOW);
    const saved = await saveSpend('u1', doc);
    expect(saved.doc).toBe(doc);
    expect(db.table('accounts/u1/spending').get(saved.id)).toEqual(doc);
    expect(db.table('accounts/u1/spending').size).toBe(1);
  });
});

describe('toExpense', () => {
  it('maps the stored names to the tool names', () => {
    const doc = buildSpendDoc(
      ctx,
      wallet,
      input({ mood: 'tired', moodContexts: ['Screen fatigue'], tags: ['x'], notes: 'n' }),
      NOW,
    );
    expect(toExpense('e1', doc, { w1: 'Default Wallet' })).toEqual({
      id: 'e1',
      date: '2026-12-10T09:30:00.000Z',
      amount: 12.35,
      description: 'Lunch',
      category: 'want',
      categoryLabel: 'Rewards',
      wallet: 'Default Wallet',
      notes: 'n',
      tags: ['x'],
      mood: 'tired',
      moodContexts: ['Screen fatigue'],
      satisfactionRating: 0,
      necessityRating: 0,
    });
  });

  it('returns the mood as a string and falls back to neutral', () => {
    const base = {
      date: Timestamp.fromDate(NOW),
      category: 'want',
      amount: 1,
      description: 'Tea',
      walletId: 'w1',
    } as never;
    const moodOf = (emotionalState: unknown) =>
      toExpense('e1', { ...(base as object), emotionalState } as never, {}).mood;
    expect(moodOf(5)).toBe('5');
    expect(moodOf('calm')).toBe('calm');
    expect(moodOf(undefined)).toBe('neutral');
    expect(moodOf(null)).toBe('neutral');
    expect(moodOf('')).toBe('neutral');
  });

  it('coerces the fields of a legacy document', () => {
    const legacy = {
      date: Timestamp.fromDate(NOW),
      category: 'want',
      amount: '12.50',
      description: 42,
      walletId: 'w1',
      tags: null,
      notes: 7,
      satisfactionRating: '4',
      necessityRating: 'high',
    } as never;
    expect(toExpense('e1', legacy, {})).toMatchObject({
      amount: 12.5,
      description: '42',
      notes: '7',
      tags: [],
      satisfactionRating: 4,
      necessityRating: 0,
    });
  });

  it('falls back to empty values for missing or broken fields', () => {
    const broken = {
      date: Timestamp.fromDate(NOW),
      amount: 'n/a',
      tags: ['a', 3],
    } as never;
    expect(toExpense('e1', broken, {})).toMatchObject({
      amount: 0,
      description: '',
      notes: '',
      tags: ['a', '3'],
      satisfactionRating: 0,
      necessityRating: 0,
    });
  });
});

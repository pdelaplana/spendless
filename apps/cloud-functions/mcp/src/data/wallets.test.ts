import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFirestore } from '../testing/fakeFirestore.js';
import { ToolMessage } from '../tools/errors.js';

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
import { recomputeWalletBalance, resolveWallet } from './wallets.js';

const wallet = (id: string, name: string, isDefault = false): Wallet => ({
  id,
  name,
  isDefault,
  currentBalance: 0,
  spendingLimit: 100,
});

const context = (wallets: Wallet[], withPeriod = true): UserContext => ({
  uid: 'u1',
  currency: 'EUR',
  plan: 'essentials',
  historyStart: null,
  period: withPeriod
    ? { id: 'p1', name: 'P', startAt: new Date(), endAt: new Date(), targetSpend: 0 }
    : null,
  wallets,
});

describe('resolveWallet', () => {
  const wallets = [wallet('w1', 'Default Wallet', true), wallet('w2', 'Fun')];

  it('returns the default wallet when no name is given', () => {
    expect(resolveWallet(context(wallets)).id).toBe('w1');
    expect(resolveWallet(context(wallets), '   ').id).toBe('w1');
  });

  it('matches names after trim and ignoring case', () => {
    expect(resolveWallet(context(wallets), ' default wallet').name).toBe('Default Wallet');
    expect(resolveWallet(context(wallets), 'FUN ').id).toBe('w2');
  });

  it('throws with the wallet names for an unknown name', () => {
    expect(() => resolveWallet(context(wallets), ' Savings ')).toThrow(
      new ToolMessage('No wallet named "Savings". Wallets: Default Wallet, Fun'),
    );
  });

  it('throws with the names when there is no default and no name', () => {
    const none = [wallet('w1', 'A'), wallet('w2', 'B')];
    expect(() => resolveWallet(context(none))).toThrow(ToolMessage);
    expect(() => resolveWallet(context(none))).toThrow('Wallets: A, B');
  });

  it('throws the period message when there is no period', () => {
    expect(() => resolveWallet(context([], false))).toThrow(
      new ToolMessage('Start a spending period in the Spendless app first.'),
    );
  });
});

describe('recomputeWalletBalance', () => {
  let db: FakeFirestore;

  beforeEach(() => {
    db = new FakeFirestore();
    fake.current = db;
    db.table('accounts/u1/periods/p1/wallets').set('w1', {
      name: 'Default Wallet',
      isDefault: true,
      spendingLimit: 500,
      currentBalance: 0,
      createdAt: Timestamp.now(),
    });
  });

  const spend = (id: string, periodId: string, walletId: string, amount: number) =>
    db.table('accounts/u1/spending').set(id, { periodId, walletId, amount });

  it('sums 10 and 2.5 to 12.5 and writes the balance', async () => {
    spend('s1', 'p1', 'w1', 10);
    spend('s2', 'p1', 'w1', 2.5);
    const result = await recomputeWalletBalance('u1', 'p1', 'w1');
    expect(result).toEqual({
      id: 'w1',
      name: 'Default Wallet',
      isDefault: true,
      spendingLimit: 500,
      currentBalance: 12.5,
    });
    const stored = db.table('accounts/u1/periods/p1/wallets').get('w1');
    expect(stored?.currentBalance).toBe(12.5);
    expect(stored?.updatedAt).toBeInstanceOf(Date);
  });

  it('ignores expenses of another wallet and of another period', async () => {
    spend('s1', 'p1', 'w1', 10);
    spend('s2', 'p1', 'w2', 99);
    spend('s3', 'p2', 'w1', 99);
    expect((await recomputeWalletBalance('u1', 'p1', 'w1')).currentBalance).toBe(10);
  });

  it('rounds away float drift', async () => {
    spend('s1', 'p1', 'w1', 0.1);
    spend('s2', 'p1', 'w1', 0.2);
    expect((await recomputeWalletBalance('u1', 'p1', 'w1')).currentBalance).toBe(0.3);
  });

  it('gives zero when there are no expenses', async () => {
    expect((await recomputeWalletBalance('u1', 'p1', 'w1')).currentBalance).toBe(0);
  });
});

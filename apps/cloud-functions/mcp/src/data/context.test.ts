import { Timestamp } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

import { loadContext } from './context.js';

const NOW = new Date('2026-06-15T12:00:00Z');
const ts = (iso: string) => Timestamp.fromDate(new Date(iso));

let db: FakeFirestore;

const account = (extra: Record<string, unknown> = {}) =>
  db.table('accounts').set('u1', {
    currency: 'EUR',
    onboardingCompleted: true,
    subscriptionTier: 'essentials',
    ...extra,
  });

const period = (id: string, startAt: string, extra: Record<string, unknown> = {}) =>
  db.table('accounts/u1/periods').set(id, {
    name: id,
    goals: 'save',
    targetSpend: 1000,
    targetSavings: 100,
    startAt: ts(startAt),
    endAt: ts('2026-12-31T00:00:00Z'),
    closedAt: null,
    ...extra,
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  db = new FakeFirestore();
  fake.current = db;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('loadContext', () => {
  it('throws the setup message when the account is absent', async () => {
    await expect(loadContext('u1')).rejects.toEqual(
      new ToolMessage('Finish setup in the Spendless app first.'),
    );
    await expect(loadContext('u1')).rejects.toBeInstanceOf(ToolMessage);
  });

  it('throws the setup message when onboarding is not completed', async () => {
    account({ onboardingCompleted: false });
    await expect(loadContext('u1')).rejects.toThrow('Finish setup in the Spendless app first.');
  });

  it('picks the open period with the newest startAt', async () => {
    account();
    period('old', '2026-01-01T00:00:00Z');
    period('new', '2026-05-01T00:00:00Z');
    period('closed', '2026-06-01T00:00:00Z', { closedAt: ts('2026-06-02T00:00:00Z') });
    const ctx = await loadContext('u1');
    expect(ctx.period?.id).toBe('new');
    expect(ctx.period?.startAt).toEqual(new Date('2026-05-01T00:00:00Z'));
    expect(ctx.period?.endAt).toBeInstanceOf(Date);
    expect(ctx.period?.targetSpend).toBe(1000);
  });

  it('gives a null targetSpend when it is missing or not a number', async () => {
    account();
    period('p1', '2026-05-01T00:00:00Z', { targetSpend: undefined });
    expect((await loadContext('u1')).period?.targetSpend).toBeNull();
    period('p1', '2026-05-01T00:00:00Z', { targetSpend: '1000' });
    expect((await loadContext('u1')).period?.targetSpend).toBeNull();
  });

  it('gives a null period and no wallets when no period is open', async () => {
    account();
    period('closed', '2026-06-01T00:00:00Z', { closedAt: ts('2026-06-02T00:00:00Z') });
    const ctx = await loadContext('u1');
    expect(ctx.period).toBeNull();
    expect(ctx.wallets).toEqual([]);
  });

  it('loads wallets with the default first, then by name', async () => {
    account();
    period('p1', '2026-05-01T00:00:00Z');
    const wallets = db.table('accounts/u1/periods/p1/wallets');
    wallets.set('w2', { name: 'Fun', isDefault: false, spendingLimit: 50, currentBalance: 5 });
    wallets.set('w1', { name: 'Default Wallet', isDefault: true, spendingLimit: 500 });
    const ctx = await loadContext('u1');
    expect(ctx.wallets).toEqual([
      { id: 'w1', name: 'Default Wallet', isDefault: true, spendingLimit: 500, currentBalance: 0 },
      { id: 'w2', name: 'Fun', isDefault: false, spendingLimit: 50, currentBalance: 5 },
    ]);
  });

  it('reads currency and uid from the account', async () => {
    account();
    const ctx = await loadContext('u1');
    expect(ctx).toMatchObject({ uid: 'u1', currency: 'EUR' });
  });

  it('gives premium no history limit', async () => {
    account({ subscriptionTier: 'premium' });
    const ctx = await loadContext('u1');
    expect(ctx.plan).toBe('premium');
    expect(ctx.historyStart).toBeNull();
  });

  it('limits other plans to exactly 30 days of history', async () => {
    account({ subscriptionTier: 'essentials' });
    const ctx = await loadContext('u1');
    expect(ctx.plan).toBe('essentials');
    expect(ctx.historyStart).toEqual(new Date(NOW.getTime() - 30 * 24 * 60 * 60 * 1000));
  });

  it('treats an unknown tier as essentials', async () => {
    account({ subscriptionTier: 'gold' });
    expect((await loadContext('u1')).plan).toBe('essentials');
  });
});

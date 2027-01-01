import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

import { allow } from './rateLimit.js';

let db: FakeFirestore;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  db = new FakeFirestore();
  fake.current = db;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('allow', () => {
  it('allows up to max calls in a window then refuses', async () => {
    expect(await allow('k', 2, 60)).toBe(true);
    expect(await allow('k', 2, 60)).toBe(true);
    expect(await allow('k', 2, 60)).toBe(false);
    expect(db.table('mcpRateLimits').get('k')?.count).toBe(2);
  });

  it('keeps keys independent', async () => {
    expect(await allow('a', 1, 60)).toBe(true);
    expect(await allow('b', 1, 60)).toBe(true);
    expect(await allow('a', 1, 60)).toBe(false);
  });

  it('starts a new window once the old one has elapsed', async () => {
    await allow('k', 1, 60);
    expect(await allow('k', 1, 60)).toBe(false);
    vi.setSystemTime(Date.now() + 60_000);
    expect(await allow('k', 1, 60)).toBe(true);
  });

  it('stores the window start and expiry', async () => {
    await allow('k', 1, 60);
    const stored = db.table('mcpRateLimits').get('k') as {
      windowStart: { toMillis: () => number };
      expiresAt: { toMillis: () => number };
    };
    expect(stored.windowStart.toMillis()).toBe(Date.now());
    expect(stored.expiresAt.toMillis()).toBe(Date.now() + 60_000);
  });
});

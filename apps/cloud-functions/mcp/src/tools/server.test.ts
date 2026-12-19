import { describe, expect, it, vi } from 'vitest';
import { buildServer } from './server.js';

vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({ getUser: vi.fn() }) }));

const context = (extra?: Record<string, unknown>) =>
  ({
    era: 'legacy',
    authInfo: extra && { token: 't', clientId: 'c', scopes: [], extra },
  }) as never;

const build = async (extra?: Record<string, unknown>) => buildServer(context(extra));

describe('buildServer', () => {
  it('throws when the auth info carries no uid', async () => {
    await expect(build()).rejects.toThrow();
    await expect(build({ uid: '' })).rejects.toThrow();
    await expect(build({ uid: 5 })).rejects.toThrow();
  });

  it('builds a server when the uid is present', async () => {
    expect(await build({ uid: 'user-1' })).toBeDefined();
  });
});

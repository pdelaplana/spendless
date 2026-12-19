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

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));

process.env.MCP_PUBLIC_URL = 'https://mcp.example.com';
process.env.APP_URL = 'https://app.example.com';

import * as Sentry from '@sentry/node';
import {
  decideAuthorizationHandler,
  getAuthorizationRequestHandler,
  listConnectionsHandler,
  revokeConnectionHandler,
} from './callables.js';
import {
  createAuthCode,
  createPendingRequest,
  exchangeAuthCode,
  getPendingRequest,
  lookupAccessToken,
  rotateRefreshToken,
} from './store.js';

const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const challenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const redirectUri = 'https://client.example/cb';
const base = {
  clientId: 'client-1',
  clientName: 'Example AI',
  redirectUri,
  codeChallenge: challenge,
};

let db: FakeFirestore;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  db = new FakeFirestore();
  fake.current = db;
  vi.mocked(Sentry.captureException).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

const rejection = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error as { code: string; message: string };
  }
  throw new Error('expected rejection');
};

describe('getAuthorizationRequestHandler', () => {
  it('requires auth', async () => {
    const error = await rejection(getAuthorizationRequestHandler(undefined, { requestId: 'a' }));
    expect(error.code).toBe('unauthenticated');
  });

  it('returns client name and redirect host', async () => {
    const id = await createPendingRequest(base);
    expect(await getAuthorizationRequestHandler('u1', { requestId: id })).toEqual({
      clientName: 'Example AI',
      redirectHost: 'client.example',
    });
  });

  it('rejects an unknown request', async () => {
    const error = await rejection(getAuthorizationRequestHandler('u1', { requestId: 'nope' }));
    expect(error.code).toBe('not-found');
  });

  it('rejects an expired request', async () => {
    const id = await createPendingRequest(base);
    vi.setSystemTime(Date.now() + 601_000);
    const error = await rejection(getAuthorizationRequestHandler('u1', { requestId: id }));
    expect(error.code).toBe('not-found');
  });

  it('rejects invalid input', async () => {
    for (const data of [
      { requestId: 5 },
      { requestId: '' },
      { requestId: 'x'.repeat(129) },
      null,
    ]) {
      const error = await rejection(getAuthorizationRequestHandler('u1', data));
      expect(error.code).toBe('invalid-argument');
    }
  });

  it('hides internal errors and reports them', async () => {
    fake.current = {
      collection: () => {
        throw new Error('secret detail');
      },
    };
    const error = await rejection(getAuthorizationRequestHandler('u1', { requestId: 'a' }));
    expect(error.code).toBe('internal');
    expect(error.message).toBe('Something went wrong.');
    expect(Sentry.captureException).toHaveBeenCalledOnce();
  });
});

describe('decideAuthorizationHandler', () => {
  it('requires auth', async () => {
    const error = await rejection(
      decideAuthorizationHandler(undefined, { requestId: 'a', approve: true }),
    );
    expect(error.code).toBe('unauthenticated');
  });

  it('rejects invalid input', async () => {
    for (const data of [
      { requestId: 'a' },
      { requestId: 'a', approve: 'yes' },
      { approve: true },
    ]) {
      const error = await rejection(decideAuthorizationHandler('u1', data));
      expect(error.code).toBe('invalid-argument');
    }
  });

  it('approves with a code that exchangeAuthCode accepts for that uid', async () => {
    const id = await createPendingRequest({ ...base, state: 'xyz' });
    const { redirectUrl } = await decideAuthorizationHandler('u1', {
      requestId: id,
      approve: true,
    });
    const url = new URL(redirectUrl);
    expect(url.origin + url.pathname).toBe(redirectUri);
    expect(url.searchParams.get('state')).toBe('xyz');
    expect(url.searchParams.get('iss')).toBe('https://mcp.example.com');
    const code = url.searchParams.get('code') as string;
    expect(code).toBeTruthy();

    await exchangeAuthCode(code, base.clientId, redirectUri, verifier);
    const connections = await db.collection('mcpConnections').get();
    expect(connections.docs).toHaveLength(1);
    expect(connections.docs[0].data().uid).toBe('u1');
  });

  it('keeps an existing query on the redirect address', async () => {
    const id = await createPendingRequest({
      ...base,
      redirectUri: 'https://client.example/cb?x=1',
    });
    const { redirectUrl } = await decideAuthorizationHandler('u1', {
      requestId: id,
      approve: true,
    });
    const url = new URL(redirectUrl);
    expect(url.searchParams.get('x')).toBe('1');
    expect(url.searchParams.get('code')).toBeTruthy();
  });

  it('omits state when the request has none', async () => {
    const id = await createPendingRequest(base);
    const { redirectUrl } = await decideAuthorizationHandler('u1', {
      requestId: id,
      approve: true,
    });
    expect(new URL(redirectUrl).searchParams.has('state')).toBe(false);
  });

  it('rejects a second approve', async () => {
    const id = await createPendingRequest(base);
    await decideAuthorizationHandler('u1', { requestId: id, approve: true });
    const error = await rejection(
      decideAuthorizationHandler('u1', { requestId: id, approve: true }),
    );
    expect(error.code).toBe('not-found');
  });

  it('rejects an expired request on approve and deny', async () => {
    const id = await createPendingRequest(base);
    vi.setSystemTime(Date.now() + 601_000);
    for (const approve of [true, false]) {
      const error = await rejection(decideAuthorizationHandler('u1', { requestId: id, approve }));
      expect(error.code).toBe('not-found');
    }
  });

  it('denies with access_denied, state and no code, and deletes the request', async () => {
    const id = await createPendingRequest({ ...base, state: 'xyz' });
    const { redirectUrl } = await decideAuthorizationHandler('u1', {
      requestId: id,
      approve: false,
    });
    const url = new URL(redirectUrl);
    expect(url.searchParams.get('error')).toBe('access_denied');
    expect(url.searchParams.get('iss')).toBe('https://mcp.example.com');
    expect(url.searchParams.get('state')).toBe('xyz');
    expect(url.searchParams.has('code')).toBe(false);
    expect(await getPendingRequest(id)).toBeNull();
  });

  it('rejects approve after deny', async () => {
    const id = await createPendingRequest(base);
    await decideAuthorizationHandler('u1', { requestId: id, approve: false });
    const error = await rejection(
      decideAuthorizationHandler('u1', { requestId: id, approve: true }),
    );
    expect(error.code).toBe('not-found');
  });

  it('rejects deny of an unknown request', async () => {
    const error = await rejection(
      decideAuthorizationHandler('u1', { requestId: 'nope', approve: false }),
    );
    expect(error.code).toBe('not-found');
  });

  it('hides internal errors and reports them', async () => {
    fake.current = {
      runTransaction: () => Promise.reject(new Error('secret detail')),
    };
    const error = await rejection(
      decideAuthorizationHandler('u1', { requestId: 'a', approve: true }),
    );
    expect(error.code).toBe('internal');
    expect(error.message).toBe('Something went wrong.');
    expect(Sentry.captureException).toHaveBeenCalledOnce();
  });
});

async function connect(uid: string, clientName = 'Example AI') {
  const id = await createPendingRequest({ ...base, clientName });
  const { code } = await createAuthCode(id, uid);
  return exchangeAuthCode(code, base.clientId, redirectUri, verifier);
}

const connectionIds = () => [...db.table('mcpConnections').keys()];

describe('listConnectionsHandler', () => {
  it('requires auth', async () => {
    const error = await rejection(listConnectionsHandler(undefined));
    expect(error.code).toBe('unauthenticated');
  });

  it('returns an empty list when there are no connections', async () => {
    expect(await listConnectionsHandler('u1')).toEqual({ connections: [] });
  });

  it('returns only the connections of the caller, newest first, with only safe keys', async () => {
    await connect('u1', 'First');
    await connect('u2', 'Other user');
    vi.setSystemTime(Date.now() + 60_000);
    await connect('u1', 'Second');
    const { connections } = await listConnectionsHandler('u1');
    expect(connections.map((c) => c.clientName)).toEqual(['Second', 'First']);
    for (const connection of connections) {
      expect(Object.keys(connection).sort()).toEqual([
        'clientName',
        'createdAt',
        'id',
        'lastUsedAt',
      ]);
    }
    expect(connections[0].createdAt).toBe('2026-01-01T00:01:00.000Z');
    expect(connections[0].lastUsedAt).toBe('2026-01-01T00:01:00.000Z');
  });

  it('returns null lastUsedAt for a connection that was never used', async () => {
    await connect('u1');
    const [id] = connectionIds();
    await db.collection('mcpConnections').doc(id).update({ lastUsedAt: null });
    const { connections } = await listConnectionsHandler('u1');
    expect(connections[0].lastUsedAt).toBeNull();
  });

  it('omits revoked connections', async () => {
    await connect('u1', 'Kept');
    await connect('u1', 'Gone');
    const gone = connectionIds().find(
      (id) => db.table('mcpConnections').get(id)?.clientName === 'Gone',
    ) as string;
    await revokeConnectionHandler('u1', { connectionId: gone });
    const { connections } = await listConnectionsHandler('u1');
    expect(connections.map((c) => c.clientName)).toEqual(['Kept']);
  });

  it('returns at most 50 connections', async () => {
    for (let i = 0; i < 51; i++) {
      await connect('u1');
    }
    const { connections } = await listConnectionsHandler('u1');
    expect(connections).toHaveLength(50);
  });

  it('hides internal errors and reports them', async () => {
    fake.current = {
      collection: () => {
        throw new Error('secret detail');
      },
    };
    const error = await rejection(listConnectionsHandler('u1'));
    expect(error.code).toBe('internal');
    expect(Sentry.captureException).toHaveBeenCalledOnce();
  });
});

describe('revokeConnectionHandler', () => {
  it('requires auth', async () => {
    const error = await rejection(revokeConnectionHandler(undefined, { connectionId: 'a' }));
    expect(error.code).toBe('unauthenticated');
  });

  it('rejects invalid input', async () => {
    for (const data of [
      { connectionId: 5 },
      { connectionId: '' },
      { connectionId: 'a/b' },
      { connectionId: 'x'.repeat(129) },
      {},
      null,
    ]) {
      const error = await rejection(revokeConnectionHandler('u1', data));
      expect(error.code).toBe('invalid-argument');
    }
  });

  it('revokes the connection so its tokens stop working', async () => {
    const pair = await connect('u1');
    const [id] = connectionIds();
    expect(await revokeConnectionHandler('u1', { connectionId: id })).toEqual({ success: true });
    expect(await lookupAccessToken(pair.accessToken)).toBeNull();
    const error = await rejection(rotateRefreshToken(pair.refreshToken, base.clientId));
    expect(error).toMatchObject({ code: 'invalid_grant' });
    expect((await listConnectionsHandler('u1')).connections).toEqual([]);
  });

  it('throws the same not-found for an unknown id and another user, and changes nothing', async () => {
    const pair = await connect('u2');
    const [id] = connectionIds();
    const before = structuredClone([...db.table('mcpConnections')]);
    const other = await rejection(revokeConnectionHandler('u1', { connectionId: id }));
    const unknown = await rejection(revokeConnectionHandler('u1', { connectionId: 'missing' }));
    expect(other.code).toBe('not-found');
    expect(unknown.code).toBe('not-found');
    expect(other.message).toBe(unknown.message);
    expect([...db.table('mcpConnections')]).toEqual(before);
    expect(await lookupAccessToken(pair.accessToken)).not.toBeNull();
  });

  it('succeeds when revoking twice and keeps the first revokedAt', async () => {
    await connect('u1');
    const [id] = connectionIds();
    await revokeConnectionHandler('u1', { connectionId: id });
    const first = db.table('mcpConnections').get(id)?.revokedAt;
    vi.setSystemTime(Date.now() + 60_000);
    expect(await revokeConnectionHandler('u1', { connectionId: id })).toEqual({ success: true });
    expect(db.table('mcpConnections').get(id)?.revokedAt).toEqual(first);
  });

  it('hides internal errors and reports them', async () => {
    fake.current = {
      collection: () => {
        throw new Error('secret detail');
      },
    };
    const error = await rejection(revokeConnectionHandler('u1', { connectionId: 'a' }));
    expect(error.code).toBe('internal');
    expect(Sentry.captureException).toHaveBeenCalledOnce();
  });
});

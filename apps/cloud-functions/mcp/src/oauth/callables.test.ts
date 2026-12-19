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
import { decideAuthorizationHandler, getAuthorizationRequestHandler } from './callables.js';
import { createPendingRequest, exchangeAuthCode, getPendingRequest } from './store.js';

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

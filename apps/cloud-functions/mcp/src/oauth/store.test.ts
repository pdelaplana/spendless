import { createHash } from 'node:crypto';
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

import {
  OAuthError,
  createAuthCode,
  createPendingRequest,
  deletePendingRequest,
  exchangeAuthCode,
  getPendingRequest,
  listConnections,
  lookupAccessToken,
  revokeByToken,
  revokeConnection,
  rotateRefreshToken,
} from './store.js';

const verifier = 'v'.repeat(50);
const challenge = createHash('sha256').update(verifier).digest('base64url');
const redirectUri = 'https://app.example.com/cb';
const request = {
  clientId: 'client-1',
  clientName: 'Example',
  redirectUri,
  codeChallenge: challenge,
  state: 'xyz',
};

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

const advance = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000);

async function issueCode(uid = 'user-1', data = request) {
  const id = await createPendingRequest(data);
  return createAuthCode(id, uid);
}

async function issueTokens(uid = 'user-1') {
  const { code } = await issueCode(uid);
  return { code, pair: await exchangeAuthCode(code, request.clientId, redirectUri, verifier) };
}

const rejects = (promise: Promise<unknown>, code: string) =>
  expect(promise).rejects.toMatchObject({ name: 'OAuthError', code });

describe('pending requests', () => {
  it('stores and returns a pending request', async () => {
    const id = await createPendingRequest(request);
    const found = await getPendingRequest(id);
    expect(found).toMatchObject(request);
    expect(found?.expiresAt.getTime()).toBe(Date.now() + 600_000);
  });

  it('omits state when none is given', async () => {
    const { state: _state, ...withoutState } = request;
    const id = await createPendingRequest(withoutState);
    const found = await getPendingRequest(id);
    expect(found?.state).toBeUndefined();
  });

  it('returns null for an unknown or expired request', async () => {
    expect(await getPendingRequest('nope')).toBeNull();
    const id = await createPendingRequest(request);
    advance(601);
    expect(await getPendingRequest(id)).toBeNull();
  });

  it('deletes a pending request', async () => {
    const id = await createPendingRequest(request);
    await deletePendingRequest(id);
    expect(await getPendingRequest(id)).toBeNull();
  });
});

describe('createAuthCode', () => {
  it('returns a code and the request, and deletes the request', async () => {
    const id = await createPendingRequest(request);
    const result = await createAuthCode(id, 'user-1');
    expect(result.code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(result.request).toMatchObject(request);
    expect(await getPendingRequest(id)).toBeNull();
  });

  it('fails the second time for the same request', async () => {
    const id = await createPendingRequest(request);
    await createAuthCode(id, 'user-1');
    await rejects(createAuthCode(id, 'user-1'), 'invalid_request');
  });

  it('fails for an expired request', async () => {
    const id = await createPendingRequest(request);
    advance(601);
    await rejects(createAuthCode(id, 'user-1'), 'invalid_request');
  });
});

describe('exchangeAuthCode', () => {
  it('returns a token pair and creates the connection', async () => {
    const { pair } = await issueTokens();
    expect(pair.expiresIn).toBe(3600);
    expect(pair.accessToken).not.toBe(pair.refreshToken);
    const [connection] = await listConnections('user-1');
    expect(connection).toMatchObject({ clientId: 'client-1', clientName: 'Example' });
    const info = await lookupAccessToken(pair.accessToken);
    expect(info).toMatchObject({
      uid: 'user-1',
      clientId: 'client-1',
      connectionId: connection.id,
    });
  });

  it('works one time', async () => {
    const { code } = await issueTokens();
    await rejects(exchangeAuthCode(code, request.clientId, redirectUri, verifier), 'invalid_grant');
  });

  it('allows only one of two concurrent exchanges', async () => {
    const { code } = await issueCode();
    const results = await Promise.allSettled([
      exchangeAuthCode(code, request.clientId, redirectUri, verifier),
      exchangeAuthCode(code, request.clientId, redirectUri, verifier),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await listConnections('user-1')).toHaveLength(1);
  });

  it.each([
    ['verifier', ['client-1', redirectUri, 'w'.repeat(50)]],
    ['client', ['other', redirectUri, verifier]],
    ['redirect address', ['client-1', 'https://evil.example.com/cb', verifier]],
  ])('rejects a wrong %s and burns the code', async (_name, [clientId, uri, ver]) => {
    const { code } = await issueCode();
    await rejects(exchangeAuthCode(code, clientId, uri, ver), 'invalid_grant');
    await rejects(exchangeAuthCode(code, 'client-1', redirectUri, verifier), 'invalid_grant');
    expect(await listConnections('user-1')).toHaveLength(0);
  });

  it('rejects an expired code', async () => {
    const { code } = await issueCode();
    advance(301);
    await rejects(exchangeAuthCode(code, 'client-1', redirectUri, verifier), 'invalid_grant');
  });

  it('rejects an unknown code', async () => {
    await rejects(exchangeAuthCode('nope', 'client-1', redirectUri, verifier), 'invalid_grant');
  });
});

describe('lookupAccessToken', () => {
  it('returns expiresAt in epoch seconds', async () => {
    const { pair } = await issueTokens();
    const info = await lookupAccessToken(pair.accessToken);
    expect(info?.expiresAt).toBe(Math.floor(Date.now() / 1000) + 3600);
  });

  it('returns null for unknown and expired tokens', async () => {
    const { pair } = await issueTokens();
    expect(await lookupAccessToken('nope')).toBeNull();
    advance(3601);
    expect(await lookupAccessToken(pair.accessToken)).toBeNull();
  });
});

describe('rotateRefreshToken', () => {
  it('issues a new working pair', async () => {
    const { pair } = await issueTokens();
    const next = await rotateRefreshToken(pair.refreshToken, 'client-1');
    expect(next.accessToken).not.toBe(pair.accessToken);
    expect(next.refreshToken).not.toBe(pair.refreshToken);
    expect(await lookupAccessToken(next.accessToken)).toMatchObject({ uid: 'user-1' });
    const again = await rotateRefreshToken(next.refreshToken, 'client-1');
    expect(await lookupAccessToken(again.accessToken)).not.toBeNull();
  });

  it('updates lastUsedAt on the connection', async () => {
    const { pair } = await issueTokens();
    advance(100);
    await rotateRefreshToken(pair.refreshToken, 'client-1');
    const [connection] = await listConnections('user-1');
    expect(connection.lastUsedAt?.getTime()).toBe(Date.now());
    expect(connection.createdAt.getTime()).toBe(Date.now() - 100_000);
  });

  it('gives the new refresh token a fresh 90-day life', async () => {
    const { pair } = await issueTokens();
    advance(80 * 86400);
    const next = await rotateRefreshToken(pair.refreshToken, 'client-1');
    advance(80 * 86400);
    await expect(rotateRefreshToken(next.refreshToken, 'client-1')).resolves.toBeDefined();
  });

  it('revokes the connection when an old refresh token is reused', async () => {
    const { pair } = await issueTokens();
    const next = await rotateRefreshToken(pair.refreshToken, 'client-1');
    await rejects(rotateRefreshToken(pair.refreshToken, 'client-1'), 'invalid_grant');
    expect(await lookupAccessToken(next.accessToken)).toBeNull();
    expect(await listConnections('user-1')).toHaveLength(0);
    await rejects(rotateRefreshToken(next.refreshToken, 'client-1'), 'invalid_grant');
  });

  it('rejects unknown, expired and wrong-client tokens', async () => {
    const { pair } = await issueTokens();
    await rejects(rotateRefreshToken('nope', 'client-1'), 'invalid_grant');
    await rejects(rotateRefreshToken(pair.refreshToken, 'other'), 'invalid_grant');
    expect(await lookupAccessToken(pair.accessToken)).not.toBeNull();
    advance(7776001);
    await rejects(rotateRefreshToken(pair.refreshToken, 'client-1'), 'invalid_grant');
  });

  it('rejects a token of a revoked connection', async () => {
    const { pair } = await issueTokens();
    const [connection] = await listConnections('user-1');
    await revokeConnection(connection.id);
    await rejects(rotateRefreshToken(pair.refreshToken, 'client-1'), 'invalid_grant');
  });
});

describe('revokeConnection', () => {
  it('revokes the connection and deletes its tokens', async () => {
    const { pair } = await issueTokens();
    const [connection] = await listConnections('user-1');
    await revokeConnection(connection.id, 'user-1');
    expect(await lookupAccessToken(pair.accessToken)).toBeNull();
    expect(await listConnections('user-1')).toHaveLength(0);
    expect(db.table('mcpAccessTokens').size).toBe(0);
    expect(db.table('mcpRefreshTokens').size).toBe(0);
  });

  it('throws not_found and changes nothing for a wrong uid or unknown id', async () => {
    const { pair } = await issueTokens();
    const [connection] = await listConnections('user-1');
    await rejects(revokeConnection(connection.id, 'user-2'), 'not_found');
    await rejects(revokeConnection('missing', 'user-1'), 'not_found');
    expect(await lookupAccessToken(pair.accessToken)).not.toBeNull();
    expect(await listConnections('user-1')).toHaveLength(1);
  });
});

describe('revokeByToken', () => {
  it('revokes by access token', async () => {
    const { pair } = await issueTokens();
    await revokeByToken(pair.accessToken);
    expect(await lookupAccessToken(pair.accessToken)).toBeNull();
  });

  it('revokes by refresh token', async () => {
    const { pair } = await issueTokens();
    await revokeByToken(pair.refreshToken);
    expect(await lookupAccessToken(pair.accessToken)).toBeNull();
    expect(await listConnections('user-1')).toHaveLength(0);
  });

  it('does nothing when the token belongs to another client', async () => {
    const { pair } = await issueTokens();
    await revokeByToken(pair.accessToken, 'other-client');
    expect(await lookupAccessToken(pair.accessToken)).not.toBeNull();
    await revokeByToken(pair.accessToken, request.clientId);
    expect(await lookupAccessToken(pair.accessToken)).toBeNull();
  });

  it('ignores an unknown token', async () => {
    await expect(revokeByToken('nope')).resolves.toBeUndefined();
  });
});

describe('listConnections', () => {
  it('excludes revoked connections, other users, and orders newest first', async () => {
    await issueTokens();
    advance(10);
    await issueTokens();
    advance(10);
    await issueTokens('user-2');
    const connections = await listConnections('user-1');
    expect(connections).toHaveLength(2);
    expect(connections[0].createdAt.getTime()).toBeGreaterThan(connections[1].createdAt.getTime());
    await revokeConnection(connections[0].id);
    const remaining = await listConnections('user-1');
    expect(remaining.map((c) => c.id)).toEqual([connections[1].id]);
  });
});

describe('storage', () => {
  it('holds no raw token or code', async () => {
    const { code, pair } = await issueTokens();
    await rotateRefreshToken(pair.refreshToken, 'client-1');
    const secrets = new Set([code, pair.accessToken, pair.refreshToken]);
    const leaks: string[] = [];
    const visit = (value: unknown, where: string) => {
      if (typeof value === 'string' && secrets.has(value)) leaks.push(where);
    };
    for (const [name, table] of db.collections) {
      for (const [id, data] of table) {
        visit(id, `${name}/${id}`);
        for (const [field, value] of Object.entries(data)) visit(value, `${name}/${id}.${field}`);
      }
    }
    expect(leaks).toEqual([]);
    expect(db.table('mcpAuthCodes').size).toBe(0);
    expect(db.table('mcpAccessTokens').size).toBe(2);
  });
});

describe('OAuthError', () => {
  it('carries a code and description', () => {
    const error = new OAuthError('invalid_grant', 'bad');
    expect(error).toMatchObject({ code: 'invalid_grant', message: 'bad', name: 'OAuthError' });
  });
});

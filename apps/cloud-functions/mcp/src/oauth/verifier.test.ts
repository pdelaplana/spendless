import { OAuthError, OAuthErrorCode } from '@modelcontextprotocol/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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

process.env.MCP_PUBLIC_URL = 'https://mcp.example.com';
process.env.APP_URL = 'https://app.example.com';

import {
  createAuthCode,
  createPendingRequest,
  exchangeAuthCode,
  revokeConnection,
} from './store.js';
import { verifyAccessToken } from './verifier.js';

const PKCE_VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const PKCE_CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const REDIRECT = 'https://client.example.com/cb';

async function issueToken() {
  const requestId = await createPendingRequest({
    clientId: 'client-1',
    clientName: 'Example',
    redirectUri: REDIRECT,
    codeChallenge: PKCE_CHALLENGE,
  });
  const { code } = await createAuthCode(requestId, 'user-1');
  return exchangeAuthCode(code, 'client-1', REDIRECT, PKCE_VERIFIER);
}

beforeEach(() => {
  fake.current = new FakeFirestore();
});

describe('verifyAccessToken', () => {
  it('returns auth info for a valid token', async () => {
    const pair = await issueToken();
    const info = await verifyAccessToken(pair.accessToken);
    expect(info).toMatchObject({
      token: pair.accessToken,
      clientId: 'client-1',
      scopes: ['spendless'],
      extra: { uid: 'user-1' },
    });
    expect(info.resource?.href).toBe('https://mcp.example.com/mcp');
    expect(typeof info.expiresAt).toBe('number');
    expect(typeof info.extra?.connectionId).toBe('string');
  });

  it('throws the SDK invalid_token error for an unknown token', async () => {
    const error = await verifyAccessToken('nope').catch((e) => e);
    expect(error).toBeInstanceOf(OAuthError);
    expect(error.code).toBe(OAuthErrorCode.InvalidToken);
  });

  it('throws for a revoked connection', async () => {
    const pair = await issueToken();
    const info = await verifyAccessToken(pair.accessToken);
    await revokeConnection(info.extra?.connectionId as string);
    await expect(verifyAccessToken(pair.accessToken)).rejects.toMatchObject({
      code: OAuthErrorCode.InvalidToken,
    });
  });
});

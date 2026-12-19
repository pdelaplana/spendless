import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFirestore } from './testing/fakeFirestore.js';

const { fake, getUser } = vi.hoisted(() => ({
  fake: { current: undefined as unknown },
  getUser: vi.fn(),
}));

vi.mock('./firebase.js', () => ({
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

vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({ getUser }) }));

process.env.MCP_PUBLIC_URL = 'https://mcp.example.com';
process.env.APP_URL = 'https://app.example.com';

import { createApp } from './app.js';
import {
  createAuthCode,
  createPendingRequest,
  exchangeAuthCode,
  revokeConnection,
} from './oauth/store.js';
import { verifyAccessToken } from './oauth/verifier.js';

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
  return (await exchangeAuthCode(code, 'client-1', REDIRECT, PKCE_VERIFIER)).accessToken;
}

const rpc = (token: string | undefined, body: unknown) => {
  const req = request(createApp())
    .post('/mcp')
    .set('Accept', 'application/json, text/event-stream')
    .set('Content-Type', 'application/json');
  if (token) {
    req.set('Authorization', `Bearer ${token}`);
  }
  return req
    .buffer(true)
    .parse((res, done) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => done(null, data));
    })
    .send(body as object);
};

const payload = (text: string) => {
  const line = text.split('\n').find((l) => l.startsWith('data:'));
  return JSON.parse(line ? line.slice(5) : text);
};

const listTools = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };

beforeEach(() => {
  fake.current = new FakeFirestore();
  getUser.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('POST /mcp authentication', () => {
  it('rejects a request with no token and points at the resource metadata', async () => {
    const res = await rpc(undefined, listTools);
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toContain(
      'resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"',
    );
  });

  it('rejects an unknown token', async () => {
    const res = await rpc('bogus', listTools);
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toContain('invalid_token');
  });

  it('rejects a token of a revoked connection', async () => {
    const token = await issueToken();
    const info = await verifyAccessToken(token);
    await revokeConnection(info.extra?.connectionId as string);
    const res = await rpc(token, listTools);
    expect(res.status).toBe(401);
  });

  it('rejects an expired access token', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const token = await issueToken();
    vi.setSystemTime(Date.now() + 3601 * 1000);
    const res = await rpc(token, listTools);
    expect(res.status).toBe(401);
  });

  it('rejects a token whose resource does not match', async () => {
    const token = await issueToken();
    vi.resetModules();
    vi.doMock('./oauth/verifier.js', () => ({
      verifyAccessToken: async () => ({
        ...(await verifyAccessToken(token)),
        resource: new URL('https://other.example.com/mcp'),
      }),
    }));
    const { createApp: createMismatchedApp } = await import('./app.js');
    vi.doUnmock('./oauth/verifier.js');
    const res = await request(createMismatchedApp())
      .post('/mcp')
      .set('Accept', 'application/json, text/event-stream')
      .set('Authorization', `Bearer ${token}`)
      .send(listTools);
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toContain('Bearer');
  });
});

describe('POST /mcp with a valid token', () => {
  it('lists the whoami tool', async () => {
    const token = await issueToken();
    const res = await rpc(token, listTools);
    expect(res.status).toBe(200);
    const names = payload(res.body).result.tools.map((t: { name: string }) => t.name);
    expect(names).toContain('whoami');
  });

  it('calls whoami and returns the display name', async () => {
    getUser.mockResolvedValue({ displayName: 'Pat', email: 'pat@example.com' });
    const token = await issueToken();
    const res = await rpc(token, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'whoami', arguments: {} },
    });
    expect(getUser).toHaveBeenCalledWith('user-1');
    expect(payload(res.body).result.content[0].text).toBe('Pat');
  });

  it('falls back to the email, then to a generic name', async () => {
    const token = await issueToken();
    const call = (id: number) =>
      rpc(token, {
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name: 'whoami', arguments: {} },
      });
    getUser.mockResolvedValueOnce({ email: 'pat@example.com' });
    expect(payload((await call(3)).body).result.content[0].text).toBe('pat@example.com');
    getUser.mockResolvedValueOnce({});
    expect(payload((await call(4)).body).result.content[0].text).toBe('Spendless user');
  });
});

describe('discovery metadata', () => {
  it('names MCP_PUBLIC_URL as the authorization server', async () => {
    const res = await request(createApp()).get('/.well-known/oauth-protected-resource/mcp');
    expect(res.status).toBe(200);
    expect(res.body.resource).toBe('https://mcp.example.com/mcp');
    expect(res.body.authorization_servers).toEqual(['https://mcp.example.com']);
    expect(res.body.scopes_supported).toEqual(['spendless']);
  });

  it('keeps the OAuth router authorization server metadata', async () => {
    const res = await request(createApp()).get('/.well-known/oauth-authorization-server');
    expect(res.status).toBe(200);
    expect(res.body.client_id_metadata_document_supported).toBe(true);
  });
});

describe('proxy trust', () => {
  beforeEach(() => {
    vi.stubEnv('TRUST_PROXY_HOPS', '2');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const ipOf = async (forwardedFor: string) => {
    const app = createApp();
    const probe = express.Router();
    probe.get('/probe-ip', (req, res) => {
      res.json({ ip: req.ip });
    });
    app.use(probe);
    const res = await request(app).get('/probe-ip').set('X-Forwarded-For', forwardedFor);
    return res.body.ip;
  };

  it('takes the address two hops from the right', async () => {
    expect(await ipOf('6.6.6.6, 1.2.3.4, 10.0.0.1')).toBe('1.2.3.4');
  });

  it('reads the hop count from TRUST_PROXY_HOPS', async () => {
    vi.stubEnv('TRUST_PROXY_HOPS', '1');
    expect(await ipOf('6.6.6.6, 1.2.3.4, 10.0.0.1')).toBe('10.0.0.1');
  });

  it('ignores attacker-controlled entries on the left', async () => {
    expect(await ipOf('7.7.7.7, 1.2.3.4, 10.0.0.1')).toBe('1.2.3.4');
  });
});

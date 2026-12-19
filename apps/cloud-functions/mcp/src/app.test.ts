import { createRequire } from 'node:module';
import express from 'express';
import { Timestamp } from 'firebase-admin/firestore';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFirestore } from './testing/fakeFirestore.js';

const { fake } = vi.hoisted(() => ({ fake: { current: undefined as unknown } }));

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

process.env.MCP_PUBLIC_URL = 'https://mcp.example.com';
process.env.APP_URL = 'https://app.example.com';

import { createApp } from './app.js';
import { sha256 } from './oauth/crypto.js';
import {
  createAuthCode,
  createPendingRequest,
  exchangeAuthCode,
  revokeConnection,
} from './oauth/store.js';
import { verifyAccessToken } from './oauth/verifier.js';
import { SERVER_INSTRUCTIONS } from './tools/instructions.js';

const PKCE_VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const PKCE_CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const REDIRECT = 'https://client.example.com/cb';

async function issueToken(uid = 'user-1') {
  const requestId = await createPendingRequest({
    clientId: 'client-1',
    clientName: 'Example',
    redirectUri: REDIRECT,
    codeChallenge: PKCE_CHALLENGE,
  });
  const { code } = await createAuthCode(requestId, uid);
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
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('SDK Express adapter', () => {
  it('loads Express 5, as a production install does', () => {
    const adapterEntry = createRequire(import.meta.url).resolve('@modelcontextprotocol/express');
    const { version } = createRequire(adapterEntry)('express/package.json') as { version: string };
    expect(version).toMatch(/^5\./);
  });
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

const callTool = (token: string, name: string, args: unknown) =>
  rpc(token, {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name, arguments: args },
  });

const SIX_TOOLS: Array<[string, unknown]> = [
  ['get_progress', {}],
  ['list_expenses', {}],
  ['list_tags', {}],
  ['add_expense', { amount: 5, description: 'Lunch', category: 'want' }],
  ['add_expenses', { expenses: [{ amount: 5, description: 'Lunch', category: 'want' }] }],
  ['update_expense', { expenseId: 'e1', amount: 6 }],
];

const RATE_MESSAGE = 'Too many requests. Try again later.';

const fillBucket = (uid: string, count: number) =>
  (fake.current as FakeFirestore).table('mcpRateLimits').set(`tools:${sha256(uid)}`, {
    count,
    windowStart: Timestamp.now(),
    expiresAt: Timestamp.fromMillis(Date.now() + 3600 * 1000),
  });

describe('POST /mcp with a valid token', () => {
  it('lists exactly the six tools, with no whoami and nothing that deletes', async () => {
    const token = await issueToken();
    const res = await rpc(token, listTools);
    expect(res.status).toBe(200);
    const names = payload(res.body).result.tools.map((t: { name: string }) => t.name);
    expect([...names].sort()).toEqual(
      [
        'add_expense',
        'add_expenses',
        'get_progress',
        'list_expenses',
        'list_tags',
        'update_expense',
      ].sort(),
    );
    expect(names.some((name: string) => name.includes('delete'))).toBe(false);
  });

  it('carries the server instructions in the initialize result', async () => {
    const token = await issueToken();
    const res = await rpc(token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test', version: '1' },
      },
    });
    expect(res.status).toBe(200);
    expect(payload(res.body).result.instructions).toBe(SERVER_INSTRUCTIONS);
  });

  it('calls a real tool through the app', async () => {
    const token = await issueToken();
    const res = await callTool(token, 'list_tags', {});
    expect(res.status).toBe(200);
    expect(payload(res.body).result).toEqual({
      content: [{ type: 'text', text: 'Finish setup in the Spendless app first.' }],
      isError: true,
    });
  });
});

describe('tool rate limit', () => {
  it.each(SIX_TOOLS)('%s returns the rate message and touches no user data', async (name, args) => {
    const token = await issueToken();
    fillBucket('user-1', 120);
    const db = fake.current as FakeFirestore;
    const names: string[] = [];
    const collection = db.collection.bind(db);
    db.collection = (collectionName: string) => {
      names.push(collectionName);
      return collection(collectionName);
    };
    const before = JSON.stringify(db.table('mcpRateLimits'), [...db.table('mcpRateLimits')]);

    const res = await callTool(token, name, args);

    expect(payload(res.body).result).toEqual({
      content: [{ type: 'text', text: RATE_MESSAGE }],
      isError: true,
    });
    expect(names.filter((n) => n.startsWith('accounts'))).toEqual([]);
    expect(JSON.stringify(db.table('mcpRateLimits'), [...db.table('mcpRateLimits')])).toBe(before);
    expect([...db.collections.keys()].some((n) => n.startsWith('accounts'))).toBe(false);
  });

  it('refuses the 121st call in an hour and allows the 120th', async () => {
    const token = await issueToken();
    fillBucket('user-1', 119);
    const allowed = await callTool(token, 'list_tags', {});
    expect(payload(allowed.body).result.content[0].text).toBe(
      'Finish setup in the Spendless app first.',
    );
    const refused = await callTool(token, 'list_tags', {});
    expect(payload(refused.body).result.content[0].text).toBe(RATE_MESSAGE);
  });

  it('does not limit a second user because of the bucket of the first', async () => {
    const first = await issueToken('user-1');
    const second = await issueToken('user-2');
    fillBucket('user-1', 120);
    const refused = await callTool(first, 'list_tags', {});
    expect(payload(refused.body).result.content[0].text).toBe(RATE_MESSAGE);
    const other = await callTool(second, 'list_tags', {});
    expect(payload(other.body).result.content[0].text).toBe(
      'Finish setup in the Spendless app first.',
    );
  });

  it('keys the bucket on a hash, never on the raw user id', async () => {
    const token = await issueToken('user-secret-uid');
    await callTool(token, 'list_tags', {});
    const keys = [...(fake.current as FakeFirestore).table('mcpRateLimits').keys()];
    expect(keys).toEqual([`tools:${sha256('user-secret-uid')}`]);
    expect(keys[0]).not.toContain('user-secret-uid');
  });

  it('fails closed when the limiter throws', async () => {
    const token = await issueToken();
    const db = fake.current as FakeFirestore;
    db.runTransaction = () => Promise.reject(new Error('firestore down'));
    const res = await callTool(token, 'list_tags', {});
    expect(payload(res.body).result).toEqual({
      content: [{ type: 'text', text: 'Something went wrong. Try again later.' }],
      isError: true,
    });
  });
});

describe('add_expenses through the app', () => {
  const LINE_FIELDS = [
    'amount',
    'description',
    'category',
    'date',
    'wallet',
    'notes',
    'tags',
    'mood',
    'moodContexts',
    'satisfactionRating',
    'necessityRating',
  ];

  const seedAccount = () => {
    const db = fake.current as FakeFirestore;
    db.table('accounts').set('user-1', { onboardingCompleted: true, currency: 'EUR' });
    db.table('accounts/user-1/periods').set('p1', {
      name: 'P',
      startAt: Timestamp.fromMillis(Date.now() - 5 * 86_400_000),
      endAt: Timestamp.fromMillis(Date.now() + 25 * 86_400_000),
      closedAt: null,
    });
    db.table('accounts/user-1/periods/p1/wallets').set('w1', {
      name: 'Default Wallet',
      isDefault: true,
      spendingLimit: 0,
      currentBalance: 0,
    });
    return db;
  };

  it('publishes the line fields in the listed input schema', async () => {
    const token = await issueToken();
    const res = await rpc(token, listTools);
    const tool = payload(res.body).result.tools.find(
      (t: { name: string }) => t.name === 'add_expenses',
    );
    const items = tool.inputSchema.properties.expenses.items;
    expect(Object.keys(items.properties)).toEqual(LINE_FIELDS);
    expect(items.properties.category.enum).toContain('need');
    expect(items.required).toBeUndefined();
  });

  it('skips a line with an unknown field and saves the others without refusing the call', async () => {
    const db = seedAccount();
    const token = await issueToken();
    const date = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
    const line = { amount: 5, description: 'Lunch', category: 'want', date };
    const res = await callTool(token, 'add_expenses', {
      expenses: [{ ...line, walletName: 'Fun' }, line, { ...line, amount: 'five' }],
    });
    const result = payload(res.body).result;
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent.skipped).toEqual([
      { index: 0, reason: 'Unknown field: walletName.' },
      { index: 2, reason: expect.stringMatching(/^amount: /) },
    ]);
    expect(result.structuredContent.saved).toHaveLength(1);
    expect(db.table('accounts/user-1/spending').size).toBe(1);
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

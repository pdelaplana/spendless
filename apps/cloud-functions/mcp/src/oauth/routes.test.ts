import { createHash } from 'node:crypto';
import * as Sentry from '@sentry/node';
import express from 'express';
import { Timestamp } from 'firebase-admin/firestore';
import request from 'supertest';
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

vi.mock('./store.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./store.js')>();
  return { ...actual, exchangeAuthCode: vi.fn(actual.exchangeAuthCode) };
});

vi.mock('./clients.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./clients.js')>();
  return {
    parseRegistration: actual.parseRegistration,
    registerClient: vi.fn(),
    resolveClient: vi.fn(),
  };
});

vi.mock('./cimd.js', () => ({ fetchClientMetadata: vi.fn() }));

process.env.MCP_PUBLIC_URL = 'https://mcp.example.com';
process.env.APP_URL = 'https://app.example.com';

import { fetchClientMetadata } from './cimd.js';
import { registerClient, resolveClient } from './clients.js';
import { sha256 } from './crypto.js';
import { oauthRouter } from './routes.js';
import { createAuthCode, exchangeAuthCode, lookupAccessToken } from './store.js';

const actualClients = await vi.importActual<typeof import('./clients.js')>('./clients.js');

const redirectUri = 'https://client.example.com/cb';
const client = { clientId: 'client-1', clientName: 'Example', redirectUris: [redirectUri] };
const verifier = 'v'.repeat(50);
const challenge = createHash('sha256').update(verifier).digest('base64url');
const resource = 'https://mcp.example.com/mcp';

const validQuery = {
  response_type: 'code',
  client_id: client.clientId,
  redirect_uri: redirectUri,
  code_challenge: challenge,
  code_challenge_method: 'S256',
  resource,
  state: 'abc',
};

const app = express();
app.use(oauthRouter());

const proxied = express();
proxied.set('trust proxy', true);
proxied.use(oauthRouter());

const fromAddress = (i: number) => `10.0.${Math.floor(i / 250)}.${(i % 250) + 1}`;

const fullBucket = (key: string, count: number) => {
  const now = Date.now();
  db.table('mcpRateLimits').set(key, {
    count,
    windowStart: Timestamp.fromMillis(now),
    expiresAt: Timestamp.fromMillis(now + 3_600_000),
  });
};

const authorize = (query: Record<string, string | undefined>) =>
  request(app)
    .get('/oauth/authorize')
    .query(Object.fromEntries(Object.entries(query).filter(([, v]) => v !== undefined)));

const token = (body: Record<string, string>) =>
  request(app).post('/oauth/token').type('form').send(body);

let db: FakeFirestore;

beforeEach(() => {
  vi.mocked(Sentry.captureException).mockClear();
  db = new FakeFirestore();
  fake.current = db;
  vi.mocked(resolveClient).mockReset().mockResolvedValue(client);
  vi.mocked(registerClient).mockReset().mockResolvedValue(client);
});

describe('metadata', () => {
  it('advertises the endpoints and capabilities', async () => {
    const res = await request(app).get('/.well-known/oauth-authorization-server');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      issuer: 'https://mcp.example.com',
      authorization_endpoint: 'https://mcp.example.com/oauth/authorize',
      token_endpoint: 'https://mcp.example.com/oauth/token',
      registration_endpoint: 'https://mcp.example.com/oauth/register',
      revocation_endpoint: 'https://mcp.example.com/oauth/revoke',
      client_id_metadata_document_supported: true,
      code_challenge_methods_supported: ['S256'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      response_types_supported: ['code'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['spendless'],
      authorization_response_iss_parameter_supported: true,
      logo_uri: 'https://mcp.example.com/icon-512.png',
    });
  });
});

describe('POST /oauth/register', () => {
  it('returns 201 with the registered client', async () => {
    const res = await request(app)
      .post('/oauth/register')
      .send({ redirect_uris: [redirectUri] });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      client_id: 'client-1',
      client_name: 'Example',
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    });
  });

  it('returns 400 invalid_client_metadata for bad input', async () => {
    const res = await request(app).post('/oauth/register').send({});
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_client_metadata');
    expect(typeof res.body.error_description).toBe('string');
  });

  it('returns a bare 500 for unexpected registration failures', async () => {
    vi.mocked(registerClient).mockRejectedValue(new Error('firestore: projects/x/secret'));
    const res = await request(app)
      .post('/oauth/register')
      .send({ redirect_uris: [redirectUri] });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'server_error' });
    expect(res.text).not.toContain('secret');
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
  });

  it('applies a global cap regardless of client address', async () => {
    const now = Date.now();
    db.table('mcpRateLimits').set('register:all', {
      count: 200,
      windowStart: Timestamp.fromMillis(now),
      expiresAt: Timestamp.fromMillis(now + 3_600_000),
    });
    const res = await request(app)
      .post('/oauth/register')
      .send({ redirect_uris: [redirectUri] });
    expect(res.status).toBe(429);
    expect(res.body).toEqual({ error: 'too_many_requests' });
    expect(registerClient).not.toHaveBeenCalled();
  });

  it('does not spend the global budget on invalid registrations from many addresses', async () => {
    for (let i = 0; i < 200; i++) {
      const res = await request(proxied)
        .post('/oauth/register')
        .set('X-Forwarded-For', fromAddress(i))
        .send({ redirect_uris: ['http://evil.example.com/cb'] });
      expect(res.status).toBe(400);
    }
    expect(db.table('mcpRateLimits').has('register:all')).toBe(false);
    const res = await request(proxied)
      .post('/oauth/register')
      .set('X-Forwarded-For', fromAddress(999))
      .send({ redirect_uris: [redirectUri] });
    expect(res.status).toBe(201);
    expect(db.table('mcpRateLimits').get('register:all')?.count).toBe(1);
  });

  it('stops spending the global budget once an address is blocked', async () => {
    for (let i = 0; i < 25; i++) {
      const res = await request(app)
        .post('/oauth/register')
        .send({ redirect_uris: [redirectUri] });
      expect(res.status).toBe(i < 20 ? 201 : 429);
    }
    expect(db.table('mcpRateLimits').get('register:all')?.count).toBe(20);
  });

  it('returns 400 for malformed JSON', async () => {
    const res = await request(app).post('/oauth/register').type('json').send('{not json');
    expect(res.status).toBe(400);
  });

  it('limits to 20 calls per hour per IP', async () => {
    for (let i = 0; i < 20; i++) {
      const res = await request(app)
        .post('/oauth/register')
        .send({ redirect_uris: [redirectUri] });
      expect(res.status).toBe(201);
    }
    const res = await request(app)
      .post('/oauth/register')
      .send({ redirect_uris: [redirectUri] });
    expect(res.status).toBe(429);
    expect(res.body).toEqual({ error: 'too_many_requests' });
  });
});

describe('GET /oauth/authorize', () => {
  it('redirects a valid request to the app with a request ID', async () => {
    const res = await authorize(validQuery);
    expect(res.status).toBe(302);
    const location = new URL(res.headers.location);
    expect(`${location.origin}${location.pathname}`).toBe(
      'https://app.example.com/connect/authorize',
    );
    expect(location.searchParams.get('request')).toBeTruthy();
  });

  it('accepts scope=spendless and omitted state', async () => {
    const res = await authorize({ ...validQuery, scope: 'spendless', state: undefined });
    expect(res.status).toBe(302);
    expect(res.headers.location).toContain('https://app.example.com/connect/authorize?request=');
  });

  it('shows a 400 page and no redirect for an unknown client', async () => {
    vi.mocked(resolveClient).mockResolvedValue(null);
    const res = await authorize(validQuery);
    expect(res.status).toBe(400);
    expect(res.headers.location).toBeUndefined();
    expect(res.type).toBe('text/html');
  });

  it('shows the 400 page when resolveClient throws', async () => {
    vi.mocked(resolveClient).mockRejectedValue(new Error('fetch failed'));
    const res = await authorize(validQuery);
    expect(res.status).toBe(400);
    expect(res.headers.location).toBeUndefined();
  });

  it('shows the 400 page for an unregistered redirect_uri', async () => {
    const res = await authorize({ ...validQuery, redirect_uri: 'https://evil.example.com/cb' });
    expect(res.status).toBe(400);
    expect(res.headers.location).toBeUndefined();
  });

  it('requires an exact redirect_uri match', async () => {
    const res = await authorize({ ...validQuery, redirect_uri: `${redirectUri}/` });
    expect(res.status).toBe(400);
    expect(res.headers.location).toBeUndefined();
  });

  it('shows the 400 page without client_id or redirect_uri', async () => {
    expect((await authorize({ ...validQuery, client_id: undefined })).status).toBe(400);
    expect((await authorize({ ...validQuery, redirect_uri: undefined })).status).toBe(400);
  });

  it('does not reflect request input in the 400 page', async () => {
    vi.mocked(resolveClient).mockResolvedValue(null);
    const res = await authorize({ ...validQuery, client_id: '<script>alert(1)</script>' });
    expect(res.text).not.toContain('script');
    expect(res.text).not.toContain('alert');
  });

  const errorRedirect = (res: request.Response) => {
    expect(res.status).toBe(302);
    const location = new URL(res.headers.location);
    expect(`${location.origin}${location.pathname}`).toBe(redirectUri);
    return location.searchParams;
  };

  it.each([
    ['missing code_challenge', { code_challenge: undefined }],
    ['malformed code_challenge', { code_challenge: 'short' }],
    ['plain method', { code_challenge_method: 'plain' }],
    ['missing method', { code_challenge_method: undefined }],
    ['wrong resource', { resource: 'https://mcp.example.com/other' }],
    ['missing resource', { resource: undefined }],
    ['wrong response_type', { response_type: 'token' }],
    ['missing response_type', { response_type: undefined }],
    ['wrong scope', { scope: 'spendless admin' }],
    ['a redirect_uri that is not an address', { redirect_uri: 'not an address' }],
  ])('shows the 400 page without resolving the client for %s', async (_name, override) => {
    const res = await authorize({ ...validQuery, ...override });
    expect(res.status).toBe(400);
    expect(res.type).toBe('text/html');
    expect(res.headers.location).toBeUndefined();
    expect(resolveClient).not.toHaveBeenCalled();
  });

  it('rejects an overlong state without echoing it', async () => {
    const params = errorRedirect(await authorize({ ...validQuery, state: 's'.repeat(4097) }));
    expect(params.get('error')).toBe('invalid_request');
    expect(params.has('state')).toBe(false);
  });

  it('keeps a state of 4096 characters', async () => {
    const state = 's'.repeat(4096);
    const res = await authorize({ ...validQuery, state });
    expect(res.headers.location).toContain('https://app.example.com/connect/authorize?request=');
    const [stored] = [...db.table('mcpAuthRequests').values()];
    expect(stored).toHaveProperty('state', state);
  });

  it('treats an empty state as no state', async () => {
    const res = await authorize({ ...validQuery, state: '' });
    expect(res.headers.location).toContain('https://app.example.com/connect/authorize?request=');
    const [stored] = [...db.table('mcpAuthRequests').values()];
    expect(stored).not.toHaveProperty('state');
  });

  it('keeps an existing query string on the redirect address in error redirects', async () => {
    const withQuery = 'https://client.example.com/cb?x=1';
    vi.mocked(resolveClient).mockResolvedValue({ ...client, redirectUris: [withQuery] });
    const res = await authorize({
      ...validQuery,
      redirect_uri: withQuery,
      state: 's'.repeat(4097),
    });
    expect(res.status).toBe(302);
    const location = new URL(res.headers.location);
    expect(location.searchParams.get('x')).toBe('1');
    expect(location.searchParams.get('error')).toBe('invalid_request');
  });

  it('does not resolve the client when redirect_uri is missing', async () => {
    const res = await authorize({ ...validQuery, redirect_uri: undefined });
    expect(res.status).toBe(400);
    expect(resolveClient).not.toHaveBeenCalled();
  });

  it('adds iss to the error redirect', async () => {
    const params = errorRedirect(await authorize({ ...validQuery, state: 's'.repeat(4097) }));
    expect(params.get('iss')).toBe('https://mcp.example.com');
  });

  it('does not spend the global budget on invalid requests from many addresses', async () => {
    for (let i = 0; i < 1000; i++) {
      const res = await request(proxied)
        .get('/oauth/authorize')
        .set('X-Forwarded-For', fromAddress(i))
        .query({ ...validQuery, code_challenge: 'short' });
      expect(res.status).toBe(400);
    }
    expect(db.table('mcpRateLimits').has('authorize:all')).toBe(false);
    const res = await request(proxied)
      .get('/oauth/authorize')
      .set('X-Forwarded-For', fromAddress(1999))
      .query(validQuery);
    expect(res.status).toBe(302);
    expect(res.headers.location).toContain('https://app.example.com/connect/authorize?request=');
    expect(db.table('mcpRateLimits').get('authorize:all')?.count).toBe(1);
  }, 60_000);

  it('refuses a valid request past the global cap and stores nothing', async () => {
    fullBucket('authorize:all', 1000);
    const res = await authorize(validQuery);
    expect(res.status).toBe(429);
    expect(res.type).toBe('text/html');
    expect(res.headers.location).toBeUndefined();
    expect(db.table('mcpAuthRequests').size).toBe(0);
  });

  it('limits to 30 calls per hour per IP with a 429 page', async () => {
    for (let i = 0; i < 30; i++) {
      expect((await authorize(validQuery)).status).toBe(302);
    }
    const res = await authorize(validQuery);
    expect(res.status).toBe(429);
    expect(res.type).toBe('text/html');
  });
});

describe('client metadata fetches', () => {
  const metadataUrl = (i: number) => `https://client${i}.example.com/metadata.json`;
  let fetches: number;

  beforeEach(() => {
    fetches = 0;
    vi.mocked(resolveClient).mockReset().mockImplementation(actualClients.resolveClient);
    vi.mocked(fetchClientMetadata)
      .mockReset()
      .mockImplementation(async (url, beforeFetch) => {
        await beforeFetch?.();
        fetches += 1;
        return { clientId: url, clientName: 'Example', redirectUris: [redirectUri] };
      });
  });

  it('fetches nothing for a URL client_id with a bad response_type', async () => {
    const res = await authorize({
      ...validQuery,
      client_id: metadataUrl(1),
      response_type: 'token',
    });
    expect(res.status).toBe(400);
    expect(fetchClientMetadata).not.toHaveBeenCalled();
    expect(db.table('mcpRateLimits').has('cimd:all')).toBe(false);
  });

  it('caps uncached metadata fetches at 300 per hour across addresses', async () => {
    for (let i = 0; i < 300; i++) {
      const res = await request(proxied)
        .get('/oauth/authorize')
        .set('X-Forwarded-For', fromAddress(i))
        .query({ ...validQuery, client_id: metadataUrl(i) });
      expect(res.status).toBe(302);
    }
    const res = await request(proxied)
      .get('/oauth/authorize')
      .set('X-Forwarded-For', fromAddress(300))
      .query({ ...validQuery, client_id: metadataUrl(300) });
    expect(res.status).toBe(429);
    expect(res.type).toBe('text/html');
    expect(fetches).toBe(300);
  }, 60_000);

  const urlQuery = (i: number) => ({ ...validQuery, client_id: metadataUrl(i) });

  const advanceHours = (hours: number) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + hours * 3_600_000);
  };

  afterEach(() => {
    vi.useRealTimers();
  });

  it('fetches a URL client one time and counts cimd:all one time for two requests', async () => {
    expect((await authorize(urlQuery(1))).status).toBe(302);
    expect((await authorize(urlQuery(1))).status).toBe(302);
    expect(fetches).toBe(1);
    expect(db.table('mcpRateLimits').get('cimd:all')?.count).toBe(1);
    expect(db.table('mcpClientMetadata').get(sha256(metadataUrl(1)))).toMatchObject({
      clientId: metadataUrl(1),
      clientName: 'Example',
      redirectUris: [redirectUri],
    });
  });

  it('fetches again after the cached copy expires', async () => {
    await authorize(urlQuery(1));
    advanceHours(1.01);
    expect((await authorize(urlQuery(1))).status).toBe(302);
    expect(fetches).toBe(2);
  });

  it('lets a cached URL client through authorize and token when cimd:all is used up', async () => {
    await authorize(urlQuery(1));
    fullBucket('cimd:all', 300);
    const redirect = await authorize(urlQuery(1));
    expect(redirect.status).toBe(302);
    const requestId = new URL(redirect.headers.location).searchParams.get('request') as string;
    const { code } = await createAuthCode(requestId, 'uid1');
    const exchanged = await token({
      grant_type: 'authorization_code',
      code,
      client_id: metadataUrl(1),
      redirect_uri: redirectUri,
      code_verifier: verifier,
    });
    expect(exchanged.status).toBe(200);
    const uncached = await authorize(urlQuery(2));
    expect(uncached.status).toBe(429);
    expect(fetches).toBe(1);
  });

  it('does not cache a failed fetch', async () => {
    vi.mocked(fetchClientMetadata).mockImplementationOnce(async (_url, beforeFetch) => {
      await beforeFetch?.();
      fetches += 1;
      throw new Error('fetch failed');
    });
    expect((await authorize(urlQuery(1))).status).toBe(400);
    expect(db.table('mcpClientMetadata').size).toBe(0);
    expect((await authorize(urlQuery(1))).status).toBe(302);
    expect(fetches).toBe(2);
  });

  it('picks up changed redirect addresses after the cached copy expires', async () => {
    const moved = 'https://client.example.com/new-cb';
    await authorize(urlQuery(1));
    vi.mocked(fetchClientMetadata).mockImplementation(async (url, beforeFetch) => {
      await beforeFetch?.();
      fetches += 1;
      return { clientId: url, clientName: 'Example', redirectUris: [moved] };
    });
    expect((await authorize({ ...urlQuery(1), redirect_uri: moved })).status).toBe(400);
    advanceHours(1.01);
    expect((await authorize({ ...urlQuery(1), redirect_uri: moved })).status).toBe(302);
    expect((await authorize(urlQuery(1))).status).toBe(400);
    expect(fetches).toBe(2);
  });
});

describe('POST /oauth/token', () => {
  it('runs the full flow: authorize, code exchange, refresh', async () => {
    const redirect = await authorize(validQuery);
    const requestId = new URL(redirect.headers.location).searchParams.get('request') as string;
    const { code } = await createAuthCode(requestId, 'uid1');

    const exchanged = await token({
      grant_type: 'authorization_code',
      code,
      client_id: client.clientId,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    });
    expect(exchanged.status).toBe(200);
    expect(exchanged.headers['cache-control']).toBe('no-store');
    expect(exchanged.headers.pragma).toBe('no-cache');
    expect(exchanged.body).toMatchObject({
      token_type: 'Bearer',
      expires_in: 3600,
      scope: 'spendless',
    });
    expect((await lookupAccessToken(exchanged.body.access_token))?.uid).toBe('uid1');

    const refreshed = await token({
      grant_type: 'refresh_token',
      refresh_token: exchanged.body.refresh_token,
      client_id: client.clientId,
    });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.access_token).not.toBe(exchanged.body.access_token);
    expect(refreshed.body.refresh_token).not.toBe(exchanged.body.refresh_token);
  });

  it('returns invalid_grant with 400 for an unknown code', async () => {
    const res = await token({
      grant_type: 'authorization_code',
      code: 'nope',
      client_id: client.clientId,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_grant');
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('returns invalid_grant for an unknown refresh token', async () => {
    const res = await token({
      grant_type: 'refresh_token',
      refresh_token: 'nope',
      client_id: client.clientId,
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_grant');
  });

  it('rejects an unknown grant type', async () => {
    const res = await token({ grant_type: 'password' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('unsupported_grant_type');
  });

  it('rejects a missing grant type and missing parameters', async () => {
    expect((await token({})).body.error).toBe('unsupported_grant_type');
    const res = await token({ grant_type: 'authorization_code', code: 'x' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_request');
    const refresh = await token({ grant_type: 'refresh_token', client_id: 'c' });
    expect(refresh.body.error).toBe('invalid_request');
  });

  it('rejects a code_verifier that is too short', async () => {
    const res = await token({
      grant_type: 'authorization_code',
      code: 'x',
      client_id: client.clientId,
      redirect_uri: redirectUri,
      code_verifier: 'short',
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_request');
  });

  it('returns a bare server_error for unexpected failures', async () => {
    vi.mocked(exchangeAuthCode).mockRejectedValueOnce(new Error('secret detail'));
    const res = await token({
      grant_type: 'authorization_code',
      code: 'x',
      client_id: client.clientId,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'server_error' });
    expect(res.text).not.toContain('secret');
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
  });

  it('limits to 120 calls per hour per IP', async () => {
    for (let i = 0; i < 120; i++) {
      expect((await token({ grant_type: 'password' })).status).toBe(400);
    }
    const res = await token({ grant_type: 'password' });
    expect(res.status).toBe(429);
    expect(res.body).toEqual({ error: 'too_many_requests' });
  });
});

describe('token and revoke have no global cap', () => {
  it('does not limit a token call when a token:all document is full', async () => {
    const now = Date.now();
    db.table('mcpRateLimits').set('token:all', {
      count: 5000,
      windowStart: Timestamp.fromMillis(now),
      expiresAt: Timestamp.fromMillis(now + 3_600_000),
    });
    const res = await token({ grant_type: 'password' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('unsupported_grant_type');
  });

  it('never creates token:all or revoke:all documents', async () => {
    await token({ grant_type: 'password' });
    await request(app).post('/oauth/revoke').type('form').send({});
    const keys = [...db.table('mcpRateLimits').keys()];
    expect(keys).toHaveLength(2);
    expect(keys.some((key) => key.endsWith(':all'))).toBe(false);
  });
});

describe('POST /oauth/revoke', () => {
  const issue = async () => {
    const requestId = new URL((await authorize(validQuery)).headers.location).searchParams.get(
      'request',
    ) as string;
    const { code } = await createAuthCode(requestId, 'uid1');
    const res = await token({
      grant_type: 'authorization_code',
      code,
      client_id: client.clientId,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    });
    return res.body as { access_token: string; refresh_token: string };
  };

  it('does not revoke when the client_id differs', async () => {
    const pair = await issue();
    const res = await request(app)
      .post('/oauth/revoke')
      .type('form')
      .send({ token: pair.access_token, client_id: 'other-client' });
    expect(res.status).toBe(200);
    expect(res.text).toBe('');
    expect(await lookupAccessToken(pair.access_token)).not.toBeNull();
  });

  it('does not revoke when client_id is missing', async () => {
    const pair = await issue();
    const res = await request(app)
      .post('/oauth/revoke')
      .type('form')
      .send({ token: pair.access_token });
    expect(res.status).toBe(200);
    expect(await lookupAccessToken(pair.access_token)).not.toBeNull();
  });

  it('revokes the connection for the owning client', async () => {
    const pair = await issue();
    const res = await request(app)
      .post('/oauth/revoke')
      .type('form')
      .send({ token: pair.refresh_token, client_id: client.clientId });
    expect(res.status).toBe(200);
    expect(res.text).toBe('');
    expect(await lookupAccessToken(pair.access_token)).toBeNull();
  });

  it('answers 200 for an unknown token', async () => {
    const res = await request(app)
      .post('/oauth/revoke')
      .type('form')
      .send({ token: 'nope', client_id: client.clientId });
    expect(res.status).toBe(200);
  });

  it('limits to 120 calls per hour per IP', async () => {
    for (let i = 0; i < 120; i++) {
      expect((await request(app).post('/oauth/revoke').type('form').send({})).status).toBe(200);
    }
    const res = await request(app).post('/oauth/revoke').type('form').send({});
    expect(res.status).toBe(429);
    expect(res.body).toEqual({ error: 'too_many_requests' });
  });
});

describe('no per-client buckets', () => {
  it('creates no :c: rate-limit document for token or revoke calls', async () => {
    await token({ grant_type: 'password', client_id: 'client-1' });
    await request(app).post('/oauth/revoke').type('form').send({ client_id: 'client-1' });
    const keys = [...db.table('mcpRateLimits').keys()];
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.filter((key) => key.includes(':c:'))).toEqual([]);
  });
});

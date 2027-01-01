import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { setMock, getMock, docMock, collectionMock } = vi.hoisted(() => {
  const setMock = vi.fn();
  const getMock = vi.fn();
  const docMock = vi.fn(() => ({ set: setMock, get: getMock }));
  const collectionMock = vi.fn(() => ({ doc: docMock }));
  return { setMock, getMock, docMock, collectionMock };
});

vi.mock('../firebase.js', () => ({ db: { collection: collectionMock } }));
vi.mock('./cimd.js', () => ({ fetchClientMetadata: vi.fn() }));

import { fetchClientMetadata } from './cimd.js';
import { ClientMetadataError } from './clientRules.js';
import { assertRedirectUris, registerClient, resolveClient } from './clients.js';
import { sha256 } from './crypto.js';

const fetchMetadataMock = vi.mocked(fetchClientMetadata);

beforeEach(() => {
  setMock.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('assertRedirectUris', () => {
  it.each([
    'https://app.example.com/callback',
    'http://localhost:8080/cb',
    'http://127.0.0.1/cb',
    'http://[::1]:3000/cb',
  ])('accepts %s', (uri) => {
    expect(() => assertRedirectUris([uri])).not.toThrow();
  });

  it.each([
    'http://app.example.com/callback',
    'http://localhost.evil.com/cb',
    'ftp://app.example.com/cb',
    'myapp://callback',
    'javascript:alert(1)',
    'not a url',
  ])('rejects %s', (uri) => {
    expect(() => assertRedirectUris([uri])).toThrow();
  });

  it('accepts 10 addresses and rejects 11', () => {
    const uri = 'https://app.example.com/cb';
    expect(() => assertRedirectUris(Array(10).fill(uri))).not.toThrow();
    expect(() => assertRedirectUris(Array(11).fill(uri))).toThrow(/too many/i);
    expect(() => assertRedirectUris(Array(11).fill(uri))).toThrow(ClientMetadataError);
  });

  it('accepts an address of 2048 characters and rejects 2049', () => {
    const base = 'https://app.example.com/';
    expect(() => assertRedirectUris([base + 'a'.repeat(2048 - base.length)])).not.toThrow();
    expect(() => assertRedirectUris([base + 'a'.repeat(2049 - base.length)])).toThrow(/too long/i);
  });

  it('rejects the list when one address is not allowed', () => {
    expect(() =>
      assertRedirectUris(['https://app.example.com/cb', 'http://app.example.com/cb']),
    ).toThrow();
  });
});

describe('registerClient', () => {
  it('stores the client and returns it', async () => {
    const client = await registerClient({
      redirect_uris: ['https://app.example.com/cb'],
      client_name: 'My App',
    });

    expect(client.clientId).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(client.clientName).toBe('My App');
    expect(client.redirectUris).toEqual(['https://app.example.com/cb']);
    expect(collectionMock).toHaveBeenCalledWith('mcpClients');
    expect(docMock).toHaveBeenCalledWith(client.clientId);
    expect(setMock).toHaveBeenCalledWith(
      expect.objectContaining({
        clientName: 'My App',
        redirectUris: ['https://app.example.com/cb'],
        createdAt: expect.anything(),
      }),
    );
  });

  it('uses the host of the first redirect address when client_name is absent', async () => {
    const client = await registerClient({ redirect_uris: ['https://app.example.com/cb'] });
    expect(client.clientName).toBe('app.example.com');
    expect(setMock).toHaveBeenCalledWith(
      expect.objectContaining({ clientName: 'app.example.com' }),
    );
  });

  it.each([
    ['no redirect_uris', {}],
    ['an empty redirect_uris', { redirect_uris: [] }],
    ['redirect_uris that are not strings', { redirect_uris: [1] }],
    [
      'a client_name over 100 characters',
      {
        redirect_uris: ['https://app.example.com/cb'],
        client_name: 'a'.repeat(101),
      },
    ],
    ['a body that is not an object', 'nope'],
    ['an http redirect address', { redirect_uris: ['http://app.example.com/cb'] }],
  ])('throws for %s', async (_label, body) => {
    await expect(registerClient(body)).rejects.toThrow(ClientMetadataError);
    expect(setMock).not.toHaveBeenCalled();
  });
});

describe('resolveClient', () => {
  it('sends a client ID that is a URL to fetchClientMetadata', async () => {
    const client = {
      clientId: 'https://client.example.com/meta.json',
      clientName: 'Example',
      redirectUris: ['https://client.example.com/cb'],
    };
    fetchMetadataMock.mockResolvedValue(client);
    getMock.mockResolvedValue({ exists: false });

    const beforeFetch = vi.fn();
    await expect(resolveClient(client.clientId, beforeFetch)).resolves.toEqual(client);
    expect(fetchMetadataMock).toHaveBeenCalledWith(client.clientId, beforeFetch);
    expect(collectionMock).toHaveBeenCalledWith('mcpClientMetadata');
    expect(docMock).toHaveBeenCalledWith(sha256(client.clientId));
    expect(setMock).toHaveBeenCalledWith({
      ...client,
      fetchedAt: expect.anything(),
      expiresAt: expect.anything(),
    });
  });

  it('stores nothing when the metadata fetch fails', async () => {
    fetchMetadataMock.mockRejectedValue(new Error('fetch failed'));
    getMock.mockResolvedValue({ exists: false });
    await expect(resolveClient('https://client.example.com/meta.json')).rejects.toThrow();
    expect(setMock).not.toHaveBeenCalled();
  });

  it('reads any other client ID from mcpClients', async () => {
    getMock.mockResolvedValue({
      exists: true,
      data: () => ({
        clientName: 'My App',
        redirectUris: ['https://app.example.com/cb'],
        createdAt: 'x',
      }),
    });

    await expect(resolveClient('abc123')).resolves.toEqual({
      clientId: 'abc123',
      clientName: 'My App',
      redirectUris: ['https://app.example.com/cb'],
    });
    expect(collectionMock).toHaveBeenCalledWith('mcpClients');
    expect(docMock).toHaveBeenCalledWith('abc123');
    expect(fetchMetadataMock).not.toHaveBeenCalled();
  });

  it.each(['', 'a/b', 'a b', '../mcpClients', 'a'.repeat(129)])(
    'returns null for the malformed ID %j without reading Firestore',
    async (id) => {
      await expect(resolveClient(id)).resolves.toBeNull();
      expect(collectionMock).not.toHaveBeenCalled();
      expect(fetchMetadataMock).not.toHaveBeenCalled();
    },
  );

  it('returns null for an unknown ID', async () => {
    getMock.mockResolvedValue({ exists: false, data: () => undefined });
    await expect(resolveClient('unknown')).resolves.toBeNull();
  });
});

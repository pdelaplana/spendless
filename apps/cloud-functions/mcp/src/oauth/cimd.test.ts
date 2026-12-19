import { lookup } from 'node:dns/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:dns/promises', () => ({ lookup: vi.fn() }));
vi.mock('../firebase.js', () => ({ db: { collection: vi.fn() } }));

import { fetchClientMetadata, isBlockedAddress } from './cimd.js';

const URL_ID = 'https://client.example.com/oauth/metadata.json';
const lookupMock = vi.mocked(lookup) as unknown as ReturnType<typeof vi.fn>;
const fetchMock = vi.fn();

function metadata(overrides: Record<string, unknown> = {}) {
  return {
    client_id: URL_ID,
    client_name: 'Example Assistant',
    redirect_uris: ['https://client.example.com/callback'],
    ...overrides,
  };
}

function jsonResponse(body: unknown, init: ResponseInit = { status: 200 }) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), init);
}

beforeEach(() => {
  lookupMock.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  fetchMock.mockResolvedValue(jsonResponse(metadata()));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('fetchClientMetadata', () => {
  it('returns the client for a valid document', async () => {
    await expect(fetchClientMetadata(URL_ID)).resolves.toEqual({
      clientId: URL_ID,
      clientName: 'Example Assistant',
      redirectUris: ['https://client.example.com/callback'],
    });
  });

  it('fetches with no redirect and a timeout signal', async () => {
    await fetchClientMetadata(URL_ID);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(URL_ID);
    expect(init.redirect).toBe('error');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('uses the host of the first redirect address when client_name is absent', async () => {
    fetchMock.mockResolvedValue(jsonResponse(metadata({ client_name: undefined })));
    const client = await fetchClientMetadata(URL_ID);
    expect(client.clientName).toBe('client.example.com');
  });

  it('refuses an http:// URL without fetching', async () => {
    await expect(fetchClientMetadata('http://client.example.com/meta.json')).rejects.toThrow(
      /https/i,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a URL that is not valid', async () => {
    await expect(fetchClientMetadata('not a url')).rejects.toThrow();
  });

  it.each(['10.0.0.5', '169.254.169.254'])(
    'refuses a host that resolves to %s',
    async (address) => {
      lookupMock.mockResolvedValue([{ address, family: 4 }]);
      await expect(fetchClientMetadata(URL_ID)).rejects.toThrow(/address/i);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('refuses when only one of several resolved addresses is blocked', async () => {
    lookupMock.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '192.168.1.10', family: 4 },
    ]);
    await expect(fetchClientMetadata(URL_ID)).rejects.toThrow(/address/i);
  });

  it('refuses an IP literal host in a blocked range without a lookup', async () => {
    await expect(fetchClientMetadata('https://169.254.169.254/meta.json')).rejects.toThrow(
      /address/i,
    );
    await expect(fetchClientMetadata('https://[::1]/meta.json')).rejects.toThrow(/address/i);
    expect(lookupMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses when the host does not resolve', async () => {
    lookupMock.mockResolvedValue([]);
    await expect(fetchClientMetadata(URL_ID)).rejects.toThrow();
  });

  it('refuses a 70 KB body', async () => {
    fetchMock.mockResolvedValue(jsonResponse(metadata({ client_name: 'a'.repeat(70 * 1024) })));
    await expect(fetchClientMetadata(URL_ID)).rejects.toThrow(/too large/i);
  });

  it('refuses a document whose client_id differs from the URL', async () => {
    fetchMock.mockResolvedValue(jsonResponse(metadata({ client_id: 'https://evil.example/x' })));
    await expect(fetchClientMetadata(URL_ID)).rejects.toThrow(/client_id/);
  });

  it('refuses a non-OK response', async () => {
    fetchMock.mockResolvedValue(jsonResponse('nope', { status: 404 }));
    await expect(fetchClientMetadata(URL_ID)).rejects.toThrow(/404/);
  });

  it('refuses a body that is not JSON', async () => {
    fetchMock.mockResolvedValue(jsonResponse('<html>'));
    await expect(fetchClientMetadata(URL_ID)).rejects.toThrow(/json/i);
  });

  it('refuses a document with no redirect_uris', async () => {
    fetchMock.mockResolvedValue(jsonResponse(metadata({ redirect_uris: [] })));
    await expect(fetchClientMetadata(URL_ID)).rejects.toThrow(/redirect_uris/);
  });

  it('refuses a document with a redirect address that is not allowed', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(metadata({ redirect_uris: ['http://client.example.com/callback'] })),
    );
    await expect(fetchClientMetadata(URL_ID)).rejects.toThrow(/redirect/i);
  });

  it('propagates a fetch failure such as a redirect', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    await expect(fetchClientMetadata(URL_ID)).rejects.toThrow();
  });
});

describe('isBlockedAddress', () => {
  it.each([
    '127.0.0.1',
    '127.255.255.254',
    '10.0.0.5',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.0.1',
    '169.254.169.254',
    '100.64.0.1',
    '100.127.255.255',
    '0.0.0.0',
    '0.1.2.3',
    '::1',
    '::',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'febf::1',
    '::ffff:10.0.0.5',
    '::ffff:a00:5',
    '::ffff:169.254.169.254',
    '::ffff:7f00:1',
  ])('blocks %s', (ip) => {
    expect(isBlockedAddress(ip)).toBe(true);
  });

  it.each([
    '93.184.216.34',
    '8.8.8.8',
    '172.15.255.255',
    '172.32.0.1',
    '100.63.255.255',
    '100.128.0.1',
    '169.253.0.1',
    '192.169.0.1',
    '2606:4700:4700::1111',
    'fec0::1',
    '::ffff:8.8.8.8',
    '::ffff:808:808',
  ])('allows %s', (ip) => {
    expect(isBlockedAddress(ip)).toBe(false);
  });

  it('blocks a string that is not an IP address', () => {
    expect(isBlockedAddress('not-an-ip')).toBe(true);
  });
});

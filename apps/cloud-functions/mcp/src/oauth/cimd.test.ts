import { lookup } from 'node:dns';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchMock, agentOptions } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  agentOptions: [] as unknown[],
}));

vi.mock('node:dns', () => ({ lookup: vi.fn() }));
vi.mock('undici', () => ({
  fetch: fetchMock,
  Agent: class {
    constructor(options: unknown) {
      agentOptions.push(options);
    }
  },
}));
vi.mock('../firebase.js', () => ({ db: { collection: vi.fn() } }));

import { fetchClientMetadata, isBlockedAddress, vettedLookup } from './cimd.js';

const URL_ID = 'https://client.example.com/oauth/metadata.json';
const lookupMock = vi.mocked(lookup) as unknown as ReturnType<typeof vi.fn>;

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
  fetchMock.mockResolvedValue(jsonResponse(metadata()));
});

afterEach(() => {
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

  it('fetches with no redirect, a timeout signal and the vetted dispatcher', async () => {
    await fetchClientMetadata(URL_ID);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(URL_ID);
    expect(init.redirect).toBe('error');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.dispatcher).toBeDefined();
    expect(agentOptions).toEqual([{ connect: { lookup: vettedLookup } }]);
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

  it('runs beforeFetch right before the fetch', async () => {
    const beforeFetch = vi.fn(async () => {
      expect(fetchMock).not.toHaveBeenCalled();
    });
    await fetchClientMetadata(URL_ID, beforeFetch);
    expect(beforeFetch).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fetches nothing when beforeFetch refuses', async () => {
    const beforeFetch = vi.fn().mockRejectedValue(new Error('limited'));
    await expect(fetchClientMetadata(URL_ID, beforeFetch)).rejects.toThrow('limited');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not call beforeFetch for a URL it refuses without fetching', async () => {
    const beforeFetch = vi.fn();
    await expect(
      fetchClientMetadata('http://client.example.com/meta.json', beforeFetch),
    ).rejects.toThrow();
    expect(beforeFetch).not.toHaveBeenCalled();
  });

  it('refuses a URL that is not valid', async () => {
    await expect(fetchClientMetadata('not a url')).rejects.toThrow();
  });

  it.each([
    'https://169.254.169.254/meta.json',
    'https://10.0.0.5/meta.json',
    'https://[::1]/meta.json',
    'https://2130706433/',
    'https://0x7f.1/',
    'https://[::ffff:7f00:1]/',
    'https://[::ffff:127.0.0.1]/',
  ])('refuses the IP literal host in %s with no request sent', async (url) => {
    await expect(fetchClientMetadata(url)).rejects.toThrow(/blocked address/i);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it('refuses a 70 KB body', async () => {
    fetchMock.mockResolvedValue(jsonResponse(metadata({ client_name: 'a'.repeat(70 * 1024) })));
    await expect(fetchClientMetadata(URL_ID)).rejects.toThrow(/too large/i);
  });

  it('stops reading and cancels a stream that never ends', async () => {
    const cancel = vi.fn();
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(1024).fill(32));
      },
      cancel,
    });
    fetchMock.mockResolvedValue(new Response(stream, { status: 200 }));

    await expect(fetchClientMetadata(URL_ID)).rejects.toThrow(/too large/i);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(pulled).toBeLessThan(200);
  });

  it('accepts a body of exactly 65536 bytes', async () => {
    const json = JSON.stringify(metadata());
    const padded = json + ' '.repeat(65536 - Buffer.byteLength(json));
    expect(Buffer.byteLength(padded)).toBe(65536);
    fetchMock.mockResolvedValue(jsonResponse(padded));
    await expect(fetchClientMetadata(URL_ID)).resolves.toMatchObject({ clientId: URL_ID });
  });

  it('refuses a document whose client_id differs from the URL', async () => {
    fetchMock.mockResolvedValue(jsonResponse(metadata({ client_id: 'https://evil.example/x' })));
    await expect(fetchClientMetadata(URL_ID)).rejects.toThrow(/client_id/);
  });

  it('refuses a non-OK response and cancels its body', async () => {
    const response = jsonResponse('nope', { status: 404 });
    const cancel = vi.spyOn(response.body as ReadableStream, 'cancel');
    fetchMock.mockResolvedValue(response);
    await expect(fetchClientMetadata(URL_ID)).rejects.toThrow(/404/);
    expect(cancel).toHaveBeenCalled();
  });

  it('refuses a body that is not JSON', async () => {
    fetchMock.mockResolvedValue(jsonResponse('<html>'));
    await expect(fetchClientMetadata(URL_ID)).rejects.toThrow(/json/i);
  });

  it('refuses a document with no redirect_uris', async () => {
    fetchMock.mockResolvedValue(jsonResponse(metadata({ redirect_uris: [] })));
    await expect(fetchClientMetadata(URL_ID)).rejects.toThrow(/redirect_uris/);
  });

  it('refuses a client_name over 100 characters', async () => {
    fetchMock.mockResolvedValue(jsonResponse(metadata({ client_name: 'a'.repeat(101) })));
    await expect(fetchClientMetadata(URL_ID)).rejects.toThrow();
  });

  it('accepts a client_name of exactly 100 characters', async () => {
    fetchMock.mockResolvedValue(jsonResponse(metadata({ client_name: 'a'.repeat(100) })));
    await expect(fetchClientMetadata(URL_ID)).resolves.toMatchObject({ clientId: URL_ID });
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

describe('vettedLookup', () => {
  function resolveTo(...addresses: string[]) {
    lookupMock.mockImplementation((_host, _options, done) =>
      done(
        null,
        addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
      ),
    );
  }

  it('fails when the host resolves to a private address', () => {
    resolveTo('10.0.0.5');
    const callback = vi.fn();
    vettedLookup('evil.example', {}, callback);
    expect(callback).toHaveBeenCalledWith(expect.any(Error), []);
  });

  it('fails when the host resolves to the metadata address', () => {
    resolveTo('169.254.169.254');
    const callback = vi.fn();
    vettedLookup('evil.example', {}, callback);
    expect(callback).toHaveBeenCalledWith(expect.any(Error), []);
  });

  it('fails when one of several addresses is private', () => {
    resolveTo('93.184.216.34', '192.168.1.10');
    const callback = vi.fn();
    vettedLookup('evil.example', { all: true }, callback);
    expect(callback).toHaveBeenCalledWith(expect.any(Error), []);
  });

  it('fails when the host resolves to nothing', () => {
    resolveTo();
    const callback = vi.fn();
    vettedLookup('empty.example', {}, callback);
    expect(callback).toHaveBeenCalledWith(expect.any(Error), []);
  });

  it('passes a lookup error through', () => {
    const failure = new Error('ENOTFOUND');
    lookupMock.mockImplementation((_host, _options, done) => done(failure));
    const callback = vi.fn();
    vettedLookup('missing.example', {}, callback);
    expect(callback).toHaveBeenCalledWith(failure, []);
  });

  it('returns a single address when all is not requested', () => {
    resolveTo('93.184.216.34');
    const callback = vi.fn();
    vettedLookup('client.example.com', {}, callback);
    expect(callback).toHaveBeenCalledWith(null, '93.184.216.34', 4);
  });

  it('returns every vetted address when all is requested', () => {
    resolveTo('93.184.216.34', '2606:4700:4700::1111');
    const callback = vi.fn();
    vettedLookup('client.example.com', { all: true }, callback);
    expect(callback).toHaveBeenCalledWith(null, [
      { address: '93.184.216.34', family: 4 },
      { address: '2606:4700:4700::1111', family: 6 },
    ]);
  });

  it('always asks the resolver for every address', () => {
    resolveTo('93.184.216.34');
    vettedLookup('client.example.com', { family: 4 }, vi.fn());
    expect(lookupMock).toHaveBeenCalledWith(
      'client.example.com',
      { family: 4, all: true },
      expect.any(Function),
    );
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
    '224.0.0.1',
    '255.255.255.255',
    '240.0.0.1',
    '192.0.2.1',
    '198.18.0.1',
    '::1',
    '::',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'febf::1',
    'fec0::1',
    'ff02::1',
    '2001:db8::1',
    '::ffff:10.0.0.5',
    '::ffff:a00:5',
    '::ffff:169.254.169.254',
    '::ffff:7f00:1',
    '64:ff9b::808:808',
    '64:ff9b::a00:5',
    '2002:808:808::',
    '2002:a00:5::1',
    '2001::1',
    '2001:0:4136:e378:8000:63bf:3fff:fdd2',
    '::ffff:0:10.0.0.1',
    '::ffff:0:8.8.8.8',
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
    '::ffff:8.8.8.8',
    '::ffff:808:808',
  ])('allows %s', (ip) => {
    expect(isBlockedAddress(ip)).toBe(false);
  });

  it.each(['not-an-ip', '', '1.2.3', '1.2.3.4.5', 'gggg::1', '2130706433'])(
    'blocks %j, which is not an IP address',
    (ip) => {
      expect(isBlockedAddress(ip)).toBe(true);
    },
  );
});

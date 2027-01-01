import { type LookupAddress, type LookupOptions, lookup } from 'node:dns';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { Agent, fetch } from 'undici';
import { z } from 'zod';
import {
  MAX_CLIENT_NAME_LENGTH,
  type OAuthClient,
  assertRedirectUris,
  defaultClientName,
} from './clientRules.js';

const MAX_BODY_BYTES = 64 * 1024;
const TIMEOUT_MS = 5000;

const metadataSchema = z.object({
  client_id: z.string(),
  client_name: z.string().max(MAX_CLIENT_NAME_LENGTH).optional(),
  redirect_uris: z.array(z.string()).min(1),
});

export function isBlockedAddress(ip: string): boolean {
  if (isIP(ip) === 0) {
    return true;
  }
  let address = ipaddr.parse(ip);
  if (address.kind() === 'ipv6' && (address as ipaddr.IPv6).isIPv4MappedAddress()) {
    address = (address as ipaddr.IPv6).toIPv4Address();
  }
  return address.range() !== 'unicast';
}

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

export function vettedLookup(
  hostname: string,
  options: LookupOptions,
  callback: LookupCallback,
): void {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) {
      callback(error, []);
      return;
    }
    if (addresses.length === 0 || addresses.some(({ address }) => isBlockedAddress(address))) {
      callback(new Error('Client metadata host resolves to a blocked address'), []);
      return;
    }
    if (options.all) {
      callback(null, addresses);
      return;
    }
    callback(null, addresses[0].address, addresses[0].family);
  });
}

const dispatcher = new Agent({ connect: { lookup: vettedLookup } });

async function readLimitedBody(response: {
  body: { getReader(): ReadableStreamDefaultReader<Uint8Array> } | null;
}): Promise<string> {
  if (!response.body) {
    throw new Error('Client metadata response has no body');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new Error('Client metadata document is too large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function fetchClientMetadata(
  url: string,
  beforeFetch: () => Promise<void> = async () => {},
): Promise<OAuthClient> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error('Client metadata URL is not valid');
  }
  if (parsedUrl.protocol !== 'https:') {
    throw new Error('Client metadata URL must use https');
  }
  const literalHost = parsedUrl.hostname.replace(/^\[|\]$/g, '');
  if (isIP(literalHost) !== 0 && isBlockedAddress(literalHost)) {
    throw new Error('Client metadata host is a blocked address');
  }

  await beforeFetch();
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { accept: 'application/json' },
    dispatcher,
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Client metadata request failed with status ${response.status}`);
  }

  let json: unknown;
  try {
    json = JSON.parse(await readLimitedBody(response));
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error('Client metadata is not valid JSON');
    }
    throw error;
  }

  const parsed = metadataSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error('Client metadata needs client_id and a non-empty redirect_uris');
  }
  const { client_id: clientId, client_name: name, redirect_uris: redirectUris } = parsed.data;
  if (clientId !== url) {
    throw new Error('Client metadata client_id does not match its URL');
  }
  assertRedirectUris(redirectUris);

  return { clientId, clientName: name ?? defaultClientName(redirectUris), redirectUris };
}

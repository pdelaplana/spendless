import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { z } from 'zod';
import { type OAuthClient, assertRedirectUris, defaultClientName } from './clients.js';

const MAX_BODY_BYTES = 64 * 1024;
const TIMEOUT_MS = 5000;

const metadataSchema = z.object({
  client_id: z.string(),
  client_name: z.string().optional(),
  redirect_uris: z.array(z.string()).min(1),
});

function isBlockedIPv4(octets: number[]): boolean {
  const [a, b] = octets;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

function parseIPv6(ip: string): number[] | null {
  let text = ip.split('%')[0];
  const dotted = text.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const octets = dotted[2].split('.').map(Number);
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    text = `${dotted[1]}${hi}:${lo}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) {
    return null;
  }
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) {
    return null;
  }
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...tail].map(
    (group) => Number.parseInt(group, 16),
  );
  return groups.length === 8 && groups.every((g) => g >= 0 && g <= 0xffff) ? groups : null;
}

export function isBlockedAddress(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) {
    return isBlockedIPv4(ip.split('.').map(Number));
  }
  if (version !== 6) {
    return true;
  }
  const groups = parseIPv6(ip);
  if (!groups) {
    return true;
  }
  const leadingZeros = groups.slice(0, 5).every((g) => g === 0);
  if (leadingZeros && (groups[5] === 0xffff || groups[5] === 0)) {
    const octets = [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff];
    return isBlockedIPv4(octets);
  }
  return (groups[0] & 0xfe00) === 0xfc00 || (groups[0] & 0xffc0) === 0xfe80;
}

async function assertPublicHost(hostname: string): Promise<void> {
  const host = hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
  if (addresses.length === 0 || addresses.some(isBlockedAddress)) {
    throw new Error('Client metadata host resolves to a blocked address');
  }
}

async function readLimitedBody(response: Response): Promise<string> {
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

export async function fetchClientMetadata(url: string): Promise<OAuthClient> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error('Client metadata URL is not valid');
  }
  if (parsedUrl.protocol !== 'https:') {
    throw new Error('Client metadata URL must use https');
  }
  await assertPublicHost(parsedUrl.hostname);

  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { accept: 'application/json' },
  });
  if (!response.ok) {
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

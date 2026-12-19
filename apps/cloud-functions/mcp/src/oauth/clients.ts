import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';
import { db } from '../firebase.js';
import { fetchClientMetadata } from './cimd.js';
import { randomToken } from './crypto.js';

export type OAuthClient = {
  clientId: string;
  clientName: string;
  redirectUris: string[];
};

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const registrationSchema = z.object({
  redirect_uris: z.array(z.string()).min(1),
  client_name: z.string().max(100).optional(),
});

export function assertRedirectUris(uris: string[]): void {
  for (const uri of uris) {
    let parsed: URL;
    try {
      parsed = new URL(uri);
    } catch {
      throw new Error('Invalid redirect address');
    }
    const allowed =
      parsed.protocol === 'https:' ||
      (parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname));
    if (!allowed) {
      throw new Error('Redirect address must use https, or http on a loopback host');
    }
  }
}

export function defaultClientName(redirectUris: string[]): string {
  return new URL(redirectUris[0]).host;
}

export async function registerClient(body: unknown): Promise<OAuthClient> {
  const parsed = registrationSchema.safeParse(body);
  if (!parsed.success) {
    throw new Error('Invalid client registration');
  }
  const { redirect_uris: redirectUris, client_name: name } = parsed.data;
  assertRedirectUris(redirectUris);

  const client: OAuthClient = {
    clientId: randomToken(),
    clientName: name ?? defaultClientName(redirectUris),
    redirectUris,
  };
  await db.collection('mcpClients').doc(client.clientId).set({
    clientName: client.clientName,
    redirectUris: client.redirectUris,
    createdAt: FieldValue.serverTimestamp(),
  });
  return client;
}

export async function resolveClient(clientId: string): Promise<OAuthClient | null> {
  if (URL.canParse(clientId)) {
    return fetchClientMetadata(clientId);
  }
  const snapshot = await db.collection('mcpClients').doc(clientId).get();
  if (!snapshot.exists) {
    return null;
  }
  const data = snapshot.data() as Pick<OAuthClient, 'clientName' | 'redirectUris'>;
  return { clientId, clientName: data.clientName, redirectUris: data.redirectUris };
}

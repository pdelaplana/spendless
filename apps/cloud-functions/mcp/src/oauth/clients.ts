import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';
import { db } from '../firebase.js';
import { fetchClientMetadata } from './cimd.js';
import {
  ClientMetadataError,
  MAX_CLIENT_NAME_LENGTH,
  type OAuthClient,
  assertRedirectUris,
  defaultClientName,
} from './clientRules.js';
import { randomToken } from './crypto.js';

export { assertRedirectUris };
export type { OAuthClient };

const STORED_CLIENT_ID = /^[A-Za-z0-9_-]{1,128}$/;

const registrationSchema = z.object({
  redirect_uris: z.array(z.string()).min(1),
  client_name: z.string().max(MAX_CLIENT_NAME_LENGTH).optional(),
});

export async function registerClient(body: unknown): Promise<OAuthClient> {
  const parsed = registrationSchema.safeParse(body);
  if (!parsed.success) {
    throw new ClientMetadataError('Invalid client registration');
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
  if (!STORED_CLIENT_ID.test(clientId)) {
    return null;
  }
  const snapshot = await db.collection('mcpClients').doc(clientId).get();
  if (!snapshot.exists) {
    return null;
  }
  const data = snapshot.data() as Pick<OAuthClient, 'clientName' | 'redirectUris'>;
  return { clientId, clientName: data.clientName, redirectUris: data.redirectUris };
}

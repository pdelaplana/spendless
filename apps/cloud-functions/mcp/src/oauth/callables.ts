import * as Sentry from '@sentry/node';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { z } from 'zod';
import { publicUrl } from '../config.js';
import {
  OAuthError,
  type PendingRequest,
  createAuthCode,
  deletePendingRequest,
  getPendingRequest,
  listConnections,
  revokeConnection,
} from './store.js';

const getSchema = z.object({ requestId: z.string().min(1).max(128) });
const decideSchema = getSchema.extend({ approve: z.boolean() });
const revokeSchema = z.object({
  connectionId: z
    .string()
    .min(1)
    .max(128)
    .refine((id) => !id.includes('/')),
});

function requireUid(uid: string | undefined): string {
  if (!uid) {
    throw new HttpsError('unauthenticated', 'Sign in to continue.');
  }
  return uid;
}

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new HttpsError('invalid-argument', 'Invalid request.');
  }
  return result.data;
}

async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof HttpsError) {
      throw error;
    }
    Sentry.captureException(error);
    throw new HttpsError('internal', 'Something went wrong.');
  }
}

function redirectTo(request: PendingRequest, params: Record<string, string>): string {
  const url = new URL(request.redirectUri);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  if (request.state !== undefined) {
    url.searchParams.set('state', request.state);
  }
  return url.toString();
}

export function getAuthorizationRequestHandler(uid: string | undefined, data: unknown) {
  return guarded(async () => {
    requireUid(uid);
    const { requestId } = parse(getSchema, data);
    const request = await getPendingRequest(requestId);
    if (!request) {
      throw new HttpsError('not-found', 'Authorization request not found.');
    }
    return { clientName: request.clientName, redirectHost: new URL(request.redirectUri).host };
  });
}

export function decideAuthorizationHandler(uid: string | undefined, data: unknown) {
  return guarded(async () => {
    const userId = requireUid(uid);
    const { requestId, approve } = parse(decideSchema, data);
    if (approve) {
      try {
        const { code, request } = await createAuthCode(requestId, userId);
        return { redirectUrl: redirectTo(request, { code, iss: publicUrl() }) };
      } catch (error) {
        if (error instanceof OAuthError) {
          throw new HttpsError('not-found', 'Authorization request not found.');
        }
        throw error;
      }
    }
    const request = await getPendingRequest(requestId);
    if (!request) {
      throw new HttpsError('not-found', 'Authorization request not found.');
    }
    await deletePendingRequest(requestId);
    return { redirectUrl: redirectTo(request, { error: 'access_denied', iss: publicUrl() }) };
  });
}

export function listConnectionsHandler(uid: string | undefined) {
  return guarded(async () => {
    const userId = requireUid(uid);
    const connections = await listConnections(userId);
    return {
      connections: connections.map((connection) => ({
        id: connection.id,
        clientName: connection.clientName,
        createdAt: connection.createdAt.toISOString(),
        lastUsedAt: connection.lastUsedAt?.toISOString() ?? null,
      })),
    };
  });
}

export function revokeConnectionHandler(uid: string | undefined, data: unknown) {
  return guarded(async () => {
    const userId = requireUid(uid);
    const { connectionId } = parse(revokeSchema, data);
    try {
      await revokeConnection(connectionId, userId);
    } catch (error) {
      if (error instanceof OAuthError) {
        throw new HttpsError('not-found', 'Connection not found.');
      }
      throw error;
    }
    return { success: true as const };
  });
}

export const mcpGetAuthorizationRequest = onCall({ region: 'us-central1' }, (request) =>
  getAuthorizationRequestHandler(request.auth?.uid, request.data),
);

export const mcpDecideAuthorization = onCall({ region: 'us-central1' }, (request) =>
  decideAuthorizationHandler(request.auth?.uid, request.data),
);

export const mcpListConnections = onCall({ region: 'us-central1' }, (request) =>
  listConnectionsHandler(request.auth?.uid),
);

export const mcpRevokeConnection = onCall({ region: 'us-central1' }, (request) =>
  revokeConnectionHandler(request.auth?.uid, request.data),
);

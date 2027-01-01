import { Timestamp } from 'firebase-admin/firestore';
import {
  ACCESS_TOKEN_TTL,
  AUTH_CODE_TTL,
  PENDING_REQUEST_TTL,
  REFRESH_TOKEN_TTL,
} from '../config.js';
import { db } from '../firebase.js';
import { randomToken, sha256, verifyPkce } from './crypto.js';

export class OAuthError extends Error {
  constructor(
    public code: string,
    description: string,
  ) {
    super(description);
    this.name = 'OAuthError';
  }
}

export type PendingRequest = {
  clientId: string;
  clientName: string;
  redirectUri: string;
  codeChallenge: string;
  state?: string;
  expiresAt: Date;
};

export type TokenPair = {
  accessToken: string;
  refreshToken: string;
  expiresIn: 3600;
};

export type Connection = {
  id: string;
  clientId: string;
  clientName: string;
  createdAt: Date;
  lastUsedAt: Date | null;
};

const REQUESTS = 'mcpAuthRequests';
const CODES = 'mcpAuthCodes';
const ACCESS_TOKENS = 'mcpAccessTokens';
const REFRESH_TOKENS = 'mcpRefreshTokens';
const CONNECTIONS = 'mcpConnections';

const now = () => Date.now();
const timestamp = () => Timestamp.fromMillis(now());
const expiry = (ttlSeconds: number) => Timestamp.fromMillis(now() + ttlSeconds * 1000);
const isExpired = (expiresAt: Timestamp) => expiresAt.toMillis() <= now();

type Tx = FirebaseFirestore.Transaction;

function writeTokenPair(tx: Tx, uid: string, clientId: string, connectionId: string): TokenPair {
  const accessToken = randomToken();
  const refreshToken = randomToken();
  tx.set(db.collection(ACCESS_TOKENS).doc(sha256(accessToken)), {
    uid,
    clientId,
    connectionId,
    expiresAt: expiry(ACCESS_TOKEN_TTL),
  });
  tx.set(db.collection(REFRESH_TOKENS).doc(sha256(refreshToken)), {
    uid,
    clientId,
    connectionId,
    expiresAt: expiry(REFRESH_TOKEN_TTL),
    usedAt: null,
  });
  return { accessToken, refreshToken, expiresIn: ACCESS_TOKEN_TTL as 3600 };
}

function toPendingRequest(data: FirebaseFirestore.DocumentData): PendingRequest {
  const request: PendingRequest = {
    clientId: data.clientId,
    clientName: data.clientName,
    redirectUri: data.redirectUri,
    codeChallenge: data.codeChallenge,
    expiresAt: data.expiresAt.toDate(),
  };
  if (data.state !== undefined) {
    request.state = data.state;
  }
  return request;
}

export async function createPendingRequest(
  data: Omit<PendingRequest, 'expiresAt'>,
): Promise<string> {
  const id = randomToken();
  const document: Record<string, unknown> = {
    clientId: data.clientId,
    clientName: data.clientName,
    redirectUri: data.redirectUri,
    codeChallenge: data.codeChallenge,
    expiresAt: expiry(PENDING_REQUEST_TTL),
  };
  if (data.state !== undefined) {
    document.state = data.state;
  }
  await db.collection(REQUESTS).doc(id).set(document);
  return id;
}

export async function getPendingRequest(id: string): Promise<PendingRequest | null> {
  const snapshot = await db.collection(REQUESTS).doc(id).get();
  const data = snapshot.data();
  if (!data || isExpired(data.expiresAt)) {
    return null;
  }
  return toPendingRequest(data);
}

export async function deletePendingRequest(id: string): Promise<void> {
  await db.collection(REQUESTS).doc(id).delete();
}

export async function createAuthCode(
  requestId: string,
  uid: string,
): Promise<{ code: string; request: PendingRequest }> {
  const requestRef = db.collection(REQUESTS).doc(requestId);
  return db.runTransaction(async (tx) => {
    const data = (await tx.get(requestRef)).data();
    if (!data || isExpired(data.expiresAt)) {
      throw new OAuthError('invalid_request', 'Authorization request not found or expired');
    }
    const code = randomToken();
    tx.set(db.collection(CODES).doc(sha256(code)), {
      uid,
      clientId: data.clientId,
      clientName: data.clientName,
      redirectUri: data.redirectUri,
      codeChallenge: data.codeChallenge,
      expiresAt: expiry(AUTH_CODE_TTL),
    });
    tx.delete(requestRef);
    return { code, request: toPendingRequest(data) };
  });
}

export async function exchangeAuthCode(
  code: string,
  clientId: string,
  redirectUri: string,
  verifier: string,
): Promise<TokenPair> {
  const codeRef = db.collection(CODES).doc(sha256(code));
  const outcome = await db.runTransaction(async (tx) => {
    const data = (await tx.get(codeRef)).data();
    if (!data) {
      return null;
    }
    tx.delete(codeRef);
    const valid =
      !isExpired(data.expiresAt) &&
      data.clientId === clientId &&
      data.redirectUri === redirectUri &&
      verifyPkce(verifier, data.codeChallenge);
    if (!valid) {
      return null;
    }
    const connectionRef = db.collection(CONNECTIONS).doc();
    tx.set(connectionRef, {
      uid: data.uid,
      clientId: data.clientId,
      clientName: data.clientName,
      createdAt: timestamp(),
      lastUsedAt: timestamp(),
      revokedAt: null,
    });
    return writeTokenPair(tx, data.uid, data.clientId, connectionRef.id);
  });
  if (!outcome) {
    throw new OAuthError('invalid_grant', 'Invalid authorization code');
  }
  return outcome;
}

export async function rotateRefreshToken(
  refreshToken: string,
  clientId: string,
): Promise<TokenPair> {
  const tokenRef = db.collection(REFRESH_TOKENS).doc(sha256(refreshToken));
  const outcome = await db.runTransaction(async (tx) => {
    const data = (await tx.get(tokenRef)).data();
    if (!data || data.clientId !== clientId) {
      return { error: 'Invalid refresh token' };
    }
    if (data.usedAt) {
      return { error: 'Refresh token already used', revoke: data.connectionId as string };
    }
    if (isExpired(data.expiresAt)) {
      return { error: 'Refresh token expired' };
    }
    const connectionRef = db.collection(CONNECTIONS).doc(data.connectionId);
    const connection = (await tx.get(connectionRef)).data();
    if (!connection || connection.revokedAt) {
      return { error: 'Connection revoked' };
    }
    tx.update(tokenRef, { usedAt: timestamp() });
    tx.update(connectionRef, { lastUsedAt: timestamp() });
    return { pair: writeTokenPair(tx, data.uid, data.clientId, data.connectionId) };
  });
  if ('pair' in outcome && outcome.pair) {
    return outcome.pair;
  }
  if ('revoke' in outcome && outcome.revoke) {
    await revokeConnection(outcome.revoke);
  }
  throw new OAuthError('invalid_grant', outcome.error ?? 'Invalid refresh token');
}

export async function revokeConnection(connectionId: string, uid?: string): Promise<void> {
  const connectionRef = db.collection(CONNECTIONS).doc(connectionId);
  const data = (await connectionRef.get()).data();
  if (uid !== undefined && (!data || data.uid !== uid)) {
    throw new OAuthError('not_found', 'Connection not found');
  }
  if (!data) {
    return;
  }
  if (!data.revokedAt) {
    await connectionRef.update({ revokedAt: timestamp() });
  }
  const batch = db.batch();
  for (const collection of [ACCESS_TOKENS, REFRESH_TOKENS]) {
    const tokens = await db.collection(collection).where('connectionId', '==', connectionId).get();
    for (const token of tokens.docs) {
      batch.delete(token.ref);
    }
  }
  await batch.commit();
}

export async function revokeByToken(token: string, clientId?: string): Promise<void> {
  const hash = sha256(token);
  for (const collection of [ACCESS_TOKENS, REFRESH_TOKENS]) {
    const data = (await db.collection(collection).doc(hash).get()).data();
    if (data) {
      if (clientId === undefined || data.clientId === clientId) {
        await revokeConnection(data.connectionId);
      }
      return;
    }
  }
}

export async function lookupAccessToken(
  token: string,
): Promise<{ uid: string; clientId: string; connectionId: string; expiresAt: number } | null> {
  const data = (await db.collection(ACCESS_TOKENS).doc(sha256(token)).get()).data();
  if (!data || isExpired(data.expiresAt)) {
    return null;
  }
  const connection = (await db.collection(CONNECTIONS).doc(data.connectionId).get()).data();
  if (!connection || connection.revokedAt) {
    return null;
  }
  return {
    uid: data.uid,
    clientId: data.clientId,
    connectionId: data.connectionId,
    expiresAt: Math.floor(data.expiresAt.toMillis() / 1000),
  };
}

export async function listConnections(uid: string, limit = 50): Promise<Connection[]> {
  const snapshot = await db
    .collection(CONNECTIONS)
    .where('uid', '==', uid)
    .where('revokedAt', '==', null)
    .orderBy('createdAt', 'desc')
    .limit(limit)
    .get();
  return snapshot.docs.map((doc) => {
    const data = doc.data();
    return {
      id: doc.id,
      clientId: data.clientId,
      clientName: data.clientName,
      createdAt: data.createdAt.toDate(),
      lastUsedAt: data.lastUsedAt?.toDate() ?? null,
    };
  });
}

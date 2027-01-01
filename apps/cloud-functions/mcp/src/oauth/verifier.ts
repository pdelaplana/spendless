import { type AuthInfo, OAuthError, OAuthErrorCode } from '@modelcontextprotocol/server';
import { SCOPE, resourceUrl } from '../config.js';
import { lookupAccessToken } from './store.js';

export async function verifyAccessToken(token: string): Promise<AuthInfo> {
  const found = await lookupAccessToken(token);
  if (!found) {
    throw new OAuthError(OAuthErrorCode.InvalidToken, 'Invalid or expired access token');
  }
  return {
    token,
    clientId: found.clientId,
    scopes: [SCOPE],
    expiresAt: found.expiresAt,
    resource: resourceUrl(),
    extra: { uid: found.uid, connectionId: found.connectionId },
  };
}

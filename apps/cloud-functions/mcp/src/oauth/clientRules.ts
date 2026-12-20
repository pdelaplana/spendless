export type OAuthClient = {
  clientId: string;
  clientName: string;
  redirectUris: string[];
};

export const MAX_CLIENT_NAME_LENGTH = 100;
const MAX_REDIRECT_URIS = 10;
const MAX_REDIRECT_URI_LENGTH = 2048;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export class ClientMetadataError extends Error {}

export function assertRedirectUris(uris: string[]): void {
  if (uris.length > MAX_REDIRECT_URIS) {
    throw new ClientMetadataError('Too many redirect addresses');
  }
  for (const uri of uris) {
    if (uri.length > MAX_REDIRECT_URI_LENGTH) {
      throw new ClientMetadataError('Redirect address is too long');
    }
    let parsed: URL;
    try {
      parsed = new URL(uri);
    } catch {
      throw new ClientMetadataError('Invalid redirect address');
    }
    const allowed =
      parsed.protocol === 'https:' ||
      (parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname));
    if (!allowed) {
      throw new ClientMetadataError('Redirect address must use https, or http on a loopback host');
    }
  }
}

export function defaultClientName(redirectUris: string[]): string {
  return new URL(redirectUris[0]).host;
}

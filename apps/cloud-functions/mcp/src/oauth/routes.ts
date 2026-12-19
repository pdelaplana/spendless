import * as Sentry from '@sentry/node';
import express from 'express';
import { SCOPE, appUrl, publicUrl, resourceUrl } from '../config.js';
import { ClientMetadataError } from './clientRules.js';
import { type OAuthClient, registerClient, resolveClient } from './clients.js';
import { sha256 } from './crypto.js';
import { allow } from './rateLimit.js';
import {
  OAuthError,
  createPendingRequest,
  exchangeAuthCode,
  revokeByToken,
  rotateRefreshToken,
} from './store.js';

const HOUR = 3600;
const MAX_STATE_LENGTH = 512;
const CODE_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const CODE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

const ERROR_PAGE = (title: string, message: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1><p>${message}</p></body></html>`;

const INVALID_REQUEST_PAGE = ERROR_PAGE(
  'Invalid request',
  'This authorization request is not valid. Return to the app you came from and try again.',
);
const TOO_MANY_PAGE = ERROR_PAGE('Too many requests', 'Please wait a while and try again.');

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const clientIp = (req: express.Request): string => req.ip ?? 'unknown';

async function rateLimited(
  req: express.Request,
  route: string,
  max: number,
  globalMax?: number,
): Promise<boolean> {
  if (!(await allow(`${route}:${sha256(clientIp(req))}`, max, HOUR))) {
    return true;
  }
  return globalMax !== undefined && !(await allow(`${route}:all`, globalMax, HOUR));
}

const MAX_CLIENT_ID_LENGTH = 2048;
const CLIENT_LIMIT = 600;

async function clientLimited(route: string, clientId: string | undefined): Promise<boolean> {
  if (clientId === undefined || clientId.length > MAX_CLIENT_ID_LENGTH) {
    return false;
  }
  return !(await allow(`${route}:c:${sha256(clientId)}`, CLIENT_LIMIT, HOUR));
}

function redirectWithError(
  res: express.Response,
  redirectUri: string,
  error: string,
  description: string,
  state: string | undefined,
) {
  const url = new URL(redirectUri);
  url.searchParams.set('error', error);
  url.searchParams.set('error_description', description);
  if (state !== undefined) {
    url.searchParams.set('state', state);
  }
  res.redirect(302, url.href);
}

async function findClient(clientId: string | undefined): Promise<OAuthClient | null> {
  if (!clientId) {
    return null;
  }
  try {
    return await resolveClient(clientId);
  } catch {
    return null;
  }
}

export function oauthRouter(): express.Router {
  const router = express.Router();
  const form = express.urlencoded({ extended: false });

  router.get('/.well-known/oauth-authorization-server', (_req, res) => {
    const base = publicUrl();
    res.json({
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      registration_endpoint: `${base}/oauth/register`,
      revocation_endpoint: `${base}/oauth/revoke`,
      client_id_metadata_document_supported: true,
      code_challenge_methods_supported: ['S256'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      response_types_supported: ['code'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: [SCOPE],
    });
  });

  router.post('/oauth/register', express.json(), async (req, res) => {
    if (await rateLimited(req, 'register', 20, 200)) {
      res.status(429).json({ error: 'too_many_requests' });
      return;
    }
    let client: OAuthClient;
    try {
      client = await registerClient(req.body);
    } catch (err) {
      if (err instanceof ClientMetadataError) {
        res.status(400).json({ error: 'invalid_client_metadata', error_description: err.message });
        return;
      }
      throw err;
    }
    res.status(201).json({
      client_id: client.clientId,
      client_name: client.clientName,
      redirect_uris: client.redirectUris,
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    });
  });

  router.get('/oauth/authorize', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (await rateLimited(req, 'authorize', 30, 1000)) {
      res.status(429).type('html').send(TOO_MANY_PAGE);
      return;
    }
    const query = req.query;
    const redirectUri = text(query.redirect_uri);
    const client = redirectUri ? await findClient(text(query.client_id)) : null;
    if (!client || !redirectUri || !client.redirectUris.includes(redirectUri)) {
      res.status(400).type('html').send(INVALID_REQUEST_PAGE);
      return;
    }
    const state = text(query.state);
    const stateValid =
      query.state === undefined ||
      query.state === '' ||
      (state !== undefined && state.length <= MAX_STATE_LENGTH);
    const fail = (error: string, description: string) =>
      redirectWithError(res, redirectUri, error, description, stateValid ? state : undefined);

    const codeChallenge = text(query.code_challenge);
    if (!stateValid) {
      return fail('invalid_request', 'state is too long');
    }
    if (query.response_type !== 'code') {
      return fail('unsupported_response_type', 'response_type must be code');
    }
    if (
      !codeChallenge ||
      query.code_challenge_method !== 'S256' ||
      !CODE_CHALLENGE.test(codeChallenge)
    ) {
      return fail('invalid_request', 'A valid S256 code_challenge is required');
    }
    if (query.resource !== resourceUrl().href) {
      return fail('invalid_target', 'resource must be the Spendless MCP resource');
    }
    if (query.scope !== undefined && query.scope !== SCOPE) {
      return fail('invalid_scope', `Only the ${SCOPE} scope is supported`);
    }
    const requestId = await createPendingRequest({
      clientId: client.clientId,
      clientName: client.clientName,
      redirectUri,
      codeChallenge,
      ...(state !== undefined && { state }),
    });
    res.redirect(302, `${appUrl()}/connect/authorize?request=${encodeURIComponent(requestId)}`);
  });

  router.post('/oauth/token', form, async (req, res) => {
    res.set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' });
    if (
      (await rateLimited(req, 'token', 120)) ||
      (await clientLimited('token', text(req.body?.client_id)))
    ) {
      res.status(429).json({ error: 'too_many_requests' });
      return;
    }
    const body = req.body ?? {};
    const invalid = (description: string) =>
      res.status(400).json({ error: 'invalid_request', error_description: description });
    try {
      let pair: Awaited<ReturnType<typeof rotateRefreshToken>>;
      if (body.grant_type === 'authorization_code') {
        const code = text(body.code);
        const clientId = text(body.client_id);
        const redirectUri = text(body.redirect_uri);
        const verifier = text(body.code_verifier);
        if (!code || !clientId || !redirectUri || !verifier) {
          return invalid('code, client_id, redirect_uri and code_verifier are required');
        }
        if (!CODE_VERIFIER.test(verifier)) {
          return invalid('code_verifier is not valid');
        }
        pair = await exchangeAuthCode(code, clientId, redirectUri, verifier);
      } else if (body.grant_type === 'refresh_token') {
        const refreshToken = text(body.refresh_token);
        const clientId = text(body.client_id);
        if (!refreshToken || !clientId) {
          return invalid('refresh_token and client_id are required');
        }
        pair = await rotateRefreshToken(refreshToken, clientId);
      } else {
        res.status(400).json({
          error: 'unsupported_grant_type',
          error_description: 'grant_type must be authorization_code or refresh_token',
        });
        return;
      }
      res.json({
        access_token: pair.accessToken,
        token_type: 'Bearer',
        expires_in: pair.expiresIn,
        refresh_token: pair.refreshToken,
        scope: SCOPE,
      });
    } catch (err) {
      if (err instanceof OAuthError) {
        res.status(400).json({ error: err.code, error_description: err.message });
        return;
      }
      Sentry.captureException(err);
      res.status(500).json({ error: 'server_error' });
    }
  });

  router.post('/oauth/revoke', form, async (req, res) => {
    if (
      (await rateLimited(req, 'revoke', 120)) ||
      (await clientLimited('revoke', text(req.body?.client_id)))
    ) {
      res.status(429).json({ error: 'too_many_requests' });
      return;
    }
    const token = text(req.body?.token);
    const clientId = text(req.body?.client_id);
    if (token && clientId) {
      await revokeByToken(token, clientId);
    }
    res.status(200).end();
  });

  router.use(
    (
      err: { status?: number },
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      if (err.status && err.status >= 400 && err.status < 500) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      Sentry.captureException(err);
      res.status(500).json({ error: 'server_error' });
    },
  );

  return router;
}

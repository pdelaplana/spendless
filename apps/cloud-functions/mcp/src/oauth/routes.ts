import * as Sentry from '@sentry/node';
import express from 'express';
import { SCOPE, appUrl, iconUrl, publicUrl, resourceUrl } from '../config.js';
import { ClientMetadataError } from './clientRules.js';
import { type OAuthClient, parseRegistration, registerClient, resolveClient } from './clients.js';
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
const MAX_STATE_LENGTH = 4096;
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

async function rateLimited(req: express.Request, route: string, max: number): Promise<boolean> {
  return !(await allow(`${route}:${sha256(clientIp(req))}`, max, HOUR));
}

// Counted only for valid requests, so junk from many addresses cannot use up the budget of real clients.
async function globallyLimited(route: string, max: number): Promise<boolean> {
  return !(await allow(`${route}:all`, max, HOUR));
}

function redirectWithError(
  res: express.Response,
  redirectUri: string,
  error: string,
  description: string,
) {
  const url = new URL(redirectUri);
  url.searchParams.set('error', error);
  url.searchParams.set('error_description', description);
  url.searchParams.set('iss', publicUrl());
  res.redirect(302, url.href);
}

class MetadataFetchLimited extends Error {}

async function limitMetadataFetch(): Promise<void> {
  if (await globallyLimited('cimd', 300)) {
    throw new MetadataFetchLimited();
  }
}

async function findClient(clientId: string): Promise<OAuthClient | null> {
  try {
    return await resolveClient(clientId, limitMetadataFetch);
  } catch (err) {
    if (err instanceof MetadataFetchLimited) {
      throw err;
    }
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
      authorization_response_iss_parameter_supported: true,
      logo_uri: iconUrl(),
    });
  });

  router.post('/oauth/register', express.json(), async (req, res) => {
    if (await rateLimited(req, 'register', 20)) {
      res.status(429).json({ error: 'too_many_requests' });
      return;
    }
    try {
      parseRegistration(req.body);
    } catch (err) {
      if (err instanceof ClientMetadataError) {
        res.status(400).json({ error: 'invalid_client_metadata', error_description: err.message });
        return;
      }
      throw err;
    }
    if (await globallyLimited('register', 200)) {
      res.status(429).json({ error: 'too_many_requests' });
      return;
    }
    const client = await registerClient(req.body);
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
    if (await rateLimited(req, 'authorize', 30)) {
      res.status(429).type('html').send(TOO_MANY_PAGE);
      return;
    }
    const query = req.query;
    const redirectUri = text(query.redirect_uri);
    const clientId = text(query.client_id);
    const codeChallenge = text(query.code_challenge);
    // Checks that need no client run first, so an invalid request never fetches client metadata.
    if (
      !redirectUri ||
      !URL.canParse(redirectUri) ||
      !clientId ||
      query.response_type !== 'code' ||
      !codeChallenge ||
      query.code_challenge_method !== 'S256' ||
      !CODE_CHALLENGE.test(codeChallenge) ||
      query.resource !== resourceUrl().href ||
      (query.scope !== undefined && query.scope !== SCOPE)
    ) {
      res.status(400).type('html').send(INVALID_REQUEST_PAGE);
      return;
    }
    let client: OAuthClient | null;
    try {
      client = await findClient(clientId);
    } catch (err) {
      if (err instanceof MetadataFetchLimited) {
        res.status(429).type('html').send(TOO_MANY_PAGE);
        return;
      }
      throw err;
    }
    if (!client || !client.redirectUris.includes(redirectUri)) {
      res.status(400).type('html').send(INVALID_REQUEST_PAGE);
      return;
    }
    const state = text(query.state);
    if (
      query.state !== undefined &&
      query.state !== '' &&
      (!state || state.length > MAX_STATE_LENGTH)
    ) {
      return redirectWithError(res, redirectUri, 'invalid_request', 'state is too long');
    }
    if (await globallyLimited('authorize', 1000)) {
      res.status(429).type('html').send(TOO_MANY_PAGE);
      return;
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
    if (await rateLimited(req, 'token', 120)) {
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
    if (await rateLimited(req, 'revoke', 120)) {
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

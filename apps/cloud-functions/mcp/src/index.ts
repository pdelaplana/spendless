import * as Sentry from '@sentry/node';
import { onRequest } from 'firebase-functions/v2/https';
import { createApp } from './app.js';

const SECRET_HEADERS = new Set(['authorization', 'cookie']);

export function scrubEvent<T extends Sentry.Event>(event: T): T {
  if (!event.request) return event;
  const { data: _data, cookies: _cookies, headers, ...request } = event.request;
  event.request = {
    ...request,
    ...(headers && {
      headers: Object.fromEntries(
        Object.entries(headers).filter(([name]) => !SECRET_HEADERS.has(name.toLowerCase())),
      ),
    }),
  };
  return event;
}

Sentry.init({
  dsn: process.env.SENTRY_DSN || '',
  environment: process.env.ENVIRONMENT || 'development',
  beforeSend: scrubEvent,
});

export const mcp = onRequest(
  { region: 'us-central1', maxInstances: 10, invoker: 'public' },
  createApp(),
);

export {
  mcpGetAuthorizationRequest,
  mcpDecideAuthorization,
  mcpListConnections,
  mcpRevokeConnection,
} from './oauth/callables.js';

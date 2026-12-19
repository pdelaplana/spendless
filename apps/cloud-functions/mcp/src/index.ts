import * as Sentry from '@sentry/node';
import { onRequest } from 'firebase-functions/v2/https';
import { createApp } from './app.js';

Sentry.init({
  dsn: process.env.SENTRY_DSN || '',
  environment: process.env.ENVIRONMENT || 'development',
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

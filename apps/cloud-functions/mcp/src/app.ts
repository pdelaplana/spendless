import {
  createMcpExpressApp,
  getOAuthProtectedResourceMetadataUrl,
  mcpAuthMetadataRouter,
  requireBearerAuth,
} from '@modelcontextprotocol/express';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import type express from 'express';
import { SCOPE, publicUrl, resourceUrl, trustProxyHops } from './config.js';
import { oauthRouter } from './oauth/routes.js';
import { verifyAccessToken } from './oauth/verifier.js';
import { buildServer } from './tools/server.js';

// Params cannot be read at module load (deploy-time analysis), so everything that reads one is built on first use.
function lazy(build: () => express.RequestHandler): express.RequestHandler {
  let handler: express.RequestHandler | undefined;
  return (req, res, next) => {
    handler ??= build();
    return handler(req, res, next);
  };
}

const metadataRouter = lazy(() => {
  const issuer = publicUrl();
  return mcpAuthMetadataRouter({
    oauthMetadata: {
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      response_types_supported: ['code'],
    },
    resourceServerUrl: resourceUrl(),
    scopesSupported: [SCOPE],
  });
});

const bearerAuth = lazy(() =>
  requireBearerAuth({
    verifier: { verifyAccessToken },
    requiredScopes: [SCOPE],
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resourceUrl()),
    expectedResource: resourceUrl(),
  }),
);

// host 0.0.0.0 disables the SDK Host-header check: behind Firebase Hosting the Host header is not the public host, and every /mcp call needs a bearer token anyway.
export function createApp(): express.Express {
  const app = createMcpExpressApp({ host: '0.0.0.0' });
  app.set('trust proxy', (_address: string, hop: number) => hop < trustProxyHops());
  app.use(oauthRouter());
  // Must stay after oauthRouter(): the SDK router also serves /.well-known/oauth-authorization-server and would shadow ours.
  app.use(metadataRouter);
  const handle = toNodeHandler(createMcpHandler(buildServer));
  app.all('/mcp', bearerAuth, (req, res, next) => {
    handle(req, res, req.body).catch(next);
  });
  return app;
}

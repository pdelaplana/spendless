import { describe, expect, it, vi } from 'vitest';

vi.mock('./firebase.js', () => ({ db: {} }));
vi.mock('@sentry/node', () => ({ init: vi.fn(), captureException: vi.fn() }));

describe('index', () => {
  it('loads without MCP_PUBLIC_URL or APP_URL', async () => {
    vi.stubEnv('MCP_PUBLIC_URL', undefined);
    vi.stubEnv('APP_URL', undefined);
    const index = await import('./index.js');
    expect(index.mcp).toBeDefined();
    expect(index.mcpGetAuthorizationRequest).toBeDefined();
    expect(index.mcpDecideAuthorization).toBeDefined();
    expect(index.mcpListConnections).toBeDefined();
    expect(index.mcpRevokeConnection).toBeDefined();
  });
});

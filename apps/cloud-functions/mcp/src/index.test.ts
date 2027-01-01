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
  }, 20_000);
});

describe('scrubEvent', () => {
  it('removes the body, the cookies and the secret headers in any letter case', async () => {
    const { scrubEvent } = await import('./index.js');
    const event = scrubEvent({
      message: 'boom',
      request: {
        url: 'https://mcp.example.com/mcp',
        method: 'POST',
        data: '{"amount":12}',
        cookies: { session: 'abc' },
        headers: {
          Authorization: 'Bearer secret',
          COOKIE: 'session=abc',
          'content-type': 'application/json',
        },
      },
    });
    expect(event).toEqual({
      message: 'boom',
      request: {
        url: 'https://mcp.example.com/mcp',
        method: 'POST',
        headers: { 'content-type': 'application/json' },
      },
    });
  });

  it('is the beforeSend of Sentry', async () => {
    vi.resetModules();
    const { scrubEvent } = await import('./index.js');
    const Sentry = await import('@sentry/node');
    expect(Sentry.init).toHaveBeenCalledWith(expect.objectContaining({ beforeSend: scrubEvent }));
  });
});

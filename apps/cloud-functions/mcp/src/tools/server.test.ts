import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildServer, serverInfo } from './server.js';

afterEach(() => vi.unstubAllEnvs());

beforeEach(() => {
  vi.stubEnv('MCP_PUBLIC_URL', 'https://mcp.example.com');
  vi.stubEnv('APP_URL', 'https://app.example.com');
});

const context = (extra?: Record<string, unknown>) =>
  ({
    era: 'legacy',
    authInfo: extra && { token: 't', clientId: 'c', scopes: [], extra },
  }) as never;

const build = async (extra?: Record<string, unknown>) => buildServer(context(extra));

describe('buildServer', () => {
  it('throws when the auth info carries no uid', async () => {
    await expect(build()).rejects.toThrow();
    await expect(build({ uid: '' })).rejects.toThrow();
    await expect(build({ uid: 5 })).rejects.toThrow();
  });

  it('builds a server when the uid is present', async () => {
    expect(await build({ uid: 'user-1' })).toBeDefined();
  });
});

describe('serverInfo', () => {
  it('describes the server in one short line', () => {
    expect(serverInfo().description).toBe('Track expenses, budgets and spending progress');
  });

  it('points the icons at the public MCP address', () => {
    const info = serverInfo();
    expect(info.websiteUrl).toBe('https://app.example.com');
    expect(info.icons).toEqual([
      { src: 'https://mcp.example.com/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] },
      { src: 'https://mcp.example.com/icon-192.png', mimeType: 'image/png', sizes: ['192x192'] },
    ]);
  });

  it('puts MCP_ICON_URL first when it is set', () => {
    vi.stubEnv('MCP_ICON_URL', 'https://storage.googleapis.com/bucket/icon.png');
    expect(serverInfo().icons[0].src).toBe('https://storage.googleapis.com/bucket/icon.png');
  });
});

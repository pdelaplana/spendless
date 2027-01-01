import { afterEach, describe, expect, it, vi } from 'vitest';
import { appUrl, publicUrl, resourceUrl } from './config.js';

describe('config', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('builds the resource URL from MCP_PUBLIC_URL', () => {
    vi.stubEnv('MCP_PUBLIC_URL', 'https://mcp.example.com');
    expect(resourceUrl().href).toBe('https://mcp.example.com/mcp');
  });

  it('strips a trailing slash from the URLs', () => {
    vi.stubEnv('MCP_PUBLIC_URL', 'https://mcp.example.com/');
    vi.stubEnv('APP_URL', 'https://app.example.com/');
    expect(publicUrl()).toBe('https://mcp.example.com');
    expect(appUrl()).toBe('https://app.example.com');
    expect(resourceUrl().href).toBe('https://mcp.example.com/mcp');
  });
});

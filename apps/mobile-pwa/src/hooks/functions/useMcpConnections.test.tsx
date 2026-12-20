import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useMcpConnections, useMcpRevokeConnection } from './useMcpConnections';

const callable = vi.fn();
const httpsCallable = vi.fn(() => callable);
const logError = vi.fn();

vi.mock('firebase/functions', () => ({
  getFunctions: () => ({}),
  httpsCallable: (...args: unknown[]) => httpsCallable(...(args as [])),
}));

vi.mock('../logging', () => ({ useLogging: () => ({ logError }) }));

const connections = [
  { id: 'c1', clientName: 'Claude', createdAt: '2026-12-01T10:00:00.000Z', lastUsedAt: null },
];

const setup = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
};

describe('useMcpConnections', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('calls mcpListConnections and returns the connections', async () => {
    callable.mockResolvedValue({ data: { connections } });
    const { wrapper } = setup();

    const { result } = renderHook(() => useMcpConnections(), { wrapper });

    await waitFor(() => expect(result.current.data).toEqual(connections));
    expect(httpsCallable).toHaveBeenCalledWith(expect.anything(), 'mcpListConnections');
  });

  it('caches under the mcpConnections key', async () => {
    callable.mockResolvedValue({ data: { connections } });
    const { client, wrapper } = setup();

    const { result } = renderHook(() => useMcpConnections(), { wrapper });

    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(client.getQueryData(['mcpConnections'])).toEqual(connections);
  });
});

describe('useMcpRevokeConnection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('calls mcpRevokeConnection with the connection ID and invalidates the list', async () => {
    callable.mockResolvedValue({ data: { success: true } });
    const { client, wrapper } = setup();
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    const { result } = renderHook(() => useMcpRevokeConnection(), { wrapper });
    const data = await result.current.mutateAsync({ connectionId: 'c1' });

    expect(data).toEqual({ success: true });
    expect(httpsCallable).toHaveBeenCalledWith(expect.anything(), 'mcpRevokeConnection');
    expect(callable).toHaveBeenCalledWith({ connectionId: 'c1' });
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['mcpConnections'] }));
  });

  it('treats a not-found error as success and still invalidates the list', async () => {
    callable.mockRejectedValue({ code: 'functions/not-found' });
    const { client, wrapper } = setup();
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    const { result } = renderHook(() => useMcpRevokeConnection(), { wrapper });
    const data = await result.current.mutateAsync({ connectionId: 'c1' });

    expect(data).toEqual({ success: true });
    expect(logError).not.toHaveBeenCalled();
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['mcpConnections'] }));
  });

  it('logs and rethrows other errors', async () => {
    const error = { code: 'functions/internal' };
    callable.mockRejectedValue(error);
    const { wrapper } = setup();

    const { result } = renderHook(() => useMcpRevokeConnection(), { wrapper });

    await expect(result.current.mutateAsync({ connectionId: 'c1' })).rejects.toBe(error);
    await waitFor(() => expect(logError).toHaveBeenCalledWith(error));
  });
});

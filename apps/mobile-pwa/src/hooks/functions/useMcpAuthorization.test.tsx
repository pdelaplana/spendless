import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useMcpAuthorizationRequest, useMcpDecideAuthorization } from './useMcpAuthorization';

const callable = vi.fn();
const httpsCallable = vi.fn(() => callable);

vi.mock('firebase/functions', () => ({
  getFunctions: () => ({}),
  httpsCallable: (...args: unknown[]) => httpsCallable(...(args as [])),
}));

vi.mock('../logging', () => ({ useLogging: () => ({ logError: vi.fn() }) }));

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
);

describe('useMcpAuthorization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does not call the callable without a request ID', () => {
    const { result } = renderHook(() => useMcpAuthorizationRequest(undefined), { wrapper });

    expect(result.current.fetchStatus).toBe('idle');
    expect(callable).not.toHaveBeenCalled();
  });

  it('calls mcpGetAuthorizationRequest with the request ID', async () => {
    callable.mockResolvedValue({ data: { clientName: 'Claude', redirectHost: 'claude.ai' } });

    const { result } = renderHook(() => useMcpAuthorizationRequest('req1'), { wrapper });

    await waitFor(() =>
      expect(result.current.data).toEqual({
        clientName: 'Claude',
        redirectHost: 'claude.ai',
      }),
    );
    expect(httpsCallable).toHaveBeenCalledWith(expect.anything(), 'mcpGetAuthorizationRequest');
    expect(callable).toHaveBeenCalledWith({ requestId: 'req1' });
  });

  it('calls mcpDecideAuthorization with the request ID and decision', async () => {
    callable.mockResolvedValue({ data: { redirectUrl: 'https://claude.ai/cb' } });

    const { result } = renderHook(() => useMcpDecideAuthorization(), { wrapper });
    const data = await result.current.mutateAsync({ requestId: 'req1', approve: false });

    expect(data).toEqual({ redirectUrl: 'https://claude.ai/cb' });
    expect(httpsCallable).toHaveBeenCalledWith(expect.anything(), 'mcpDecideAuthorization');
    expect(callable).toHaveBeenCalledWith({ requestId: 'req1', approve: false });
  });
});

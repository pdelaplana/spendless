import * as Sentry from '@sentry/browser';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { useLogging } from '../logging';

export interface McpConnection {
  id: string;
  clientName: string;
  createdAt: string;
  lastUsedAt: string | null;
}

interface ListConnectionsResponse {
  connections: McpConnection[];
}

interface RevokeConnectionParams {
  connectionId: string;
}

interface RevokeConnectionResponse {
  success: boolean;
}

export const MCP_CONNECTIONS_QUERY_KEY = ['mcpConnections'];

const isNotFound = (error: unknown): boolean =>
  (error as { code?: string } | null)?.code === 'functions/not-found';

export function useMcpConnections() {
  return useQuery({
    queryKey: MCP_CONNECTIONS_QUERY_KEY,
    queryFn: async () => {
      return Sentry.startSpan({ name: 'useMcpConnections', attributes: {} }, async () => {
        const list = httpsCallable<undefined, ListConnectionsResponse>(
          getFunctions(),
          'mcpListConnections',
        );
        const response = await list();
        return response.data.connections;
      });
    },
    staleTime: 30 * 1000,
  });
}

export function useMcpRevokeConnection() {
  const queryClient = useQueryClient();
  const { logError } = useLogging();

  return useMutation({
    mutationFn: async (params: RevokeConnectionParams) => {
      return Sentry.startSpan({ name: 'useMcpRevokeConnection', attributes: {} }, async () => {
        const revoke = httpsCallable<RevokeConnectionParams, RevokeConnectionResponse>(
          getFunctions(),
          'mcpRevokeConnection',
        );
        try {
          const response = await revoke(params);
          return response.data;
        } catch (error) {
          if (isNotFound(error)) {
            return { success: true };
          }
          throw error;
        }
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: MCP_CONNECTIONS_QUERY_KEY });
    },
    onError: (error) => {
      logError(error);
    },
  });
}

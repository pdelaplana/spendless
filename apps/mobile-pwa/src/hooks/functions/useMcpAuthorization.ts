import * as Sentry from '@sentry/browser';
import { useMutation, useQuery } from '@tanstack/react-query';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { useLogging } from '../logging';

export interface McpAuthorizationRequest {
  clientName: string;
  redirectHost: string;
}

interface DecideAuthorizationParams {
  requestId: string;
  approve: boolean;
}

interface DecideAuthorizationResponse {
  redirectUrl: string;
}

export function useMcpAuthorizationRequest(requestId: string | undefined) {
  return useQuery({
    queryKey: ['mcpAuthorizationRequest', requestId],
    queryFn: async () => {
      return Sentry.startSpan({ name: 'useMcpAuthorizationRequest', attributes: {} }, async () => {
        const getRequest = httpsCallable<{ requestId: string }, McpAuthorizationRequest>(
          getFunctions(),
          'mcpGetAuthorizationRequest',
        );
        const response = await getRequest({ requestId: requestId as string });
        return response.data;
      });
    },
    enabled: !!requestId,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function useMcpDecideAuthorization() {
  const { logError } = useLogging();

  return useMutation({
    mutationFn: async (params: DecideAuthorizationParams) => {
      return Sentry.startSpan({ name: 'useMcpDecideAuthorization', attributes: {} }, async () => {
        const decide = httpsCallable<DecideAuthorizationParams, DecideAuthorizationResponse>(
          getFunctions(),
          'mcpDecideAuthorization',
        );
        const response = await decide(params);
        return response.data;
      });
    },
    onError: (error) => {
      logError(error);
    },
  });
}

import type { CallToolResult } from '@modelcontextprotocol/server';
import * as Sentry from '@sentry/node';

export const TOO_OLD = 'Older than 30 days. Older history needs premium.';
export const GENERIC_ERROR = 'Something went wrong. Try again later.';

export class ToolMessage extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolMessage';
  }
}

const errorResult = (text: string): CallToolResult => ({
  content: [{ type: 'text', text }],
  isError: true,
});

export async function toToolResult(
  toolName: string,
  fn: () => Promise<CallToolResult>,
): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof ToolMessage) return errorResult(error.message);
    Sentry.captureException(error, { tags: { tool: toolName } });
    return errorResult(GENERIC_ERROR);
  }
}

import type { CallToolResult } from '@modelcontextprotocol/server';

export class ToolMessage extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolMessage';
  }
}

export async function toToolResult(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof ToolMessage) {
      return { content: [{ type: 'text', text: error.message }], isError: true };
    }
    throw error;
  }
}

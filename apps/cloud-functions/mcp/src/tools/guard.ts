import type { CallToolResult } from '@modelcontextprotocol/server';
import { sha256 } from '../oauth/crypto.js';
import { allow } from '../oauth/rateLimit.js';
import { ToolMessage, toToolResult } from './errors.js';

export const TOOL_CALLS_PER_HOUR = 120;
export const RATE_LIMIT_MESSAGE = 'Too many requests. Try again later.';

export function guarded(
  uid: string,
  toolName: string,
  fn: () => Promise<CallToolResult>,
): Promise<CallToolResult> {
  return toToolResult(toolName, async () => {
    if (!(await allow(`tools:${sha256(uid)}`, TOOL_CALLS_PER_HOUR, 3600))) {
      throw new ToolMessage(RATE_LIMIT_MESSAGE);
    }
    return fn();
  });
}

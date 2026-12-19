import { describe, expect, it } from 'vitest';
import { ToolMessage, toToolResult } from './errors.js';

describe('toToolResult', () => {
  it('returns the result of the function', async () => {
    const result = { content: [{ type: 'text' as const, text: 'ok' }] };
    expect(await toToolResult(async () => result)).toBe(result);
  });

  it('maps a ToolMessage to an error result', async () => {
    const result = await toToolResult(async () => {
      throw new ToolMessage('Nope');
    });
    expect(result).toEqual({ content: [{ type: 'text', text: 'Nope' }], isError: true });
  });

  it('rethrows other errors', async () => {
    await expect(
      toToolResult(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
  });
});

import * as Sentry from '@sentry/node';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolMessage, toToolResult } from './errors.js';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));

beforeEach(() => {
  vi.mocked(Sentry.captureException).mockClear();
});

describe('toToolResult', () => {
  it('returns the result of the function', async () => {
    const result = { content: [{ type: 'text' as const, text: 'ok' }] };
    expect(await toToolResult('add_expense', async () => result)).toBe(result);
  });

  it('maps a ToolMessage to an error result and does not report it', async () => {
    const result = await toToolResult('add_expense', async () => {
      throw new ToolMessage('Nope');
    });
    expect(result).toEqual({ content: [{ type: 'text', text: 'Nope' }], isError: true });
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  it('reports other errors with the tool name and returns a generic message', async () => {
    const error = new Error('projects/secret-id/databases/(default) failed');
    const result = await toToolResult('add_expense', async () => {
      throw error;
    });
    expect(result).toEqual({
      content: [{ type: 'text', text: 'Something went wrong. Try again later.' }],
      isError: true,
    });
    expect(JSON.stringify(result)).not.toContain('secret-id');
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    expect(Sentry.captureException).toHaveBeenCalledWith(error, {
      tags: { tool: 'add_expense' },
    });
  });
});

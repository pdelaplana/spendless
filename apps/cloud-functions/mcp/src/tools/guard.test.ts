import * as Sentry from '@sentry/node';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const allow = vi.hoisted(() => vi.fn());
vi.mock('../oauth/rateLimit.js', () => ({ allow }));
vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));

import { sha256 } from '../oauth/crypto.js';
import { ToolMessage } from './errors.js';
import { guarded } from './guard.js';

const ok = { content: [{ type: 'text' as const, text: 'ok' }] };

const GENERIC = {
  content: [{ type: 'text', text: 'Something went wrong. Try again later.' }],
  isError: true,
};

beforeEach(() => {
  allow.mockReset();
  vi.mocked(Sentry.captureException).mockClear();
});

describe('guarded', () => {
  it('asks for 120 calls per hour on a hashed key, then runs the function', async () => {
    allow.mockResolvedValue(true);
    const fn = vi.fn(async () => ok);
    expect(await guarded('user-1', 'list_tags', fn)).toBe(ok);
    expect(allow).toHaveBeenCalledWith(`tools:${sha256('user-1')}`, 120, 3600);
  });

  it('returns the rate message and does not run the function when refused', async () => {
    allow.mockResolvedValue(false);
    const fn = vi.fn(async () => ok);
    expect(await guarded('user-1', 'list_tags', fn)).toEqual({
      content: [{ type: 'text', text: 'Too many requests. Try again later.' }],
      isError: true,
    });
    expect(fn).not.toHaveBeenCalled();
  });

  it('reports an error of the limiter, returns the generic message and does not run the function', async () => {
    const error = new Error('down');
    allow.mockRejectedValue(error);
    const fn = vi.fn(async () => ok);
    expect(await guarded('user-1', 'list_tags', fn)).toEqual(GENERIC);
    expect(fn).not.toHaveBeenCalled();
    expect(Sentry.captureException).toHaveBeenCalledWith(error, { tags: { tool: 'list_tags' } });
  });

  it('hides the text of an unexpected error of the function and reports it once', async () => {
    allow.mockResolvedValue(true);
    const result = await guarded('user-1', 'list_tags', async () => {
      throw new Error('projects/secret-id/databases/(default)/documents');
    });
    expect(result).toEqual(GENERIC);
    expect(JSON.stringify(result)).not.toContain('secret-id');
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
  });

  it('maps a ToolMessage of the function to an error result', async () => {
    allow.mockResolvedValue(true);
    const result = await guarded('user-1', 'list_tags', async () => {
      throw new ToolMessage('Nope');
    });
    expect(result).toEqual({ content: [{ type: 'text', text: 'Nope' }], isError: true });
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });
});

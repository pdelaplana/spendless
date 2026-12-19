import { beforeEach, describe, expect, it, vi } from 'vitest';

const allow = vi.hoisted(() => vi.fn());
vi.mock('../oauth/rateLimit.js', () => ({ allow }));

import { sha256 } from '../oauth/crypto.js';
import { ToolMessage } from './errors.js';
import { guarded } from './guard.js';

const ok = { content: [{ type: 'text' as const, text: 'ok' }] };

beforeEach(() => {
  allow.mockReset();
});

describe('guarded', () => {
  it('asks for 120 calls per hour on a hashed key, then runs the function', async () => {
    allow.mockResolvedValue(true);
    const fn = vi.fn(async () => ok);
    expect(await guarded('user-1', fn)).toBe(ok);
    expect(allow).toHaveBeenCalledWith(`tools:${sha256('user-1')}`, 120, 3600);
  });

  it('returns the rate message and does not run the function when refused', async () => {
    allow.mockResolvedValue(false);
    const fn = vi.fn(async () => ok);
    expect(await guarded('user-1', fn)).toEqual({
      content: [{ type: 'text', text: 'Too many requests. Try again later.' }],
      isError: true,
    });
    expect(fn).not.toHaveBeenCalled();
  });

  it('propagates an error of the limiter and does not run the function', async () => {
    allow.mockRejectedValue(new Error('down'));
    const fn = vi.fn(async () => ok);
    await expect(guarded('user-1', fn)).rejects.toThrow('down');
    expect(fn).not.toHaveBeenCalled();
  });

  it('maps a ToolMessage of the function to an error result', async () => {
    allow.mockResolvedValue(true);
    const result = await guarded('user-1', async () => {
      throw new ToolMessage('Nope');
    });
    expect(result.isError).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import { SERVER_INSTRUCTIONS } from './instructions.js';
import { CATEGORIES } from './schemas.js';

describe('SERVER_INSTRUCTIONS', () => {
  it('stays short enough to read on every session', () => {
    expect(SERVER_INSTRUCTIONS.length).toBeLessThanOrEqual(2600);
  });

  it.each([
    ...CATEGORIES,
    'list_tags',
    'list_expenses',
    'add_expenses',
    'update_expense',
    'balancePending',
    'nextCursor',
    '3 days',
    'one time',
    'YYYY-MM-DD',
  ])('contains %s', (phrase) => {
    expect(SERVER_INSTRUCTIONS).toContain(phrase);
  });

  it('never offers a delete tool', () => {
    expect(SERVER_INSTRUCTIONS).toMatch(/no tool to delete/i);
  });
});

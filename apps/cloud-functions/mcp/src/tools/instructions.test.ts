import { describe, expect, it } from 'vitest';
import { SERVER_INSTRUCTIONS } from './instructions.js';
import { CATEGORIES } from './schemas.js';

const section = (label: string) => {
  const parts = SERVER_INSTRUCTIONS.split(/\n\n/);
  const found = parts.find((part) => part.startsWith(label));
  if (!found) throw new Error(`missing section ${label}`);
  return found;
};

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
    'utcOffsetMinutes',
  ])('contains %s', (phrase) => {
    expect(SERVER_INSTRUCTIONS).toContain(phrase);
  });

  it('puts the match rule in the statement part and the mood question in the mood part', () => {
    expect(section('Statement file')).toContain('3 days');
    expect(section('Mood')).toContain('one time');
    expect(section('Mood')).not.toContain('3 days');
    expect(section('Statement file')).not.toContain('one time');
  });

  it('widens the list_expenses range by the 3 days that matching allows', () => {
    expect(section('Statement file')).toContain(
      'from 3 days before the first date of the file to 3 days after its last date',
    );
  });

  it('tells the assistant where to read the currency', () => {
    expect(section('Statement file')).toMatch(/get_progress \(currency\)/);
  });

  it('never offers a delete tool', () => {
    expect(SERVER_INSTRUCTIONS).toMatch(/no tool to delete/i);
  });
});

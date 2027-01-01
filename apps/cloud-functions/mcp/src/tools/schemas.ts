import { z } from 'zod';

export const CATEGORIES = [
  'need',
  'want',
  'rituals',
  'culture',
  'connections',
  'unexpected',
] as const;

export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABELS: Record<Category, string> = {
  need: 'Essentials',
  want: 'Rewards',
  rituals: 'Rituals',
  culture: 'Growth',
  connections: 'Connections',
  unexpected: 'Unexpected',
};

export const MOODS = ['happy', 'neutral', 'sad', 'angry', 'stressed', 'tired'] as const;

export type Mood = (typeof MOODS)[number];

export const MOOD_CONTEXTS = [
  'Celebrating a win',
  'Great news',
  'Treating the crew',
  'Feeling myself',
  'Sun is out',
  'Spontaneous adventure',
  'Finally off the clock',
  'Giving back',
  'Just because',
  'Rough day at work',
  'Buried in emails',
  'Family drama',
  'Health scare',
  'Running late',
  'Financial pressure',
  'Endless to-do list',
  'Information overload',
  'Crowded environment',
  'Recharging social battery',
  'Late night/Early morning',
  'Physical burnout',
  'Deciding is too hard',
  'Can’t be bothered to cook',
  'Screen fatigue',
  'Post-travel exhaustion',
  'The 3PM slump',
  'Lonely night in',
  'Feeling misunderstood',
  'Missing home',
  'Bad breakup',
  'Grieving a loss',
  'Seasonal blues',
  'Disappointed by someone',
  'Filling a quiet house',
  'Argument with partner',
  'Traffic was a nightmare',
  'Felt disrespected',
  'Technical difficulties',
  'Unfair situation',
  'Venting frustrations',
  'Spite purchase',
  'Just another Tuesday',
  'Grocery run',
  'Auto-pay/Subscription',
  'Sticking to the plan',
  'Replacing the basics',
  'Housekeeping',
  'Routine maintenance',
] as const;

export const roundMoney = (value: number) => {
  const text = String(value);
  if (text.includes('e')) return Math.round(value * 100) / 100;
  return Math.round(Number(`${text}e2`)) / 100;
};

export const cleanTags = (tags: string[]) => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of tags) {
    const tag = raw.trim();
    const key = tag.toLowerCase();
    if (tag === '' || seen.has(key)) continue;
    seen.add(key);
    result.push(tag);
  }
  return result;
};

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

const isRealDay = (year: string, month: string, day: string) => {
  const probe = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return (
    probe.getUTCFullYear() === Number(year) &&
    probe.getUTCMonth() === Number(month) - 1 &&
    probe.getUTCDate() === Number(day)
  );
};

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export const parseExpenseDate = (value: string, offsetMinutes = 0): Date | null => {
  const dateOnly = DATE_ONLY.exec(value);
  if (dateOnly) {
    const [, year, month, day] = dateOnly;
    if (!isRealDay(year, month, day)) return null;
    const localNoon = Date.UTC(Number(year), Number(month) - 1, Number(day), 12);
    return new Date(localNoon - offsetMinutes * MINUTE_MS);
  }
  const dateTime = DATE_TIME.exec(value);
  if (!dateTime) return null;
  const [, year, month, day] = dateTime;
  if (!isRealDay(year, month, day)) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

export const isDateOnly = (value: string) => DATE_ONLY.test(value);

export const DATE_FORMAT_MESSAGE =
  'Use YYYY-MM-DD or an ISO 8601 date-time with an offset, for example 2026-12-03';
export const DATE_WINDOW_MESSAGE = 'must be within the last 5 years and at most 2 days ahead';

const MAX_AMOUNT = 1_000_000_000;

export const utcOffsetMinutes = z
  .number()
  .int()
  .min(-720)
  .max(840)
  .optional()
  .describe(
    "The user's current UTC offset in minutes, for example 600 for UTC+10 or -300 for UTC-5. Send it with every date.",
  );

const localDate = (instant: number, offsetMinutes: number) =>
  new Date(instant + offsetMinutes * MINUTE_MS).toISOString().slice(0, 10);

const withinWindow = (date: Date, now: number) => {
  const oldest = new Date(now);
  oldest.setUTCFullYear(oldest.getUTCFullYear() - 5);
  return date.getTime() <= now + 2 * DAY_MS && date.getTime() >= oldest.getTime();
};

// A date-only value is local noon, except that today never goes past now, so it does not count as scheduled.
export const storedDate = (value: string, offsetMinutes: number, now: number): Date | null => {
  const parsed = parseExpenseDate(value, offsetMinutes);
  if (!parsed) return null;
  const isLocalToday = isDateOnly(value) && value === localDate(now, offsetMinutes);
  const stored = isLocalToday ? new Date(Math.min(parsed.getTime(), now)) : parsed;
  return withinWindow(stored, now) ? stored : null;
};

const dateText = (description: string) =>
  z
    .string()
    .refine((value) => parseExpenseDate(value) !== null, DATE_FORMAT_MESSAGE)
    .describe(description);

export const expenseDate = dateText(
  'Local date of the purchase as YYYY-MM-DD, or a full ISO 8601 date-time with offset. Must be within the last 5 years and at most 2 days ahead. Omit for now.',
);

export const lineDate = dateText("The line's date as YYYY-MM-DD.");

type WithStoredDate<T> = Omit<T, 'date' | 'utcOffsetMinutes'> & { date?: Date };

const withStoredDate = <T extends { date?: string; utcOffsetMinutes?: number }>(
  input: T,
  ctx: z.RefinementCtx,
): WithStoredDate<T> => {
  const { date, utcOffsetMinutes: offset = 0, ...rest } = input;
  if (date === undefined) return rest;
  const stored = storedDate(date, offset, Date.now());
  if (!stored) {
    ctx.addIssue({ code: 'custom', path: ['date'], message: DATE_WINDOW_MESSAGE });
    return z.NEVER;
  }
  return { ...rest, date: stored };
};

export const expenseFields = {
  amount: z
    .number()
    .transform(roundMoney)
    .pipe(z.number().min(0.01).max(MAX_AMOUNT))
    .describe('Amount in the account currency, from 0.01 to 1000000000. Rounded to 2 decimals.'),
  description: z.string().trim().min(3).max(100),
  category: z
    .enum(CATEGORIES)
    .describe(
      'need = Essentials, want = Rewards, rituals = Rituals, culture = Growth, connections = Connections, unexpected = Unexpected',
    ),
  date: expenseDate.optional(),
  wallet: z.string().optional().describe('Wallet name. Omit for the default wallet.'),
  notes: z.string().max(500).optional(),
  tags: z
    .array(z.string())
    .max(10)
    .transform(cleanTags)
    .pipe(z.array(z.string().max(30)).max(3))
    .optional()
    .describe('At most 3 tags of at most 30 characters each.'),
  mood: z.enum(MOODS).optional(),
  moodContexts: z.array(z.enum(MOOD_CONTEXTS)).optional(),
  satisfactionRating: z.number().int().min(0).max(5).optional(),
  necessityRating: z.number().int().min(0).max(5).optional(),
};

export const unknownFields = (keys: string[]) =>
  `Unknown field${keys.length > 1 ? 's' : ''}: ${keys.join(', ')}.`;

export const strictFields = <T extends z.ZodRawShape>(shape: T) =>
  z.strictObject(shape, {
    error: (issue) => (issue.code === 'unrecognized_keys' ? unknownFields(issue.keys) : undefined),
  });

export const hasMoodForContexts = (input: { mood?: Mood; moodContexts?: string[] }) =>
  !input.moodContexts?.length || input.mood !== undefined;

export const MOOD_RULE = { path: ['moodContexts'], message: 'needs mood' };

export const expenseInput = strictFields({ ...expenseFields, utcOffsetMinutes })
  .refine(hasMoodForContexts, MOOD_RULE)
  .transform(withStoredDate);

export type ExpenseInput = z.output<typeof expenseInput>;

export const expenseUpdateInput = strictFields({
  expenseId: z
    .string()
    .min(1)
    .max(128)
    .refine((id) => !id.includes('/') && id !== '.' && id !== '..', 'invalid expense id')
    .describe('The id returned by add_expense or list_expenses.'),
  ...z.object(expenseFields).partial().shape,
  utcOffsetMinutes,
})
  .refine(
    (input) => Object.keys(input).some((key) => key !== 'expenseId' && key !== 'utcOffsetMinutes'),
    { message: 'Nothing to update.' },
  )
  .transform(withStoredDate);

export type ExpenseUpdateInput = z.output<typeof expenseUpdateInput>;

import type { McpServer } from '@modelcontextprotocol/server';
import { FieldPath, type Query } from 'firebase-admin/firestore';
import { z } from 'zod';
import { type Wallet, loadContext, loadPeriodWallets } from '../data/context.js';
import { type SpendDoc, toExpense } from '../data/spending.js';
import { db } from '../firebase.js';
import { expenseOutput } from './addExpense.js';
import { ToolMessage, toToolResult } from './errors.js';
import { CATEGORIES, MOODS, parseExpenseDate } from './schemas.js';

const description =
  'Lists expenses, newest first. With no dates it lists the current period; use from and to to read other dates, for example to compare a bank statement with the app. ' +
  'If nextCursor is not null, call again with that cursor and read every page before you say that an expense is missing.';

const HISTORY_NOTE = 'History older than 30 days needs premium.';
const NO_PERIOD_NOTE = 'No open period. Give a date range to read older expenses.';
const BAD_CURSOR = 'Invalid cursor. Start again without a cursor.';
const MAX_WALLET_IDS = 30;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

const rangeDate = (edge: 'start' | 'end') =>
  z
    .string()
    .describe(
      edge === 'start'
        ? 'First day or moment to include, as YYYY-MM-DD (from 00:00 UTC) or an ISO 8601 date-time with offset.'
        : 'Last day or moment to include, as YYYY-MM-DD (until 23:59:59.999 UTC) or an ISO 8601 date-time with offset.',
    )
    .transform((value, ctx) => {
      const parsed = parseExpenseDate(value);
      if (!parsed) {
        ctx.addIssue({
          code: 'custom',
          message: 'Use YYYY-MM-DD or an ISO 8601 date-time with an offset, for example 2026-12-03',
        });
        return z.NEVER;
      }
      if (DATE_ONLY.test(value)) {
        if (edge === 'start') parsed.setUTCHours(0, 0, 0, 0);
        else parsed.setUTCHours(23, 59, 59, 999);
      }
      return parsed;
    });

const inputSchema = z
  .object({
    from: rangeDate('start').optional(),
    to: rangeDate('end').optional(),
    category: z.enum(CATEGORIES).optional(),
    walletName: z.string().optional().describe('Only expenses of the wallet with this name.'),
    limit: z.number().int().min(1).max(100).default(20),
    cursor: z.string().max(300).optional().describe('The nextCursor of the previous page.'),
  })
  .refine((input) => !input.from || !input.to || input.from <= input.to, {
    path: ['from'],
    message: 'from must not be after to',
  });

const outputSchema = z.object({
  expenses: z.array(expenseOutput),
  nextCursor: z.string().nullable(),
  note: z.string().optional(),
});

const encodeCursor = (id: string) => Buffer.from(id, 'utf8').toString('base64url');

const decodeCursor = (cursor: string) => {
  const id = Buffer.from(cursor, 'base64url').toString('utf8');
  const valid =
    id.length >= 1 && id.length <= 128 && !id.includes('/') && encodeCursor(id) === cursor;
  if (!valid) throw new ToolMessage(BAD_CURSOR);
  return id;
};

const normalize = (doc: Partial<SpendDoc>): SpendDoc =>
  ({
    ...doc,
    notes: doc.notes ?? '',
    tags: doc.tags ?? [],
    emotionalState: MOODS.includes(doc.emotionalState as (typeof MOODS)[number])
      ? doc.emotionalState
      : 'neutral',
    emotionalContext: doc.emotionalContext ?? [],
    satisfactionRating: doc.satisfactionRating ?? 0,
    necessityRating: doc.necessityRating ?? 0,
  }) as SpendDoc;

const sameName = (wallet: Wallet, wanted: string) =>
  wallet.name.trim().toLowerCase() === wanted.toLowerCase();

const toDate = (value: unknown) => (value as { toDate: () => Date }).toDate();

async function loadRangeWallets(uid: string, lower: Date | null, upper: Date | null) {
  const periods = await db.collection(`accounts/${uid}/periods`).orderBy('startAt', 'desc').get();
  const wanted = periods.docs.filter((doc) => {
    const data = doc.data();
    if (data.closedAt == null) return true;
    return (!upper || toDate(data.startAt) <= upper) && (!lower || toDate(data.endAt) >= lower);
  });
  const lists = await Promise.all(wanted.map((doc) => loadPeriodWallets(uid, doc.id)));
  return lists.flat();
}

const reply = (result: z.infer<typeof outputSchema>) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(result) }],
  structuredContent: result,
});

export function registerListExpenses(server: McpServer, uid: string) {
  server.registerTool(
    'list_expenses',
    {
      title: 'List expenses',
      description,
      inputSchema,
      outputSchema,
      annotations: { title: 'List expenses', readOnlyHint: true, openWorldHint: false },
    },
    (input) =>
      toToolResult(async () => {
        const ctx = await loadContext(uid);
        const { historyStart, period } = ctx;
        const ranged = input.from !== undefined || input.to !== undefined;

        if (!ranged && !period)
          return reply({ expenses: [], nextCursor: null, note: NO_PERIOD_NOTE });
        if (historyStart && input.to && input.to < historyStart) {
          return reply({ expenses: [], nextCursor: null, note: HISTORY_NOTE });
        }
        const cursorId = input.cursor === undefined ? null : decodeCursor(input.cursor);

        let lower = input.from ?? null;
        let note: string | undefined;
        if (historyStart && (!lower || lower < historyStart)) {
          if (lower || (!ranged && period && period.startAt < historyStart)) note = HISTORY_NOTE;
          lower = historyStart;
        }

        const walletNames: Record<string, string> = Object.fromEntries(
          ctx.wallets.map((wallet) => [wallet.id, wallet.name]),
        );
        let walletIds: string[] | null = null;
        if (input.walletName !== undefined) {
          const wanted = input.walletName.trim();
          const candidates = ranged
            ? await loadRangeWallets(uid, lower, input.to ?? null)
            : ctx.wallets;
          for (const wallet of candidates) walletNames[wallet.id] = wallet.name;
          walletIds = candidates.filter((wallet) => sameName(wallet, wanted)).map((w) => w.id);
          if (walletIds.length === 0) {
            const names = [...new Set(candidates.map((wallet) => wallet.name))];
            throw new ToolMessage(`No wallet named "${wanted}". Wallets: ${names.join(', ')}`);
          }
          if (walletIds.length > MAX_WALLET_IDS) {
            throw new ToolMessage('Too many wallets match. Use a shorter date range.');
          }
        }

        const spending = db.collection(`accounts/${uid}/spending`);
        let query: Query = spending;
        if (!ranged && period) query = query.where('periodId', '==', period.id);
        if (input.category) query = query.where('category', '==', input.category);
        if (walletIds) query = query.where('walletId', 'in', walletIds);
        if (lower) query = query.where('date', '>=', lower);
        if (input.to) query = query.where('date', '<=', input.to);
        query = query.orderBy('date', 'desc').orderBy(FieldPath.documentId(), 'desc');
        if (cursorId !== null) {
          const cursorDoc = await spending.doc(cursorId).get();
          if (!cursorDoc.exists) throw new ToolMessage(BAD_CURSOR);
          query = query.startAfter(cursorDoc);
        }
        const snapshot = await query.limit(input.limit + 1).get();

        const page = snapshot.docs.slice(0, input.limit);
        const docs = page.map((doc) => ({ id: doc.id, doc: normalize(doc.data() as SpendDoc) }));

        const unknownPeriods = new Set(
          docs.filter(({ doc }) => !(doc.walletId in walletNames)).map(({ doc }) => doc.periodId),
        );
        const extra = await Promise.all(
          [...unknownPeriods].map((periodId) => loadPeriodWallets(uid, periodId)),
        );
        for (const wallet of extra.flat()) walletNames[wallet.id] ??= wallet.name;

        const last = page.at(-1);
        const hasMore = snapshot.docs.length > input.limit;
        return reply({
          expenses: docs.map(({ id, doc }) => toExpense(id, doc, walletNames)) as z.infer<
            typeof outputSchema
          >['expenses'],
          nextCursor: hasMore && last ? encodeCursor(last.id) : null,
          ...(note ? { note } : {}),
        });
      }),
  );
}

import type { McpServer } from '@modelcontextprotocol/server';
import { type DocumentSnapshot, FieldPath, type Query } from 'firebase-admin/firestore';
import { z } from 'zod';
import { type Wallet, loadContext, loadPeriodWallets } from '../data/context.js';
import { type SpendDoc, toExpense } from '../data/spending.js';
import { db } from '../firebase.js';
import { expenseOutput } from './addExpense.js';
import { ToolMessage } from './errors.js';
import { guarded } from './guard.js';
import {
  CATEGORIES,
  DATE_FORMAT_MESSAGE,
  isDateOnly,
  parseExpenseDate,
  utcOffsetMinutes,
} from './schemas.js';

const description =
  'Lists expenses, newest first. With no dates it lists the current period; use from and to to read other dates, for example to compare a bank statement with the app. ' +
  'If nextCursor is not null, call again with that cursor and read every page before you say that an expense is missing.';

const HISTORY_NOTE = 'History older than 30 days needs premium.';
const NO_PERIOD_NOTE = 'No open period. Give a date range to read older expenses.';
const BAD_CURSOR = 'Invalid cursor. Start again without a cursor.';
const WALLET_IDS_PER_QUERY = 30;
const MAX_WALLET_IDS = 90;
const MAX_WALLET_PERIODS = 60;
const HALF_DAY_MS = 12 * 60 * 60 * 1000;

const rangeDate = (description: string) =>
  z
    .string()
    .refine((value) => parseExpenseDate(value) !== null, DATE_FORMAT_MESSAGE)
    .describe(description);

const rangeEdge = (value: string | undefined, edge: 'start' | 'end', offsetMinutes: number) => {
  if (value === undefined) return undefined;
  const parsed = parseExpenseDate(value, offsetMinutes) as Date;
  if (!isDateOnly(value)) return parsed;
  const shift = edge === 'start' ? -HALF_DAY_MS : HALF_DAY_MS - 1;
  return new Date(parsed.getTime() + shift);
};

const inputSchema = z
  .object({
    from: rangeDate(
      'First day or moment to include, as YYYY-MM-DD (from the start of that day for the user) or an ISO 8601 date-time with offset.',
    ).optional(),
    to: rangeDate(
      'Last day or moment to include, as YYYY-MM-DD (until the end of that day for the user) or an ISO 8601 date-time with offset.',
    ).optional(),
    category: z.enum(CATEGORIES).optional(),
    walletName: z.string().optional().describe('Only expenses of the wallet with this name.'),
    limit: z.number().int().min(1).max(100).default(20),
    cursor: z.string().max(300).optional().describe('The nextCursor of the previous page.'),
    utcOffsetMinutes,
  })
  .transform(({ utcOffsetMinutes: offset = 0, ...input }) => ({
    ...input,
    from: rangeEdge(input.from, 'start', offset),
    to: rangeEdge(input.to, 'end', offset),
  }))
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
    id.length >= 1 &&
    id.length <= 128 &&
    !id.includes('/') &&
    id !== '.' &&
    id !== '..' &&
    !/^__.*__$/.test(id) &&
    encodeCursor(id) === cursor;
  if (!valid) throw new ToolMessage(BAD_CURSOR);
  return id;
};

const sameName = (wallet: Wallet, wanted: string) =>
  wallet.name.trim().toLowerCase() === wanted.toLowerCase();

async function loadRangeWallets(uid: string) {
  const periods = await db
    .collection(`accounts/${uid}/periods`)
    .orderBy('startAt', 'desc')
    .limit(MAX_WALLET_PERIODS + 1)
    .get();
  const searched = periods.docs.slice(0, MAX_WALLET_PERIODS);
  const lists = await Promise.all(searched.map((doc) => loadPeriodWallets(uid, doc.id)));
  return { wallets: lists.flat(), truncated: periods.docs.length > MAX_WALLET_PERIODS };
}

const chunk = <T>(items: T[], size: number) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
    items.slice(i * size, (i + 1) * size),
  );

type Row = { id: string; data: () => unknown };

const rowOrder = (a: Row, b: Row) => {
  const left = (a.data() as SpendDoc).date;
  const right = (b.data() as SpendDoc).date;
  return (
    right.seconds - left.seconds ||
    right.nanoseconds - left.nanoseconds ||
    Buffer.compare(Buffer.from(b.id, 'utf8'), Buffer.from(a.id, 'utf8'))
  );
};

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
      guarded(uid, 'list_expenses', async () => {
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
          if (ranged || (period && period.startAt < historyStart)) note = HISTORY_NOTE;
          lower = historyStart;
        }

        const walletNames: Record<string, string> = Object.fromEntries(
          ctx.wallets.map((wallet) => [wallet.id, wallet.name]),
        );
        let walletIds: string[] | null = null;
        if (input.walletName !== undefined) {
          const wanted = input.walletName.trim();
          const searched = ranged
            ? await loadRangeWallets(uid)
            : { wallets: ctx.wallets, truncated: false };
          const candidates = searched.wallets;
          for (const wallet of candidates) walletNames[wallet.id] = wallet.name;
          walletIds = candidates.filter((wallet) => sameName(wallet, wanted)).map((w) => w.id);
          if (walletIds.length === 0) {
            const names = [...new Set(candidates.map((wallet) => wallet.name))];
            const suffix = searched.truncated
              ? ` Only the ${MAX_WALLET_PERIODS} newest periods were searched.`
              : '';
            throw new ToolMessage(
              `No wallet named "${wanted}". Wallets: ${names.join(', ')}${suffix}`,
            );
          }
          if (walletIds.length > MAX_WALLET_IDS) {
            throw new ToolMessage(
              'Too many wallets match. Leave out walletName and filter the result yourself.',
            );
          }
        }

        const spending = db.collection(`accounts/${uid}/spending`);
        let cursorDoc: DocumentSnapshot | null = null;
        if (cursorId !== null) {
          const found = await spending.doc(cursorId).get();
          if (!found.exists) throw new ToolMessage(BAD_CURSOR);
          cursorDoc = found;
        }
        const buildQuery = (idsForQuery: string[] | null) => {
          let query: Query = db.collection(`accounts/${uid}/spending`);
          if (!ranged && period) query = query.where('periodId', '==', period.id);
          if (input.category) query = query.where('category', '==', input.category);
          if (idsForQuery) query = query.where('walletId', 'in', idsForQuery);
          if (lower) query = query.where('date', '>=', lower);
          if (input.to) query = query.where('date', '<=', input.to);
          query = query.orderBy('date', 'desc').orderBy(FieldPath.documentId(), 'desc');
          if (cursorDoc) query = query.startAfter(cursorDoc);
          return query.limit(input.limit + 1);
        };
        const groups = walletIds ? chunk(walletIds, WALLET_IDS_PER_QUERY) : [null];
        const results = await Promise.all(groups.map((group) => buildQuery(group).get()));
        const merged = results
          .flatMap((r) => r.docs)
          .sort(rowOrder)
          .slice(0, input.limit + 1);
        const snapshot = { docs: merged };

        const page = snapshot.docs.slice(0, input.limit);
        const docs = page.map((doc) => ({ id: doc.id, doc: doc.data() as SpendDoc }));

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

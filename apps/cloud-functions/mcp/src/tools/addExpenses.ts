import type { McpServer } from '@modelcontextprotocol/server';
import * as Sentry from '@sentry/node';
import { z } from 'zod';
import { type Wallet, loadContext } from '../data/context.js';
import { type SpendDoc, buildSpendDoc, toExpense } from '../data/spending.js';
import { recomputeWalletBalance, resolveWallet, walletSummary } from '../data/wallets.js';
import { db } from '../firebase.js';
import { TOO_OLD, ToolMessage } from './errors.js';
import { guarded } from './guard.js';
import {
  CATEGORIES,
  DATE_WINDOW_MESSAGE,
  MOODS,
  MOOD_RULE,
  expenseFields,
  hasMoodForContexts,
  lineDate,
  storedDate,
  strictFields,
  unknownFields,
  utcOffsetMinutes,
} from './schemas.js';

const MAX_LINES = 100;

const description =
  'Saves several expenses at once into the current spending period. Use it only for statement lines that the user approved. ' +
  'Each line has the fields amount, description, category, date, wallet, notes, tags, mood, moodContexts, satisfactionRating and necessityRating, as in add_expense. ' +
  'Every line needs a date and keeps it, also when it is before the start of the period. ' +
  'Before you call it, show the user the list of lines to add and wait for approval. ' +
  'Tag each line as for one expense, with at most 3 tags. ' +
  'Do not ask how each purchase felt. ' +
  'If a wallet has balancePending true, its lines are saved and must not be saved again; the balance updates the next time the app changes that wallet.';

const lineFields = { ...expenseFields, date: lineDate };

const lineSchema = strictFields(lineFields).refine(hasMoodForContexts, MOOD_RULE);

const { $schema: _schema, ...publishedLine } = z.toJSONSchema(z.object(lineFields).partial(), {
  io: 'input',
});

// Each line is checked in the handler, so one bad line is skipped and does not refuse the call.
const inputSchema = z.object({
  expenses: z.array(z.unknown().meta(publishedLine)).min(1).max(MAX_LINES),
  utcOffsetMinutes,
});

const outputSchema = z.object({
  saved: z.array(
    z.object({
      id: z.string(),
      date: z.string(),
      amount: z.number(),
      description: z.string(),
      category: z.enum(CATEGORIES),
      categoryLabel: z.string(),
      wallet: z.string(),
      notes: z.string(),
      tags: z.array(z.string()),
      mood: z.enum(MOODS),
      moodContexts: z.array(z.string()),
      satisfactionRating: z.number(),
      necessityRating: z.number(),
    }),
  ),
  skipped: z.array(z.object({ index: z.number(), reason: z.string() })),
  wallets: z.array(
    z.object({
      name: z.string(),
      limit: z.number().nullable(),
      spent: z.number().nullable(),
      available: z.number().nullable(),
      balancePending: z.boolean(),
    }),
  ),
});

const reasonFor = (error: z.ZodError) => {
  const unknown = error.issues.find((issue) => issue.code === 'unrecognized_keys');
  if (unknown) return unknownFields(unknown.keys);
  const issue = error.issues[0];
  const field = issue.path.join('.');
  const raw = issue as { code: string; origin?: string; minimum?: unknown; maximum?: unknown };
  let text = issue.message;
  if (raw.code === 'invalid_type' && issue.input === undefined) {
    text = 'is required';
  } else if (raw.code === 'too_small' && raw.origin === 'string') {
    text = `must have at least ${raw.minimum} characters`;
  } else if (raw.code === 'too_big' && raw.origin === 'string') {
    text = `must have at most ${raw.maximum} characters`;
  } else if (raw.code === 'too_small' && raw.origin === 'number') {
    text = `must be at least ${raw.minimum}`;
  } else if (raw.code === 'too_big' && raw.origin === 'number') {
    text = `must be at most ${raw.maximum}`;
  }
  return field ? `${field}: ${text}` : text;
};

export function registerAddExpenses(server: McpServer, uid: string) {
  server.registerTool(
    'add_expenses',
    {
      title: 'Add expenses',
      description,
      inputSchema,
      outputSchema,
      annotations: {
        title: 'Add expenses',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (input) =>
      guarded(uid, 'add_expenses', async () => {
        const ctx = await loadContext(uid);
        const period = ctx.period;
        if (!period) {
          throw new ToolMessage('Start a period in the Spendless app first.');
        }

        const now = new Date();
        const offset = input.utcOffsetMinutes ?? 0;
        const skipped: Array<{ index: number; reason: string }> = [];
        const valid: Array<{ index: number; walletId: string; doc: SpendDoc }> = [];
        const walletsById = new Map<string, Wallet>();

        input.expenses.forEach((raw, index) => {
          const parsed = lineSchema.safeParse(raw, { reportInput: true });
          if (!parsed.success) {
            skipped.push({ index, reason: reasonFor(parsed.error) });
            return;
          }
          const date = storedDate(parsed.data.date, offset, now.getTime());
          if (!date) {
            skipped.push({ index, reason: `date: ${DATE_WINDOW_MESSAGE}` });
            return;
          }
          const line = { ...parsed.data, date };
          if (ctx.historyStart && line.date < ctx.historyStart) {
            skipped.push({ index, reason: TOO_OLD });
            return;
          }
          try {
            const wallet = resolveWallet(ctx, line.wallet);
            walletsById.set(wallet.id, wallet);
            valid.push({ index, walletId: wallet.id, doc: buildSpendDoc(ctx, wallet, line, now) });
          } catch (error) {
            if (error instanceof ToolMessage) {
              skipped.push({ index, reason: error.message });
              return;
            }
            throw error;
          }
        });

        const names = Object.fromEntries([...walletsById].map(([id, w]) => [id, w.name]));
        const saved = [];
        const wallets = [];

        if (valid.length > 0) {
          const batch = db.batch();
          for (const { doc } of valid) {
            const ref = db.collection(`accounts/${uid}/spending`).doc();
            batch.set(ref, doc);
            saved.push(toExpense(ref.id, doc, names));
          }
          await batch.commit();

          for (const walletId of new Set(valid.map((line) => line.walletId))) {
            const wallet = walletsById.get(walletId) as Wallet;
            try {
              const updated = await recomputeWalletBalance(uid, period.id, walletId);
              wallets.push({ ...walletSummary(updated), balancePending: false });
            } catch (error) {
              Sentry.captureException(error);
              wallets.push({ ...walletSummary(wallet, true), balancePending: true });
            }
          }
        }

        const result = { saved, skipped, wallets };
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(result) }],
          structuredContent: result,
        };
      }),
  );
}

import type { McpServer } from '@modelcontextprotocol/server';
import * as Sentry from '@sentry/node';
import { z } from 'zod';
import { loadContext } from '../data/context.js';
import { buildSpendDoc, saveSpend, toExpense } from '../data/spending.js';
import { recomputeWalletBalance, resolveWallet, walletSummary } from '../data/wallets.js';
import { TOO_OLD, ToolMessage } from './errors.js';
import { guarded } from './guard.js';
import { expenseInput } from './schemas.js';

const description =
  'Saves one expense into the current spending period. ' +
  'Send the local date of the user as YYYY-MM-DD. Pick one category. ' +
  'Call list_tags before the first expense of a conversation, prefer existing tags, use at most 3, and tell the user which tags you used. ' +
  'Before you save an expense from a receipt, confirm the amount, the description and the date with the user. ' +
  'If moodMissing is true in the result, ask the user one time, lightly, how the purchase felt, and save the answer with update_expense. Do not ask again. ' +
  'Save one expense per receipt for the total, unless the user asks for a split. ' +
  'If balancePending is true, the expense is saved and must not be saved again; the balance updates the next time the app changes that wallet.';

export const expenseOutput = z.object({
  id: z.string(),
  date: z.string(),
  amount: z.number(),
  description: z.string(),
  category: z.string(),
  categoryLabel: z.string(),
  wallet: z.string(),
  notes: z.string(),
  tags: z.array(z.string()),
  mood: z.string(),
  moodContexts: z.array(z.string()),
  satisfactionRating: z.number(),
  necessityRating: z.number(),
});

export const walletOutput = z.object({
  name: z.string(),
  limit: z.number().nullable(),
  spent: z.number().nullable(),
  available: z.number().nullable(),
});

const outputSchema = z.object({
  expense: expenseOutput,
  wallet: walletOutput,
  moodMissing: z.boolean(),
  balancePending: z.boolean(),
});

export function registerAddExpense(server: McpServer, uid: string) {
  server.registerTool(
    'add_expense',
    {
      title: 'Add expense',
      description,
      inputSchema: expenseInput,
      outputSchema,
      annotations: {
        title: 'Add expense',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (input) =>
      guarded(uid, 'add_expense', async () => {
        const ctx = await loadContext(uid);
        const period = ctx.period;
        if (!period) {
          throw new ToolMessage('Start a period in the Spendless app first.');
        }
        if (input.date && ctx.historyStart && input.date < ctx.historyStart) {
          throw new ToolMessage(TOO_OLD);
        }
        const wallet = resolveWallet(ctx, input.wallet);
        const doc = buildSpendDoc(ctx, wallet, input, new Date());
        const saved = await saveSpend(uid, doc);
        let summary = walletSummary(wallet, true);
        let balancePending = true;
        try {
          summary = walletSummary(await recomputeWalletBalance(uid, period.id, wallet.id));
          balancePending = false;
        } catch (error) {
          Sentry.captureException(error);
        }
        const result = {
          expense: toExpense(saved.id, saved.doc, { [wallet.id]: wallet.name }),
          wallet: summary,
          moodMissing: input.mood === undefined,
          balancePending,
        };
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(result) }],
          structuredContent: result,
        };
      }),
  );
}

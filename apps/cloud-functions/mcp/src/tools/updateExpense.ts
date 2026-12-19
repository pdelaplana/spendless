import type { McpServer } from '@modelcontextprotocol/server';
import * as Sentry from '@sentry/node';
import { Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';
import { loadContext, loadPeriodWallets } from '../data/context.js';
import { type SpendDoc, toExpense } from '../data/spending.js';
import { findWallet, recomputeWalletBalance, walletSummary } from '../data/wallets.js';
import { db } from '../firebase.js';
import { expenseOutput, walletOutput } from './addExpense.js';
import { ToolMessage } from './errors.js';
import { guarded } from './guard.js';
import { expenseUpdateInput } from './schemas.js';

const description =
  'Changes fields of one existing expense, identified by the id that add_expense or list_expenses returned. ' +
  'Use it to save the answer of the user about how a purchase felt, or to correct an amount, wallet or date. ' +
  'It cannot delete an expense or move it to another period. ' +
  'If balancePending is true, the change is saved and must not be sent again; the balance updates the next time the app changes that wallet.';

const outputSchema = z.object({
  expense: expenseOutput,
  wallet: walletOutput,
  balancePending: z.boolean(),
});

const notFound = () => new ToolMessage('Expense not found.');

const GRPC_NOT_FOUND = 5;

const isNotFound = (error: unknown) => (error as { code?: unknown })?.code === GRPC_NOT_FOUND;

async function recompute(uid: string, periodId: string, walletId: string) {
  try {
    return await recomputeWalletBalance(uid, periodId, walletId);
  } catch (error) {
    Sentry.captureException(error);
    return null;
  }
}

export function registerUpdateExpense(server: McpServer, uid: string) {
  server.registerTool(
    'update_expense',
    {
      title: 'Update expense',
      description,
      inputSchema: expenseUpdateInput,
      outputSchema,
      annotations: {
        title: 'Update expense',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (input) =>
      guarded(uid, async () => {
        const ctx = await loadContext(uid);
        const ref = db.collection(`accounts/${uid}/spending`).doc(input.expenseId);
        const snapshot = await ref.get();
        const stored = snapshot.exists ? (snapshot.data() as SpendDoc | undefined) : undefined;
        if (!stored || stored.accountId !== uid) throw notFound();
        if (ctx.historyStart && stored.date.toDate() < ctx.historyStart) throw notFound();

        const wallets = await loadPeriodWallets(uid, stored.periodId);
        const newWallet = input.wallet?.trim() ? findWallet(wallets, input.wallet) : undefined;
        if (input.date && ctx.historyStart && input.date < ctx.historyStart) {
          throw new ToolMessage('Older than 30 days. Older history needs premium.');
        }

        const changes: Partial<SpendDoc> = {};
        if (input.amount !== undefined) changes.amount = input.amount;
        if (input.description !== undefined) changes.description = input.description;
        if (input.category !== undefined) changes.category = input.category;
        if (input.date !== undefined) changes.date = Timestamp.fromDate(input.date);
        if (newWallet) changes.walletId = newWallet.id;
        if (input.notes !== undefined) changes.notes = input.notes;
        if (input.tags !== undefined) changes.tags = input.tags;
        if (input.mood !== undefined) changes.emotionalState = input.mood;
        if (input.moodContexts !== undefined) changes.emotionalContext = input.moodContexts;
        if (input.satisfactionRating !== undefined) {
          changes.satisfactionRating = input.satisfactionRating;
        }
        if (input.necessityRating !== undefined) changes.necessityRating = input.necessityRating;
        changes.updatedAt = Timestamp.now();
        try {
          await ref.update(changes);
        } catch (error) {
          if (isNotFound(error)) throw notFound();
          throw error;
        }
        const updated: SpendDoc = { ...stored, ...changes };

        const walletChanged = updated.walletId !== stored.walletId;
        const amountChanged = updated.amount !== stored.amount;
        const known = wallets.find((wallet) => wallet.id === updated.walletId);
        let wallet = known ?? {
          id: updated.walletId,
          name: '',
          isDefault: false,
          currentBalance: 0,
          spendingLimit: 0,
        };
        let balancePending = false;
        let newPending = false;
        if ((walletChanged || amountChanged) && updated.walletId) {
          const [fresh, old] = await Promise.all([
            recompute(uid, stored.periodId, updated.walletId),
            walletChanged && stored.walletId
              ? recompute(uid, stored.periodId, stored.walletId)
              : undefined,
          ]);
          newPending = fresh === null;
          balancePending = newPending || old === null;
          if (fresh) wallet = fresh;
        }
        const names = Object.fromEntries(wallets.map((item) => [item.id, item.name]));
        const result = {
          expense: toExpense(snapshot.id, updated, names),
          wallet: walletSummary(wallet, newPending),
          balancePending,
        };
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(result) }],
          structuredContent: result,
        };
      }),
  );
}

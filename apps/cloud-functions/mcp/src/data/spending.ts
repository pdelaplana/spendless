import { Timestamp } from 'firebase-admin/firestore';
import { db } from '../firebase.js';
import { ToolMessage } from '../tools/errors.js';
import { CATEGORY_LABELS, type Category, type ExpenseInput } from '../tools/schemas.js';
import type { UserContext, Wallet } from './context.js';

export type SpendDoc = {
  accountId: string;
  periodId: string;
  walletId: string;
  date: Timestamp;
  category: Category;
  amount: number;
  description: string;
  notes: string;
  tags: string[];
  recurring: false;
  personalReflections: never[];
  emotionalState: string;
  emotionalContext: string[];
  satisfactionRating: number;
  necessityRating: number;
  createdAt: Timestamp;
  updatedAt: Timestamp;
};

export type SavedExpense = { id: string; doc: SpendDoc };

export type Expense = {
  id: string;
  date: string;
  amount: number;
  description: string;
  category: Category;
  categoryLabel: string;
  wallet: string;
  notes: string;
  tags: string[];
  mood: string;
  moodContexts: string[];
  satisfactionRating: number;
  necessityRating: number;
};

export function buildSpendDoc(
  ctx: UserContext,
  wallet: Wallet,
  input: ExpenseInput,
  now: Date,
): SpendDoc {
  if (!ctx.period) {
    throw new ToolMessage('Start a period in the Spendless app first.');
  }
  return {
    accountId: ctx.uid,
    periodId: ctx.period.id,
    walletId: wallet.id,
    date: Timestamp.fromDate(input.date ?? now),
    category: input.category,
    amount: input.amount,
    description: input.description,
    notes: input.notes ?? '',
    tags: input.tags ?? [],
    recurring: false,
    personalReflections: [],
    emotionalState: input.mood ?? 'neutral',
    emotionalContext: input.moodContexts ?? [],
    satisfactionRating: input.satisfactionRating ?? 0,
    necessityRating: input.necessityRating ?? 0,
    createdAt: Timestamp.fromDate(now),
    updatedAt: Timestamp.fromDate(now),
  };
}

export async function saveSpend(uid: string, doc: SpendDoc): Promise<SavedExpense> {
  const ref = db.collection(`accounts/${uid}/spending`).doc();
  await ref.set(doc);
  return { id: ref.id, doc };
}

export function toExpense(id: string, doc: SpendDoc, walletNames: Record<string, string>): Expense {
  return {
    id,
    date: doc.date.toDate().toISOString(),
    amount: doc.amount,
    description: doc.description,
    category: doc.category,
    categoryLabel: CATEGORY_LABELS[doc.category],
    wallet: walletNames[doc.walletId] ?? '',
    notes: doc.notes,
    tags: doc.tags,
    mood: doc.emotionalState,
    moodContexts: doc.emotionalContext,
    satisfactionRating: doc.satisfactionRating,
    necessityRating: doc.necessityRating,
  };
}

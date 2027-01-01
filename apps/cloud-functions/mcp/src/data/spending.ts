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
  category: string;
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

const finiteOrZero = (value: unknown) => {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? number : 0;
};

const textOrEmpty = (value: unknown) => (value == null ? '' : String(value));

export function toExpense(
  id: string,
  doc: Partial<SpendDoc>,
  walletNames: Record<string, string>,
): Expense {
  const category = String(doc.category ?? '');
  return {
    id,
    date: (doc.date as Timestamp).toDate().toISOString(),
    amount: finiteOrZero(doc.amount),
    description: textOrEmpty(doc.description),
    category,
    categoryLabel: CATEGORY_LABELS[category as Category] ?? category,
    wallet: walletNames[doc.walletId as string] ?? '',
    notes: textOrEmpty(doc.notes),
    tags: Array.isArray(doc.tags) ? doc.tags.map(String) : [],
    mood: doc.emotionalState ? String(doc.emotionalState) : 'neutral',
    moodContexts: doc.emotionalContext ?? [],
    satisfactionRating: finiteOrZero(doc.satisfactionRating),
    necessityRating: finiteOrZero(doc.necessityRating),
  };
}

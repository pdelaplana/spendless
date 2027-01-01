import { db } from '../firebase.js';
import { ToolMessage } from '../tools/errors.js';

export type Period = {
  id: string;
  name: string;
  goals: string;
  targetSpend: number | null;
  targetSavings: number;
  startAt: Date;
  endAt: Date;
};

export type Wallet = {
  id: string;
  name: string;
  isDefault: boolean;
  currentBalance: number;
  spendingLimit: number;
};

export type UserContext = {
  uid: string;
  currency: string;
  plan: 'essentials' | 'premium';
  historyStart: Date | null;
  period: Period | null;
  wallets: Wallet[];
};

type Data = Record<string, unknown>;

const HISTORY_MS = 30 * 24 * 60 * 60 * 1000;

const toDate = (value: unknown) => (value as { toDate: () => Date }).toDate();

export const toPeriod = (id: string, data: Data): Period => ({
  id,
  name: String(data.name ?? ''),
  goals: String(data.goals ?? ''),
  targetSpend:
    typeof data.targetSpend === 'number' && Number.isFinite(data.targetSpend)
      ? data.targetSpend
      : null,
  targetSavings: Number(data.targetSavings ?? 0),
  startAt: toDate(data.startAt),
  endAt: toDate(data.endAt),
});

export const toWallet = (id: string, data: Data): Wallet => ({
  id,
  name: String(data.name ?? ''),
  isDefault: data.isDefault === true,
  currentBalance: Number(data.currentBalance || 0),
  spendingLimit: Number(data.spendingLimit ?? 0),
});

export async function loadPeriodWallets(uid: string, periodId: string): Promise<Wallet[]> {
  const snapshot = await db
    .collection(`accounts/${uid}/periods/${periodId}/wallets`)
    .orderBy('isDefault', 'desc')
    .orderBy('name', 'asc')
    .get();
  return snapshot.docs.map((doc) => toWallet(doc.id, doc.data()));
}

export async function loadContext(uid: string): Promise<UserContext> {
  const account = await db.collection('accounts').doc(uid).get();
  const data = account.data();
  if (!account.exists || !data || data.onboardingCompleted !== true) {
    throw new ToolMessage('Finish setup in the Spendless app first.');
  }

  const plan = data.subscriptionTier === 'premium' ? 'premium' : 'essentials';
  const historyStart = plan === 'premium' ? null : new Date(Date.now() - HISTORY_MS);

  const periods = await db
    .collection(`accounts/${uid}/periods`)
    .where('closedAt', '==', null)
    .orderBy('startAt', 'desc')
    .limit(1)
    .get();
  const periodDoc = periods.docs[0];
  const period = periodDoc ? toPeriod(periodDoc.id, periodDoc.data()) : null;

  const wallets = period ? await loadPeriodWallets(uid, period.id) : [];

  return { uid, currency: String(data.currency ?? 'USD'), plan, historyStart, period, wallets };
}

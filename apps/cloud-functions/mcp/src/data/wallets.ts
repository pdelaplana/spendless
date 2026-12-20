import { db } from '../firebase.js';
import { ToolMessage } from '../tools/errors.js';
import { roundMoney } from '../tools/schemas.js';
import { type UserContext, type Wallet, toWallet } from './context.js';

const walletList = (wallets: Wallet[]) => wallets.map((wallet) => wallet.name).join(', ');

export function resolveWallet(ctx: UserContext, name?: string): Wallet {
  if (!ctx.period) {
    throw new ToolMessage('Start a period in the Spendless app first.');
  }
  return findWallet(ctx.wallets, name);
}

export function findWallet(wallets: Wallet[], name?: string): Wallet {
  const wanted = name?.trim();
  if (!wanted) {
    const fallback = wallets.find((wallet) => wallet.isDefault);
    if (fallback) return fallback;
    throw new ToolMessage(`No default wallet. Wallets: ${walletList(wallets)}`);
  }
  const exact = wallets.filter((wallet) => wallet.name.trim() === wanted);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    throw new ToolMessage(`More than one wallet matches "${wanted}": ${walletList(exact)}`);
  }
  const loose = wallets.filter(
    (wallet) => wallet.name.trim().toLowerCase() === wanted.toLowerCase(),
  );
  if (loose.length > 1) {
    throw new ToolMessage(`More than one wallet matches "${wanted}": ${walletList(loose)}`);
  }
  if (!loose[0]) {
    throw new ToolMessage(`No wallet named "${wanted}". Wallets: ${walletList(wallets)}`);
  }
  return loose[0];
}

export async function recomputeWalletBalance(
  uid: string,
  periodId: string,
  walletId: string,
): Promise<Wallet> {
  const spending = await db
    .collection(`accounts/${uid}/spending`)
    .where('periodId', '==', periodId)
    .where('walletId', '==', walletId)
    .get();
  const total = spending.docs.reduce((sum, doc) => sum + (Number(doc.data().amount) || 0), 0);
  const currentBalance = Math.round(total * 100) / 100;

  const walletRef = db.collection(`accounts/${uid}/periods/${periodId}/wallets`).doc(walletId);
  await walletRef.update({ currentBalance, updatedAt: new Date() });
  const updated = await walletRef.get();
  return toWallet(walletId, updated.data() ?? {});
}

export type WalletSummary = {
  name: string;
  limit: number | null;
  spent: number | null;
  available: number | null;
};

export function walletSummary(wallet: Wallet, balancePending = false): WalletSummary {
  const limit = wallet.spendingLimit > 0 ? wallet.spendingLimit : null;
  if (balancePending) return { name: wallet.name, limit, spent: null, available: null };
  return {
    name: wallet.name,
    limit,
    spent: wallet.currentBalance,
    available: limit === null ? null : roundMoney(limit - wallet.currentBalance),
  };
}

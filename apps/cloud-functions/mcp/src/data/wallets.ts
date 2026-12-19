import { db } from '../firebase.js';
import { ToolMessage } from '../tools/errors.js';
import { type UserContext, type Wallet, toWallet } from './context.js';

const walletList = (wallets: Wallet[]) => wallets.map((wallet) => wallet.name).join(', ');

export function resolveWallet(ctx: UserContext, name?: string): Wallet {
  if (!ctx.period) {
    throw new ToolMessage('Start a spending period in the Spendless app first.');
  }
  const wanted = name?.trim();
  if (!wanted) {
    const fallback = ctx.wallets.find((wallet) => wallet.isDefault);
    if (fallback) return fallback;
    throw new ToolMessage(`No default wallet. Wallets: ${walletList(ctx.wallets)}`);
  }
  const match = ctx.wallets.find(
    (wallet) => wallet.name.trim().toLowerCase() === wanted.toLowerCase(),
  );
  if (!match) {
    throw new ToolMessage(`No wallet named "${wanted}". Wallets: ${walletList(ctx.wallets)}`);
  }
  return match;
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
  const total = spending.docs.reduce((sum, doc) => sum + Number(doc.data().amount), 0);
  const currentBalance = Math.round(total * 100) / 100;

  const walletRef = db.collection(`accounts/${uid}/periods/${periodId}/wallets`).doc(walletId);
  await walletRef.update({ currentBalance, updatedAt: new Date() });
  const updated = await walletRef.get();
  return toWallet(walletId, updated.data() ?? {});
}

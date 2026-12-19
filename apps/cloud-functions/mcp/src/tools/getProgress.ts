import type { McpServer } from '@modelcontextprotocol/server';
import { AggregateField, type Query } from 'firebase-admin/firestore';
import { z } from 'zod';
import { loadContext, loadPeriodWallets, toPeriod } from '../data/context.js';
import { walletSummary } from '../data/wallets.js';
import { db } from '../firebase.js';
import { walletOutput } from './addExpense.js';
import { guarded } from './guard.js';
import { CATEGORY_LABELS, roundMoney } from './schemas.js';

const description =
  'Shows how the user is doing in the current period: target, spent, scheduled, amount left, each wallet and the totals per category. ' +
  'It also lists the five periods before it, with budget and spent, for comparison. ' +
  'Amounts are in the account currency given in currency. It is read-only.';

const HISTORY_NOTE = 'History older than 30 days needs premium.';
const NO_PERIOD_MESSAGE = 'Start a period in the Spendless app first.';
const PAST_PERIODS = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

const outputSchema = z.object({
  period: z
    .object({
      name: z.string(),
      startAt: z.string(),
      endAt: z.string(),
      daysLeft: z.number().int(),
    })
    .nullable(),
  targetSpend: z.number().nullable(),
  spent: z.number(),
  scheduled: z.number(),
  left: z.number().nullable(),
  wallets: z.array(walletOutput),
  categories: z.array(z.object({ category: z.string(), label: z.string(), total: z.number() })),
  currency: z.string(),
  plan: z.enum(['essentials', 'premium']),
  pastPeriods: z.array(
    z.object({
      name: z.string(),
      startAt: z.string(),
      endAt: z.string(),
      budget: z.number().nullable(),
      spent: z.number(),
    }),
  ),
  note: z.string().optional(),
  message: z.string().optional(),
});

type Output = z.infer<typeof outputSchema>;
type Period = NonNullable<Awaited<ReturnType<typeof loadContext>>['period']>;

const amountOf = (value: unknown) => (typeof value === 'number' ? value : 0);

async function currentTotals(uid: string, period: Period, historyStart: Date | null, now: Date) {
  let query: Query = db.collection(`accounts/${uid}/spending`).where('periodId', '==', period.id);
  if (historyStart) query = query.where('date', '>=', historyStart);
  const snapshot = await query.orderBy('date', 'desc').get();

  let spent = 0;
  let scheduled = 0;
  const byCategory = new Map<string, number>();
  for (const doc of snapshot.docs) {
    const data = doc.data();
    const amount = amountOf(data.amount);
    if ((data.date as { toDate: () => Date }).toDate() <= now) spent += amount;
    else scheduled += amount;
    const category = String(data.category);
    byCategory.set(category, (byCategory.get(category) ?? 0) + amount);
  }
  const categories = [...byCategory]
    .map(([category, total]) => ({
      category,
      label: CATEGORY_LABELS[category as keyof typeof CATEGORY_LABELS] ?? category,
      total: roundMoney(total),
    }))
    .sort((a, b) => b.total - a.total);
  return { spent: roundMoney(spent), scheduled: roundMoney(scheduled), categories };
}

async function pastPeriods(uid: string, current: Period | null): Promise<Output['pastPeriods']> {
  let query: Query = db.collection(`accounts/${uid}/periods`);
  if (current) query = query.where('startAt', '<', current.startAt);
  const snapshot = await query.orderBy('startAt', 'desc').limit(PAST_PERIODS).get();

  return Promise.all(
    snapshot.docs.map(async (doc) => {
      const period = toPeriod(doc.id, doc.data());
      const [wallets, total] = await Promise.all([
        loadPeriodWallets(uid, period.id),
        db
          .collection(`accounts/${uid}/spending`)
          .where('periodId', '==', period.id)
          .aggregate({ total: AggregateField.sum('amount') })
          .get(),
      ]);
      const limits = wallets.map((wallet) => wallet.spendingLimit).filter((limit) => limit > 0);
      return {
        name: period.name,
        startAt: period.startAt.toISOString(),
        endAt: period.endAt.toISOString(),
        budget:
          limits.length > 0 ? roundMoney(limits.reduce((a, b) => a + b, 0)) : period.targetSpend,
        spent: roundMoney(amountOf(total.data().total)),
      };
    }),
  );
}

const reply = (result: Output) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(result) }],
  structuredContent: result,
});

export function registerGetProgress(server: McpServer, uid: string) {
  server.registerTool(
    'get_progress',
    {
      title: 'Get progress',
      description,
      inputSchema: z.object({}),
      outputSchema,
      annotations: { title: 'Get progress', readOnlyHint: true, openWorldHint: false },
    },
    () =>
      guarded(uid, 'get_progress', async () => {
        const ctx = await loadContext(uid);
        const { period, plan, currency } = ctx;
        const now = new Date();
        const past = pastPeriods(uid, period);

        if (!period) {
          return reply({
            period: null,
            targetSpend: null,
            spent: 0,
            scheduled: 0,
            left: null,
            wallets: [],
            categories: [],
            currency,
            plan,
            pastPeriods: await past,
            message: NO_PERIOD_MESSAGE,
          });
        }

        const [totals, pastList] = await Promise.all([
          currentTotals(uid, period, ctx.historyStart, now),
          past,
        ]);
        const { targetSpend } = period;
        const cut = ctx.historyStart !== null && period.startAt < ctx.historyStart;
        return reply({
          period: {
            name: period.name,
            startAt: period.startAt.toISOString(),
            endAt: period.endAt.toISOString(),
            daysLeft: Math.max(0, Math.ceil((period.endAt.getTime() - now.getTime()) / DAY_MS)),
          },
          targetSpend,
          spent: totals.spent,
          scheduled: totals.scheduled,
          left:
            targetSpend === null ? null : roundMoney(targetSpend - totals.spent - totals.scheduled),
          wallets: ctx.wallets.map((wallet) => walletSummary(wallet)),
          categories: totals.categories,
          currency,
          plan,
          pastPeriods: pastList,
          ...(cut ? { note: HISTORY_NOTE } : {}),
        });
      }),
  );
}

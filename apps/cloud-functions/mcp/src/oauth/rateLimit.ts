import { Timestamp } from 'firebase-admin/firestore';
import { db } from '../firebase.js';

export async function allow(key: string, max: number, windowSeconds: number): Promise<boolean> {
  const ref = db.collection('mcpRateLimits').doc(key);
  return db.runTransaction(async (tx) => {
    const now = Date.now();
    const data = (await tx.get(ref)).data();
    if (!data || now - data.windowStart.toMillis() >= windowSeconds * 1000) {
      tx.set(ref, {
        count: 1,
        windowStart: Timestamp.fromMillis(now),
        expiresAt: Timestamp.fromMillis(now + windowSeconds * 1000),
      });
      return true;
    }
    if (data.count >= max) {
      return false;
    }
    tx.update(ref, { count: data.count + 1 });
    return true;
  });
}

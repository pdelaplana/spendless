import { describe, expect, it } from 'vitest';
import { FakeFirestore } from './fakeFirestore.js';

const seed = (db: FakeFirestore) => {
  const table = db.table('accounts/u1/wallets');
  table.set('a', { name: 'Zed', isDefault: false, closedAt: null });
  table.set('b', { name: 'Fun', isDefault: false, closedAt: null });
  table.set('c', { name: 'Main', isDefault: true, closedAt: 1 });
};

describe('FakeFirestore queries', () => {
  it('orders by several fields', async () => {
    const db = new FakeFirestore();
    seed(db);
    const snap = await db
      .collection('accounts/u1/wallets')
      .orderBy('isDefault', 'desc')
      .orderBy('name', 'asc')
      .get();
    expect(snap.docs.map((d) => d.id)).toEqual(['c', 'b', 'a']);
  });

  it('limits results after ordering', async () => {
    const db = new FakeFirestore();
    seed(db);
    const snap = await db.collection('accounts/u1/wallets').orderBy('name').limit(1).get();
    expect(snap.docs.map((d) => d.id)).toEqual(['b']);
  });

  it('matches null in an equality filter', async () => {
    const db = new FakeFirestore();
    seed(db);
    const snap = await db.collection('accounts/u1/wallets').where('closedAt', '==', null).get();
    expect(snap.docs.map((d) => d.id).sort()).toEqual(['a', 'b']);
  });
});

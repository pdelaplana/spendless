import { AggregateField, FieldPath, Timestamp } from 'firebase-admin/firestore';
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

  const seedSpending = (db: FakeFirestore) => {
    const table = db.table('s');
    const at = (iso: string) => Timestamp.fromDate(new Date(iso));
    table.set('a', { date: at('2026-12-01T00:00:00Z'), w: 'x' });
    table.set('b', { date: at('2026-12-03T00:00:00Z'), w: 'y' });
    table.set('c', { date: at('2026-12-03T00:00:00Z'), w: 'x' });
    table.set('d', { date: at('2026-12-05T00:00:00Z'), w: 'z' });
  };

  it('filters by range and in, comparing Dates with Timestamps', async () => {
    const db = new FakeFirestore();
    seedSpending(db);
    const range = await db
      .collection('s')
      .where('date', '>=', new Date('2026-12-02T00:00:00Z'))
      .where('date', '<=', new Date('2026-12-03T00:00:00Z'))
      .get();
    expect(range.docs.map((d) => d.id).sort()).toEqual(['b', 'c']);
    const inList = await db.collection('s').where('w', 'in', ['x', 'z']).get();
    expect(inList.docs.map((d) => d.id).sort()).toEqual(['a', 'c', 'd']);
  });

  it('orders by document id and continues after a snapshot', async () => {
    const db = new FakeFirestore();
    seedSpending(db);
    const ordered = () =>
      db.collection('s').orderBy('date', 'desc').orderBy(FieldPath.documentId(), 'desc');
    const all = await ordered().get();
    expect(all.docs.map((d) => d.id)).toEqual(['d', 'c', 'b', 'a']);
    const cursor = await db.collection('s').doc('c').get();
    const next = await ordered().startAfter(cursor).get();
    expect(next.docs.map((d) => d.id)).toEqual(['b', 'a']);
  });
});

describe('FakeFirestore ordering', () => {
  it('orders timestamps by seconds then nanoseconds', async () => {
    const db = new FakeFirestore();
    db.table('t').set('a', { date: new Timestamp(10, 100) });
    db.table('t').set('b', { date: new Timestamp(10, 500) });
    db.table('t').set('c', { date: new Timestamp(9, 900) });
    const snap = await db.collection('t').orderBy('date', 'desc').get();
    expect(snap.docs.map((d) => d.id)).toEqual(['b', 'a', 'c']);
    const after = await db.collection('t').where('date', '>', new Timestamp(10, 100)).get();
    expect(after.docs.map((d) => d.id)).toEqual(['b']);
  });

  it('orders document ids by UTF-8 bytes', async () => {
    const db = new FakeFirestore();
    db.table('t').set('\uE000', { n: 1 });
    db.table('t').set('\u{10000}', { n: 1 });
    const snap = await db.collection('t').orderBy(FieldPath.documentId(), 'asc').get();
    expect(snap.docs.map((d) => d.id)).toEqual(['\uE000', '\u{10000}']);
  });
});

describe('FakeFirestore update', () => {
  it('fails with the gRPC not-found code for a missing document', async () => {
    const db = new FakeFirestore();
    await expect(db.collection('s').doc('x').update({ a: 1 })).rejects.toMatchObject({ code: 5 });
  });
});

describe('FakeFirestore aggregate', () => {
  const seedAmounts = (db: FakeFirestore) => {
    db.table('s').set('a', { periodId: 'p1', amount: 10.5 });
    db.table('s').set('b', { periodId: 'p1', amount: 4 });
    db.table('s').set('c', { periodId: 'p2', amount: 7 });
    db.table('s').set('d', { periodId: 'p1' });
  };

  it('sums a numeric field over the filtered documents', async () => {
    const db = new FakeFirestore();
    seedAmounts(db);
    const sum = AggregateField.sum('amount');
    const p1 = await db
      .collection('s')
      .where('periodId', '==', 'p1')
      .aggregate({ total: sum })
      .get();
    expect(p1.data()).toEqual({ total: 14.5 });
    const none = await db
      .collection('s')
      .where('periodId', '==', 'p9')
      .aggregate({ total: sum })
      .get();
    expect(none.data()).toEqual({ total: 0 });
  });

  it('refuses aggregates other than sum', async () => {
    const db = new FakeFirestore();
    await expect(db.collection('s').aggregate({ n: AggregateField.count() }).get()).rejects.toThrow(
      'Unsupported aggregate',
    );
  });
});

import { randomUUID } from 'node:crypto';
import { FieldPath } from 'firebase-admin/firestore';

type Data = Record<string, unknown>;
type Write = { op: 'set' | 'update' | 'delete'; ref: DocRef; data?: Data };

export class FakeFirestore {
  readonly collections = new Map<string, Map<string, Data>>();
  private lock: Promise<unknown> = Promise.resolve();

  table(name: string): Map<string, Data> {
    let table = this.collections.get(name);
    if (!table) {
      table = new Map();
      this.collections.set(name, table);
    }
    return table;
  }

  collection(name: string): CollectionRef {
    return new CollectionRef(this, name);
  }

  batch() {
    const writes: Write[] = [];
    const batch = {
      set: (ref: DocRef, data: Data) => {
        writes.push({ op: 'set', ref, data });
        return batch;
      },
      update: (ref: DocRef, data: Data) => {
        writes.push({ op: 'update', ref, data });
        return batch;
      },
      delete: (ref: DocRef) => {
        writes.push({ op: 'delete', ref });
        return batch;
      },
      commit: async () => this.apply(writes),
    };
    return batch;
  }

  runTransaction<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
    const run = async () => {
      const writes: Write[] = [];
      const tx: Transaction = {
        get: (ref) => ref.get(),
        set: (ref, data) => {
          writes.push({ op: 'set', ref, data });
          return tx;
        },
        update: (ref, data) => {
          writes.push({ op: 'update', ref, data });
          return tx;
        },
        delete: (ref) => {
          writes.push({ op: 'delete', ref });
          return tx;
        },
      };
      const result = await fn(tx);
      this.apply(writes);
      return result;
    };
    const result = this.lock.then(run);
    this.lock = result.catch(() => undefined);
    return result;
  }

  private apply(writes: Write[]) {
    for (const { op, ref, data } of writes) {
      const table = this.table(ref.collectionName);
      if (op === 'set') {
        table.set(ref.id, { ...data });
      } else if (op === 'update') {
        const existing = table.get(ref.id);
        if (!existing) {
          throw Object.assign(new Error(`5 NOT_FOUND: ${ref.collectionName}/${ref.id}`), {
            code: 5,
          });
        }
        table.set(ref.id, { ...existing, ...data });
      } else {
        table.delete(ref.id);
      }
    }
  }
}

type Transaction = {
  get: (ref: DocRef) => Promise<Snapshot>;
  set: (ref: DocRef, data: Data) => Transaction;
  update: (ref: DocRef, data: Data) => Transaction;
  delete: (ref: DocRef) => Transaction;
};

type Snapshot = { id: string; exists: boolean; ref: DocRef; data: () => Data | undefined };

export class DocRef {
  constructor(
    private readonly fs: FakeFirestore,
    readonly collectionName: string,
    readonly id: string,
  ) {}

  async get(): Promise<Snapshot> {
    const stored = this.fs.table(this.collectionName).get(this.id);
    return {
      id: this.id,
      exists: stored !== undefined,
      ref: this,
      data: () => stored && { ...stored },
    };
  }

  async set(data: Data) {
    await this.fs.batch().set(this, data).commit();
  }

  async update(data: Data) {
    await this.fs.batch().update(this, data).commit();
  }

  async delete() {
    await this.fs.batch().delete(this).commit();
  }
}

const comparable = (value: unknown) =>
  typeof (value as { toMillis?: unknown })?.toMillis === 'function'
    ? (value as { toMillis: () => number }).toMillis()
    : value instanceof Date
      ? value.getTime()
      : typeof value === 'boolean'
        ? Number(value)
        : (value as number | string);

const timeParts = (value: unknown): [number, number] | null => {
  const stamp = value as { seconds?: unknown; nanoseconds?: unknown };
  if (typeof stamp?.seconds === 'number' && typeof stamp.nanoseconds === 'number') {
    return [stamp.seconds, stamp.nanoseconds];
  }
  if (value instanceof Date) {
    const millis = value.getTime();
    return [Math.floor(millis / 1000), (((millis % 1000) + 1000) % 1000) * 1_000_000];
  }
  return null;
};

const compare = (a: unknown, b: unknown) => {
  const leftTime = timeParts(a);
  const rightTime = timeParts(b);
  if (leftTime && rightTime) {
    return leftTime[0] - rightTime[0] || leftTime[1] - rightTime[1];
  }
  const left = comparable(a);
  const right = comparable(b);
  if (typeof left === 'string' && typeof right === 'string') {
    return Buffer.compare(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8'));
  }
  if (left === right) return 0;
  return left < right ? -1 : 1;
};

type AggregateSpecField = { aggregateType: string; _field?: unknown };

type Op = '==' | '>=' | '<=' | '>' | '<' | 'in';
type OrderField = string | FieldPath;

const matches = (op: Op, actual: unknown, wanted: unknown) => {
  if (op === '==') return actual === wanted;
  if (op === 'in') return (wanted as unknown[]).includes(actual);
  if (actual === undefined || actual === null) return false;
  const result = compare(actual, wanted);
  if (op === '>=') return result >= 0;
  if (op === '<=') return result <= 0;
  return op === '>' ? result > 0 : result < 0;
};

class CollectionRef {
  private filters: Array<[string, Op, unknown]> = [];
  private orders: Array<[OrderField, 'asc' | 'desc']> = [];
  private max?: number;
  private after?: Snapshot;

  constructor(
    private readonly fs: FakeFirestore,
    private readonly name: string,
  ) {}

  doc(id: string = randomUUID()) {
    return new DocRef(this.fs, this.name, id);
  }

  where(field: string, op: Op, value: unknown) {
    this.filters.push([field, op, value]);
    return this;
  }

  orderBy(field: OrderField, direction: 'asc' | 'desc' = 'asc') {
    this.orders.push([field, direction]);
    return this;
  }

  limit(count: number) {
    this.max = count;
    return this;
  }

  startAfter(snapshot: Snapshot) {
    this.after = snapshot;
    return this;
  }

  private order(a: [string, Data], b: [string, Data]) {
    for (const [field, direction] of this.orders) {
      const result =
        field instanceof FieldPath ? compare(a[0], b[0]) : compare(a[1][field], b[1][field]);
      if (result !== 0) return result * (direction === 'desc' ? -1 : 1);
    }
    return 0;
  }

  aggregate(spec: Record<string, AggregateSpecField>) {
    return {
      get: async () => {
        const { docs } = await this.get();
        const data = Object.fromEntries(
          Object.entries(spec).map(([alias, field]) => {
            if (field.aggregateType !== 'sum') {
              throw new Error(`Unsupported aggregate: ${field.aggregateType}`);
            }
            const total = docs.reduce((sum, doc) => {
              const value = (doc.data() as Data)[field._field as string];
              return typeof value === 'number' ? sum + value : sum;
            }, 0);
            return [alias, total];
          }),
        );
        return { data: () => data };
      },
    };
  }

  async get() {
    let entries = [...this.fs.table(this.name)].filter(([, data]) =>
      this.filters.every(([field, op, value]) => matches(op, data[field], value)),
    );
    if (this.orders.length > 0) {
      entries = entries.sort((a, b) => this.order(a, b));
    }
    const after = this.after;
    if (after) {
      const cursor: [string, Data] = [after.id, after.data() ?? {}];
      entries = entries.filter((entry) => this.order(entry, cursor) > 0);
    }
    if (this.max !== undefined) entries = entries.slice(0, this.max);
    const docs = entries.map(([id, data]) => ({
      id,
      exists: true,
      ref: this.doc(id),
      data: () => ({ ...data }),
    }));
    return { docs, empty: docs.length === 0 };
  }
}

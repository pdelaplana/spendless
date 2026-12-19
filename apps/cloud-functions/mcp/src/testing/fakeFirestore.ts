import { randomUUID } from 'node:crypto';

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
        if (!existing) throw new Error(`NOT_FOUND: ${ref.collectionName}/${ref.id}`);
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

const millis = (value: unknown) =>
  typeof (value as { toMillis?: unknown })?.toMillis === 'function'
    ? (value as { toMillis: () => number }).toMillis()
    : (value as number);

class CollectionRef {
  private filters: Array<[string, unknown]> = [];
  private order?: [string, 'asc' | 'desc'];

  constructor(
    private readonly fs: FakeFirestore,
    private readonly name: string,
  ) {}

  doc(id: string = randomUUID()) {
    return new DocRef(this.fs, this.name, id);
  }

  where(field: string, _op: '==', value: unknown) {
    this.filters.push([field, value]);
    return this;
  }

  orderBy(field: string, direction: 'asc' | 'desc' = 'asc') {
    this.order = [field, direction];
    return this;
  }

  async get() {
    let entries = [...this.fs.table(this.name)].filter(([, data]) =>
      this.filters.every(([field, value]) => data[field] === value),
    );
    if (this.order) {
      const [field, direction] = this.order;
      const sign = direction === 'desc' ? -1 : 1;
      entries = entries.sort(([, a], [, b]) => sign * (millis(a[field]) - millis(b[field])));
    }
    const docs = entries.map(([id, data]) => ({
      id,
      exists: true,
      ref: this.doc(id),
      data: () => ({ ...data }),
    }));
    return { docs, empty: docs.length === 0 };
  }
}

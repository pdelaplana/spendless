import { Timestamp } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import { FakeFirestore } from '../testing/fakeFirestore.js';

const { fake } = vi.hoisted(() => ({ fake: { current: undefined as unknown } }));

vi.mock('../firebase.js', () => ({
  db: new Proxy(
    {},
    {
      get: (_target, prop) => {
        const current = fake.current as Record<string | symbol, (...args: unknown[]) => unknown>;
        return (...args: unknown[]) => current[prop](...args);
      },
    },
  ),
}));

import { registerListTags } from './listTags.js';

const NOW = new Date('2026-12-10T09:30:00Z');
const DAY = 24 * 60 * 60 * 1000;
const ts = (iso: string) => Timestamp.fromDate(new Date(iso));
const daysAgo = (days: number) => ts(new Date(NOW.getTime() - days * DAY).toISOString());

type Result = {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
  structuredContent?: { tags: Array<{ name: string; count: number }> };
};

type Config = {
  title: string;
  description: string;
  annotations: unknown;
  outputSchema: z.ZodType;
};

let db: FakeFirestore;
let config: Config;
let handler: (...args: unknown[]) => Promise<Result>;
let limits: Array<number | undefined>;

const run = () => handler({}, {});

const spyOnLimit = () => {
  limits = [];
  const original = db.collection.bind(db);
  db.collection = (name: string) => {
    const collection = original(name);
    const limit = collection.limit.bind(collection);
    collection.limit = (count) => {
      limits.push(count);
      return limit(count);
    };
    return collection;
  };
};

const seed = (premium = true) => {
  db.table('accounts').set('u1', {
    onboardingCompleted: true,
    currency: 'EUR',
    subscriptionTier: premium ? 'premium' : 'essentials',
  });
};

const add = (id: string, tags: unknown, date = daysAgo(1), uid = 'u1') =>
  db.table(`accounts/${uid}/spending`).set(id, { date, tags });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  db = new FakeFirestore();
  fake.current = db;
  registerListTags(
    {
      registerTool: (name: string, cfg: Config, cb: typeof handler) => {
        expect(name).toBe('list_tags');
        config = cfg;
        handler = cb;
      },
    } as never,
    'u1',
  );
});

afterEach(() => {
  vi.useRealTimers();
});

describe('list_tags', () => {
  it('declares annotations and a description for tagging', () => {
    expect(config.title).toBe('List tags');
    expect(config.annotations).toEqual({
      title: 'List tags',
      readOnlyHint: true,
      openWorldHint: false,
    });
    expect(config.description).toMatch(/most used first/);
    expect(config.description).toMatch(/before you choose tags/);
    expect(() =>
      config.outputSchema['~standard'].jsonSchema.output({ target: 'draft-2020-12' }),
    ).not.toThrow();
  });

  it('returns food (3 times) before gift (1 time)', async () => {
    seed();
    add('a', ['gift', 'food']);
    add('b', ['food']);
    add('c', ['food']);
    const result = await run();
    expect(result.structuredContent).toEqual({
      tags: [
        { name: 'food', count: 3 },
        { name: 'gift', count: 1 },
      ],
    });
    expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
  });

  it('merges Food and food, trimmed, and reports the most frequent spelling', async () => {
    seed();
    add('a', ['food']);
    add('b', [' Food ']);
    add('c', ['Food']);
    add('d', ['FOOD']);
    const result = await run();
    expect(result.structuredContent?.tags).toEqual([{ name: 'Food', count: 4 }]);
  });

  it('lets the first seen spelling win a tie, newest expense first', async () => {
    seed();
    add('a', ['food'], daysAgo(1));
    add('b', ['Food'], daysAgo(2));
    expect(((await run()).structuredContent?.tags ?? [])[0].name).toBe('food');
  });

  it('sorts equal counts by name and ignores empty or non-string tags', async () => {
    seed();
    add('a', ['pear', 'apple', '  ', 5, null]);
    add('b', undefined);
    add('c', 'not an array');
    const result = await run();
    expect(result.structuredContent?.tags).toEqual([
      { name: 'apple', count: 1 },
      { name: 'pear', count: 1 },
    ]);
  });

  it('drops the 51st tag', async () => {
    seed();
    for (let i = 0; i < 51; i++) {
      add(`e${i}`, [`tag${String(i).padStart(2, '0')}`], daysAgo(1 + i / 100));
    }
    add('top', ['tag00']);
    const tags = (await run()).structuredContent?.tags ?? [];
    expect(tags).toHaveLength(50);
    expect(tags[0]).toEqual({ name: 'tag00', count: 2 });
    expect(tags.map((tag) => tag.name)).not.toContain('tag50');
  });

  it('counts a tag once per expense', async () => {
    seed();
    add('a', ['Food', 'food']);
    expect((await run()).structuredContent?.tags).toEqual([{ name: 'Food', count: 1 }]);
  });

  it('reads at most the 200 newest expenses', async () => {
    seed();
    for (let i = 0; i < 205; i++) add(`n${i}`, ['recent'], daysAgo(1 + i / 1000));
    for (let i = 0; i < 5; i++) add(`o${i}`, ['ancient'], daysAgo(300 + i));
    spyOnLimit();
    const result = await run();
    expect(limits.at(-1)).toBe(200);
    expect(result.structuredContent?.tags).toEqual([{ name: 'recent', count: 200 }]);
  });

  it('ignores tags from before historyStart for a free user, not for premium', async () => {
    seed(false);
    add('a', ['fresh'], daysAgo(5));
    add('b', ['stale'], daysAgo(40));
    expect((await run()).structuredContent?.tags).toEqual([{ name: 'fresh', count: 1 }]);
    seed(true);
    expect((await run()).structuredContent?.tags.map((t) => t.name)).toEqual(['fresh', 'stale']);
  });

  it('never reads another user expenses', async () => {
    seed();
    add('mine', ['mine']);
    add('theirs', ['theirs'], daysAgo(1), 'u2');
    expect((await run()).structuredContent?.tags).toEqual([{ name: 'mine', count: 1 }]);
  });

  it('returns an empty list when nothing is tagged', async () => {
    seed();
    expect((await run()).structuredContent).toEqual({ tags: [] });
  });
});

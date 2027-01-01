import type { McpServer } from '@modelcontextprotocol/server';
import type { Query } from 'firebase-admin/firestore';
import { z } from 'zod';
import { loadContext } from '../data/context.js';
import { db } from '../firebase.js';
import { guarded } from './guard.js';
import { cleanTags } from './schemas.js';

const description =
  'Lists the tags that the user already uses, most used first. ' +
  'Call it before you choose tags for the first expense you add in a conversation, and prefer an existing tag over a new one. Use at most 3 tags per expense.';

const outputSchema = z.object({
  tags: z.array(z.object({ name: z.string(), count: z.number() })),
});

const SAMPLE_SIZE = 200;
const MAX_TAGS = 50;

export function registerListTags(server: McpServer, uid: string) {
  server.registerTool(
    'list_tags',
    {
      title: 'List tags',
      description,
      outputSchema,
      annotations: { title: 'List tags', readOnlyHint: true, openWorldHint: false },
    },
    () =>
      guarded(uid, 'list_tags', async () => {
        const ctx = await loadContext(uid);
        let query: Query = db.collection(`accounts/${uid}/spending`);
        if (ctx.historyStart) query = query.where('date', '>=', ctx.historyStart);
        const snapshot = await query.orderBy('date', 'desc').limit(SAMPLE_SIZE).get();

        const groups = new Map<string, { count: number; spellings: Map<string, number> }>();
        for (const doc of snapshot.docs) {
          const raw = doc.data().tags;
          if (!Array.isArray(raw)) continue;
          for (const tag of cleanTags(
            raw.filter((item): item is string => typeof item === 'string'),
          )) {
            const key = tag.toLowerCase();
            const group = groups.get(key) ?? { count: 0, spellings: new Map() };
            group.count++;
            group.spellings.set(tag, (group.spellings.get(tag) ?? 0) + 1);
            groups.set(key, group);
          }
        }

        const tags = [...groups.values()]
          .map(({ count, spellings }) => {
            let name = '';
            let best = 0;
            for (const [spelling, seen] of spellings) {
              if (seen > best) {
                name = spelling;
                best = seen;
              }
            }
            return { name, count };
          })
          .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
          .slice(0, MAX_TAGS);

        const result = { tags };
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(result) }],
          structuredContent: result,
        };
      }),
  );
}

import { McpServer, type McpServerFactory } from '@modelcontextprotocol/server';
import { getAuth } from 'firebase-admin/auth';
import { registerAddExpense } from './addExpense.js';
import { registerAddExpenses } from './addExpenses.js';
import { registerGetProgress } from './getProgress.js';
import { registerListExpenses } from './listExpenses.js';
import { registerListTags } from './listTags.js';
import { registerUpdateExpense } from './updateExpense.js';

function registerWhoami(server: McpServer, uid: string) {
  server.registerTool(
    'whoami',
    { description: 'Returns the display name of the signed-in Spendless user.' },
    async () => {
      const user = await getAuth().getUser(uid);
      return {
        content: [
          { type: 'text' as const, text: user.displayName || user.email || 'Spendless user' },
        ],
      };
    },
  );
}

export const buildServer: McpServerFactory = (ctx) => {
  const uid = ctx.authInfo?.extra?.uid;
  if (typeof uid !== 'string' || uid === '') {
    throw new Error('MCP server built without an authenticated user');
  }
  const server = new McpServer({ name: 'spendless', version: '1.0.0' });
  registerWhoami(server, uid);
  registerAddExpense(server, uid);
  registerAddExpenses(server, uid);
  registerUpdateExpense(server, uid);
  registerListExpenses(server, uid);
  registerListTags(server, uid);
  registerGetProgress(server, uid);
  return server;
};

import { McpServer, type McpServerFactory } from '@modelcontextprotocol/server';
import { registerAddExpense } from './addExpense.js';
import { registerAddExpenses } from './addExpenses.js';
import { registerGetProgress } from './getProgress.js';
import { SERVER_INSTRUCTIONS } from './instructions.js';
import { registerListExpenses } from './listExpenses.js';
import { registerListTags } from './listTags.js';
import { registerUpdateExpense } from './updateExpense.js';

export const buildServer: McpServerFactory = (ctx) => {
  const uid = ctx.authInfo?.extra?.uid;
  if (typeof uid !== 'string' || uid === '') {
    throw new Error('MCP server built without an authenticated user');
  }
  const server = new McpServer(
    { name: 'spendless', version: '1.0.0' },
    { instructions: SERVER_INSTRUCTIONS },
  );
  registerAddExpense(server, uid);
  registerAddExpenses(server, uid);
  registerUpdateExpense(server, uid);
  registerListExpenses(server, uid);
  registerListTags(server, uid);
  registerGetProgress(server, uid);
  return server;
};

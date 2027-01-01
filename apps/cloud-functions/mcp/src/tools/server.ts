import { McpServer, type McpServerFactory } from '@modelcontextprotocol/server';
import { appUrl, iconUrl, publicUrl } from '../config.js';
import { registerAddExpense } from './addExpense.js';
import { registerAddExpenses } from './addExpenses.js';
import { registerGetProgress } from './getProgress.js';
import { SERVER_INSTRUCTIONS } from './instructions.js';
import { registerListExpenses } from './listExpenses.js';
import { registerListTags } from './listTags.js';
import { registerUpdateExpense } from './updateExpense.js';

export const serverInfo = () => ({
  name: 'spendless',
  title: 'Spendless',
  description: 'Track expenses, budgets and spending progress',
  version: '1.0.0',
  websiteUrl: appUrl(),
  // Some clients read only the first icon.
  icons: [
    { src: iconUrl(), mimeType: 'image/png', sizes: ['512x512'] },
    { src: `${publicUrl()}/icon-192.png`, mimeType: 'image/png', sizes: ['192x192'] },
  ],
});

export const buildServer: McpServerFactory = (ctx) => {
  const uid = ctx.authInfo?.extra?.uid;
  if (typeof uid !== 'string' || uid === '') {
    throw new Error('MCP server built without an authenticated user');
  }
  const server = new McpServer(serverInfo(), { instructions: SERVER_INSTRUCTIONS });
  registerAddExpense(server, uid);
  registerAddExpenses(server, uid);
  registerUpdateExpense(server, uid);
  registerListExpenses(server, uid);
  registerListTags(server, uid);
  registerGetProgress(server, uid);
  return server;
};

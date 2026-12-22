import { McpServer, type McpServerFactory } from '@modelcontextprotocol/server';
import { appUrl, publicUrl } from '../config.js';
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
  version: '1.0.0',
  websiteUrl: appUrl(),
  icons: [192, 512].map((size) => ({
    src: `${publicUrl()}/icon-${size}.png`,
    mimeType: 'image/png',
    sizes: [`${size}x${size}`],
  })),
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

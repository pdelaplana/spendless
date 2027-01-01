import { defineInt, defineString } from 'firebase-functions/params';

const mcpPublicUrl = defineString('MCP_PUBLIC_URL');
const appUrlParam = defineString('APP_URL');
const iconUrlParam = defineString('MCP_ICON_URL', { default: '' });
const trustProxyHopsParam = defineInt('TRUST_PROXY_HOPS', { default: 2 });

export const SCOPE = 'spendless';
export const PENDING_REQUEST_TTL = 600;
export const AUTH_CODE_TTL = 300;
export const ACCESS_TOKEN_TTL = 3600;
export const REFRESH_TOKEN_TTL = 7776000;

const stripTrailingSlash = (url: string) => url.replace(/\/+$/, '');

export const publicUrl = (): string => stripTrailingSlash(mcpPublicUrl.value());

export const appUrl = (): string => stripTrailingSlash(appUrlParam.value());

// Gemini shows a connector icon only from a Google host, so a deploy can name one here.
export const iconUrl = (): string => iconUrlParam.value() || `${publicUrl()}/icon-512.png`;

export const resourceUrl = (): URL => new URL(`${publicUrl()}/mcp`);

export const trustProxyHops = (): number => trustProxyHopsParam.value();

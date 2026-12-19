# Implementation Plan: Spendless MCP Server for AI Assistants

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Only the `- [ ] Task N.M` lines are checkboxes. `conductor/workflow.md` marks them `[~]` and `[x] <sha>`.

**Track ID:** mcp-server_20261219
**Spec:** spec.md (same folder). Read it before each task.
**Created:** 2026-12-19
**Status:** [ ] Not started

## Overview

**Goal:** A user connects Claude or ChatGPT to their Spendless account. Then the user adds, reads and reconciles expenses in a conversation.

**Architecture:** A second Cloud Functions codebase holds one Express app. The app serves the MCP endpoint and a small OAuth 2.1 authorization server. A third Hosting site gives the app a stable origin. The PWA gets an approval page and a "Connected assistants" page that use callable functions.

**Tech Stack:** Node 22, ESM, TypeScript 5, `@modelcontextprotocol/server` 2.6, `@modelcontextprotocol/express` 2.0, `@modelcontextprotocol/node`, Express 5, zod 4, firebase-admin, firebase-functions v2, Vitest. PWA: React 19, Ionic, TanStack Query, i18next.

## Global Constraints

- Work on the branch `feat/mcp-server`, made from `development`. A push to `development` deploys to the dev project.
- Each task follows the Standard Task Workflow in `conductor/workflow.md`: failing tests first, then code, then coverage, commit, git note and SHA. The tasks below do not repeat those steps.
- New backend code is in `apps/cloud-functions/mcp` (package name `spendless-mcp`, `"type": "module"`). Do not add the SDK to `apps/cloud-functions/functions`.
- Tests in the new codebase use Vitest. Test files are `src/**/*.test.ts`. Mock `firebase-admin`. Coverage for new code is more than 80%.
- Lint with Biome. Copy `apps/cloud-functions/biome.json` rules: 2 spaces, single quotes, semicolons, line width 100.
- No tool and no route accepts an account ID. The user ID comes only from the access token or from `request.auth.uid`.
- Public base URL comes from the parameter `MCP_PUBLIC_URL`. App URL comes from `APP_URL`. Do not build URLs from the request host.
- MCP resource identity is `${MCP_PUBLIC_URL}/mcp`. Scope is `spendless`.
- Firestore collections (top level, exact names): `mcpClients`, `mcpAuthRequests`, `mcpAuthCodes`, `mcpConnections`, `mcpAccessTokens`, `mcpRefreshTokens`, `mcpRateLimits`. Each document with a user has the field `uid`. Each document that expires has the Timestamp field `expiresAt`.
- Lifetimes: pending request 10 minutes, code 5 minutes, access token 1 hour, refresh token 90 days from its creation.
- Tokens and codes are 32 random bytes in base64url. Firestore stores only the SHA-256 hex hash, as the document ID.
- Stored category values: `need`, `want`, `rituals`, `culture`, `connections`, `unexpected`. Labels: Essentials, Rewards, Rituals, Growth, Connections, Unexpected.
- Mood values: `happy`, `neutral`, `sad`, `angry`, `stressed`, `tired`. Default `neutral`.
- Limits: description 3 to 100 characters, amount at least 0.01, notes at most 500 characters, ratings 0 to 5, at most 3 tags.
- Free plan: `subscriptionTier !== 'premium'` reads no expense older than 30 days.
- New app text goes in `apps/mobile-pwa/src/i18n/locales/en.ts` and `pt.ts`.
- Phase exit tests need a deploy to the dev project. The owner runs them.

## Review Focus

The spec does not name these inputs. Each one has a test in the task that owns the code.

1. A date with no time, such as `2026-12-03`. The expense must show that calendar day in the app. Owner: Task 2.2.
2. A wallet name with different case or spaces, such as ` default wallet`. It must match "Default Wallet". Owner: Task 2.1.
3. An amount with more than 2 decimals, such as `12.345`. The tool saves `12.35`. Owner: Task 2.2.
4. An approval request that is expired or already used. The page says so and offers no Approve button. Owner: Tasks 1.6 and 1.8.
5. An authorize call with a redirect address that the client did not register. The server shows an error and does not redirect. Owner: Task 1.5.

---

## Phase 1: Sign-in and approval

The authorization server, token storage, the approval page, and an MCP endpoint with one test tool.

### Tasks

- [x] Task 1.1: Record the stack and make the new codebase. d8092aa
  - Modify `conductor/tech-stack.md`: add the MCP codebase, the three SDK packages, Express 5, zod 4, Vitest for that codebase, and the third Hosting site. Add a dated note.
  - Create `apps/cloud-functions/mcp/package.json` with scripts `build` (`tsc`), `typecheck` (`tsc --noEmit`), `lint` (`biome check src`), `test` (`vitest run`), `test:coverage` (`vitest run --coverage`). Set `"main": "lib/index.js"` and `"engines": {"node": "22"}`.
  - Create `tsconfig.json` (`module` and `moduleResolution` `NodeNext`, `target` `es2022`, `outDir` `lib`, `strict`), `vitest.config.ts`, and `hosting/404.html`.
  - Modify the root `package.json`: add `apps/cloud-functions/mcp` to `workspaces`.
  - Create `src/config.ts`: `publicUrl(): string`, `appUrl(): string`, `resourceUrl(): URL`, built from `defineString('MCP_PUBLIC_URL')` and `defineString('APP_URL')`. Export the lifetime constants from "Global Constraints".
  - Create `src/firebase.ts`: one `initializeApp()` call, and `export const db`.
  - Test `src/config.test.ts`: `resourceUrl().href` is `https://mcp.example.com/mcp` for `MCP_PUBLIC_URL=https://mcp.example.com`.
  - Read the installed SDK types. Make sure that `AuthInfo` has an `extra` field. If it does not, record the replacement in Task 1.7 before you continue.

- [x] Task 1.2: Token primitives. 573004d
  - Create `src/oauth/crypto.ts`: `randomToken(): string`, `sha256(value: string): string`, `verifyPkce(verifier: string, challenge: string): boolean`.
  - Test `crypto.test.ts`: `randomToken()` has 43 characters and two calls differ. `sha256('abc')` starts with `ba7816bf`. `verifyPkce` is true for the RFC 7636 pair (verifier `dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk`, challenge `E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM`) and false for a different verifier.

- [x] Task 1.3: Client identification. 612d32a
  - Create `src/oauth/cimd.ts`: `fetchClientMetadata(url: string): Promise<OAuthClient>`. Accept `https:` only. Resolve the host and refuse loopback, private, link-local and metadata addresses. Stop after 5 seconds or 64 KB. Follow no redirect. Make sure that the `client_id` in the document equals the URL.
  - Create `src/oauth/clients.ts`: `registerClient(body: unknown): Promise<OAuthClient>` (stores `mcpClients/{clientId}`, ID from `randomToken()`), and `resolveClient(clientId: string): Promise<OAuthClient | null>`. A client ID that parses as a URL goes to `fetchClientMetadata`. Any other ID is read from `mcpClients`.
  - Type: `OAuthClient = { clientId: string; clientName: string; redirectUris: string[] }`. If `client_name` is absent, use the host of the first redirect address as the name.
  - Each redirect address must be `https:` or a loopback `http:` address.
  - Tests: `http://` metadata URL is refused. A host that resolves to `10.0.0.5` or `169.254.169.254` is refused. A 70 KB body is refused. A document with a different `client_id` is refused. `registerClient` with no `redirect_uris` throws. `resolveClient` returns `null` for an unknown ID.

- [x] Task 1.4: Authorization store. d663f4d
  - Create `src/oauth/store.ts` with these functions. Types: `PendingRequest = { clientId, clientName, redirectUri, codeChallenge, state?: string, expiresAt }`. `TokenPair = { accessToken, refreshToken, expiresIn: 3600 }`.
    - `createPendingRequest(data: Omit<PendingRequest, 'expiresAt'>): Promise<string>` returns the request ID.
    - `getPendingRequest(id: string): Promise<PendingRequest | null>` returns `null` for an expired request.
    - `createAuthCode(requestId: string, uid: string): Promise<{ code: string; request: PendingRequest }>` deletes the pending request in the same transaction.
    - `exchangeAuthCode(code, clientId, redirectUri, verifier): Promise<TokenPair>` deletes the code, creates `mcpConnections/{id}` (`uid`, `clientId`, `clientName`, `createdAt`, `lastUsedAt`, `revokedAt: null`) and the two token documents.
    - `rotateRefreshToken(refreshToken, clientId): Promise<TokenPair>` marks the old token `usedAt`, sets `lastUsedAt` on the connection, and issues a new pair. A token that has `usedAt` revokes the connection and throws.
    - `revokeConnection(connectionId: string, uid?: string): Promise<void>` sets `revokedAt` and deletes the token documents of the connection.
    - `lookupAccessToken(token: string): Promise<{ uid, clientId, connectionId, expiresAt } | null>` returns `null` for an expired token or a revoked connection.
    - `listConnections(uid: string): Promise<Connection[]>` returns connections with `revokedAt == null`, newest first.
  - Each failure throws `OAuthError(code, description)` with an RFC 6749 code such as `invalid_grant`.
  - Tests: a code works one time. A wrong verifier, client or redirect address gives `invalid_grant`. An expired code gives `invalid_grant`. A rotated token works. The old refresh token then revokes the connection, and `lookupAccessToken` returns `null`. Firestore holds no raw token.
  - Modify `config/firestore.indexes.json`: add `fieldOverrides` with `"ttl": true` on `expiresAt` for `mcpAuthRequests`, `mcpAuthCodes`, `mcpAccessTokens` and `mcpRefreshTokens`. Add the composite index `mcpConnections` (`uid` ASC, `revokedAt` ASC, `createdAt` DESC).

- [x] Task 1.5: Authorization routes. 05a04e0
  - Create `src/oauth/rateLimit.ts`: `allow(key: string, max: number, windowSeconds: number): Promise<boolean>`, a fixed window counter in `mcpRateLimits/{key}`.
  - Create `src/oauth/routes.ts`: `oauthRouter(): express.Router` with these routes.
    - `GET /.well-known/oauth-authorization-server`: `issuer` is `MCP_PUBLIC_URL`. Include the four endpoints, `registration_endpoint`, `client_id_metadata_document_supported: true`, `code_challenge_methods_supported: ['S256']`, `grant_types_supported: ['authorization_code', 'refresh_token']`, `response_types_supported: ['code']`, `token_endpoint_auth_methods_supported: ['none']`, `scopes_supported: ['spendless']`.
    - `POST /oauth/register`: returns 201 with the client. Limit 20 per hour for each IP address.
    - `GET /oauth/authorize`: needs `response_type=code`, `client_id`, `redirect_uri`, `code_challenge`, `code_challenge_method=S256` and `resource` equal to the resource identity. Then redirect (302) to `${APP_URL}/connect/authorize?request=<id>`. Limit 30 per hour for each IP address.
    - `POST /oauth/token`: form body. Grants `authorization_code` and `refresh_token`. Returns `access_token`, `token_type: 'Bearer'`, `expires_in`, `refresh_token`, `scope`. Set `Cache-Control: no-store`. Limit 120 per hour for each IP address.
    - `POST /oauth/revoke`: revokes the connection of the token. Always returns 200.
  - If the client is unknown or the redirect address is not registered, `/oauth/authorize` returns a 400 HTML page and does not redirect. For each other error, it redirects to the redirect address with `error` and `state`.
  - Tests with `supertest`: the metadata has `registration_endpoint` and `client_id_metadata_document_supported: true`. An unregistered `redirect_uri` gives 400 and no `Location` header. A missing `code_challenge` redirects with `error=invalid_request`. A wrong `resource` redirects with `error=invalid_target`. A valid call redirects to the app URL with a request ID. The token route returns the JSON error `invalid_grant` with status 400. The 21st register call in one hour gets 429.

- [x] Task 1.6: Approval callables. e1abc42
  - Create `src/oauth/callables.ts` with `onCall` functions. If `request.auth` is absent, each one throws `unauthenticated`.
    - `mcpGetAuthorizationRequest({ requestId })` returns `{ clientName, redirectHost }`. An expired, used or unknown request throws `not-found`.
    - `mcpDecideAuthorization({ requestId, approve })` returns `{ redirectUrl }`. For approve, the URL has `code` and `state`. For deny, it deletes the request and the URL has `error=access_denied` and `state`.
  - Tests: no auth throws `unauthenticated`. Approve returns a URL on the registered redirect address with a code that `exchangeAuthCode` accepts for that `uid`. A second approve of the same request throws `not-found`. Deny returns `error=access_denied`.

- [x] Task 1.7: MCP endpoint with a test tool. 8ec6392
  - Create `src/oauth/verifier.ts`: `verifyAccessToken(token: string): Promise<AuthInfo>`. It uses `lookupAccessToken`. It returns `{ token, clientId, scopes: ['spendless'], expiresAt, resource: resourceUrl(), extra: { uid, connectionId } }`. It throws the SDK invalid token error for `null`.
  - Create `src/tools/server.ts`: `buildServer: McpServerFactory`. It reads `ctx.authInfo.extra.uid`. In this task it registers one tool, `whoami`, that returns the display name of the Firebase user.
  - Create `src/app.ts`: `createApp(): express.Express`. Use `createMcpExpressApp`, mount `oauthRouter()`, mount `mcpAuthMetadataRouter` for the protected resource metadata, and mount `app.all('/mcp', auth, handler)`. Build `auth` with `requireBearerAuth({ verifier, requiredScopes: ['spendless'], resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resourceUrl()), expectedResource: resourceUrl() })`. Build `handler` with `toNodeHandler(createMcpHandler(buildServer))`.
  - Create `src/index.ts`: `export const mcp = onRequest({ region: 'us-central1' }, createApp())`, and export the callables.
  - Tests with `supertest`: `POST /mcp` with no token gives 401 and a `WWW-Authenticate` header with `resource_metadata`. `GET /.well-known/oauth-protected-resource/mcp` names `MCP_PUBLIC_URL` as the authorization server. A valid token lists the tool `whoami`. A token of a revoked connection gives 401.

- [x] Task 1.8: Approval page in the PWA. b2bdfa0
  - Modify `apps/mobile-pwa/src/routes/routes.constants.ts`: add `CONNECT_AUTHORIZE: '/connect/authorize'`.
  - Create `apps/mobile-pwa/src/routes/postSignInRedirect.ts`: `savePostSignInRedirect(path: string): void` and `takePostSignInRedirect(): string | null`, with the `sessionStorage` key `postSignInRedirect`. Accept only paths that start with `/connect/authorize`.
  - Modify `ProtectedRoute.tsx`: before the redirect of a signed-out user, call `savePostSignInRedirect` with the current path and query.
  - Modify `AppRoutes.tsx`: add the protected route. In each place that sends a signed-in user to `ROUTES.SPENDING` or `ROUTES.ROOT`, use `takePostSignInRedirect()` first.
  - Create `apps/mobile-pwa/src/hooks/functions/useMcpAuthorization.ts`: `useMcpAuthorizationRequest(requestId)` (query) and `useMcpDecideAuthorization()` (mutation). Follow `useCreateCustomerPortalSession.ts`.
  - Create `apps/mobile-pwa/src/pages/settings/ConnectAuthorizePage.tsx`. It reads `request` from the query. It shows the assistant name, the redirect host, the access statement and the data statement from step 4 of "Sign-in and approval" in the spec. Approve and Deny call the mutation and then set `window.location.href` to `redirectUrl`.
  - If the request query fails with `not-found`, the page shows the expired message and no Approve button.
  - Add the `connectAssistant` text group to `en.ts` and `pt.ts`.
  - Tests (Vitest, Testing Library): the page shows the client name and host. Approve calls the mutation with `approve: true`. A `not-found` error shows the expired text and no Approve button. `takePostSignInRedirect` returns the saved path one time and ignores `/settings`.

- [x] Task 1.9: Hosting site and pipeline. e52113d
  - Modify `firebase.json`: add the functions entry `{ "source": "apps/cloud-functions/mcp", "codebase": "mcp", "runtime": "nodejs22" }`. Give it the same `ignore` list and the same `predeploy` command as the first entry. Add the Hosting entry `{ "target": "mcp", "public": "apps/cloud-functions/mcp/hosting", "rewrites": [{ "source": "**", "function": { "functionId": "mcp", "region": "us-central1" } }] }`.
  - Modify `.firebaserc`: add the target `mcp` with the site `spendless-dev-mcp` for the dev project and `spendless-mcp` for production.
  - Modify `.github/workflows/deploy.yml`. Upload and download a second artifact, `mcp-lib`, at `apps/cloud-functions/mcp/lib`. Write `apps/cloud-functions/mcp/.env` with `MCP_PUBLIC_URL`, `APP_URL`, `SENTRY_DSN` and `ENVIRONMENT`. Keep the Hosting step as `--only hosting:pwa`. Add the step `Deploy MCP Hosting` with `--only hosting:mcp` after the functions deploy step. Add `VITE_MCP_URL` to the build step.
  - `MCP_PUBLIC_URL`, `APP_URL` and `VITE_MCP_URL` come from GitHub environment variables (`vars`).
  - Owner steps, to list in the phase verification: create the two Hosting sites, set `MCP_PUBLIC_URL` (with no trailing slash) and `APP_URL` in each GitHub environment, and connect `mcp.getspendless.com` to the production site.
  - Make sure that `npm run lint`, `npm run typecheck`, `npm test` and `npm run build` pass from the repository root.

### Verification

- Owner: before the first merge to `development`, make sure that the two Hosting sites and the GitHub variables exist, because the deploy fails without them.
- Owner: create the two Hosting sites, `spendless-dev-mcp` in the dev project and `spendless-mcp` in production.
- Owner: in each GitHub environment, set the variables `MCP_PUBLIC_URL` and `APP_URL`. Write `MCP_PUBLIC_URL` with no trailing slash. The build sets `VITE_MCP_URL` from `MCP_PUBLIC_URL`, so do not set `VITE_MCP_URL`.
- Owner: connect `mcp.getspendless.com` to the production site.
- Owner, in the dev project: `curl https://spendless-dev-mcp.web.app/.well-known/oauth-protected-resource/mcp` returns JSON, not HTML.
- Owner, after the dev deploy: make sure that the per-address limit sees the real client address. The `TRUST_PROXY_HOPS` value (default 2) must match the number of proxies in front of the function. If it differs, set the GitHub variable `TRUST_PROXY_HOPS`.
- Owner: make sure that a request through the public host reaches `/mcp`, because the SDK host check is disabled.
- Owner: make sure that the approval page address (`/connect/authorize`) cannot load inside a frame.
- Owner: make sure that Google sign-in still works on the dev deploy.
- Owner: add `https://spendless-dev-mcp.web.app/mcp` as a custom connector in Claude. Sign in, approve, and call `whoami`. Claude shows the name of the user.

## Phase 2: Tools

The six tools, the server instructions and the tool rate limit.

### Tasks

- [x] Task 2.1: User context and wallets. 5eb630b
  - Create `src/data/context.ts`: `loadContext(uid: string): Promise<UserContext>`.
  - Type: `UserContext = { uid, currency, plan: 'essentials' | 'premium', historyStart: Date | null, period: Period | null, wallets: Wallet[] }`.
  - The period is the app rule: `closedAt == null`, `orderBy('startAt', 'desc')`, `limit(1)`. `historyStart` is 30 days ago for a plan that is not `premium`.
  - If the account is absent or `onboardingCompleted` is not `true`, throw `ToolMessage('Finish setup in the Spendless app first.')`.
  - Create `src/data/wallets.ts`: `resolveWallet(ctx: UserContext, name?: string): Wallet`, and `recomputeWalletBalance(uid, periodId, walletId): Promise<Wallet>`. The balance is the sum of `amount` where `periodId` and `walletId` match, as in `useUpdateWalletBalance.ts`.
  - `resolveWallet` with no name returns the wallet with `isDefault`. A name matches after trim and with no case difference. No match throws `ToolMessage` with the list of wallet names.
  - Create `src/tools/errors.ts`: `class ToolMessage extends Error`, and `toToolResult(fn)` that turns a `ToolMessage` into a tool result with `isError: true`.
  - Tests: two open periods give the one with the newest `startAt`. No open period gives `period: null`. `onboardingCompleted: false` throws the setup message. ` default wallet` resolves to "Default Wallet". An unknown name throws with the names `Default Wallet, Fun`. The balance of expenses 10 and 2.5 is 12.5.

- [x] Task 2.2: `add_expense`. 00acb1d
  - Create `src/data/spending.ts`: `buildSpendDoc(ctx, wallet, input: ExpenseInput, now: Date): SpendDoc`, `saveSpend(uid, doc): Promise<SavedExpense>`, `toExpense(id, doc, walletNames): Expense`.
  - `SpendDoc` has the fields of `mapToFirestore` in `spendUtils.ts`.
    - `accountId` (the `uid`), `periodId`, `walletId`, `date`, `category`, `amount`, `description`.
    - `notes` (default `''`), `tags`, `recurring: false`, `personalReflections: []`.
    - `emotionalState`, `emotionalContext`, `satisfactionRating` (default 0), `necessityRating` (default 0).
    - `createdAt`, `updatedAt`.
  - Input names map to stored names: `mood` to `emotionalState`, `moodContexts` to `emotionalContext`.
  - Create `src/tools/schemas.ts`: the zod schema `expenseInput` with the limits in "Global Constraints". Round `amount` to 2 decimals. Trim tags, drop empty tags, and remove duplicates with no case difference.
  - A date with no time is saved as 12:00 UTC of that day. No date is saved as `now`.
  - Create `src/tools/addExpense.ts`: `registerAddExpense(server, uid)`. No open period throws `ToolMessage('Start a period in the Spendless app first.')` and saves nothing.
  - The result is `{ expense, wallet: { name, limit, spent, available }, moodMissing }`. If the input has no `mood`, `moodMissing` is `true`.
  - Tests: the saved document equals the `mapToFirestore` shape for a full input. `12.345` is saved as `12.35`. `2026-12-03` is saved as `2026-12-03T12:00:00Z`. A 2-character description is refused. A fourth tag is refused. An unknown wallet saves nothing. With the `mood` value `stressed`, `moodMissing` is `false`. The wallet balance in the result includes the new amount.

- [x] Task 2.3: `add_expenses`. 00acb1d
  - Create `src/tools/addExpenses.ts`: `registerAddExpenses(server, uid)`. Input: `{ expenses: ExpenseInput[] }`, 1 to 100 items, and each item needs `date`.
  - Each valid line is saved to the current period with `buildSpendDoc`, in one Firestore batch. A line that fails goes to `skipped` with `{ index, reason }`, and the other lines are still saved.
  - For a plan that is not `premium`, a line dated before `historyStart` is skipped with the reason `Older than 30 days. Older history needs premium.`
  - Call `recomputeWalletBalance` one time for each wallet that got expenses.
  - The result is `{ saved: Expense[], skipped, wallets }`. It has no `moodMissing` field.
  - Tests: 3 lines with one bad description give 2 saved and 1 skipped with index 1. A line dated before the period start is saved to the current period with its own date. A free user line dated 45 days ago is skipped. 101 lines are refused. Two lines for one wallet cause one balance update. No open period saves nothing.

- [x] Task 2.4: `update_expense`. ea65ee3
  - Create `src/tools/updateExpense.ts`: `registerUpdateExpense(server, uid)`. Input: `expenseId` and each field of `expenseInput` as optional.
  - Read `accounts/{uid}/spending/{expenseId}`. An absent document, or a document older than `historyStart`, throws `ToolMessage('Expense not found.')`.
  - A wallet name resolves in the wallets of the period of the expense. If the wallet changes, recompute the old wallet and the new wallet. If the amount changes, recompute the wallet.
  - Set `updatedAt`. Do not change `periodId`, `createdAt` or `accountId`.
  - Tests: a mood update changes only `emotionalState` and `updatedAt`. An amount change updates the wallet balance. A wallet change updates two wallets. An ID of a different user is not found, because the path uses the token `uid`.

- [x] Task 2.5: `list_expenses` and `list_tags`. a705c58
  - Create `src/tools/listExpenses.ts`. Input: `from`, `to`, `category`, `walletName`, `limit` (default 20, maximum 100), `cursor`. Order by `date` descending.
  - With no date range, filter `periodId` to the current period. With a date range, filter on `date` across periods.
  - Raise `from` to `historyStart` for a plan that is not `premium`. In that case, add `note: 'History older than 30 days needs premium.'` to the result.
  - `walletName` resolves to the wallet IDs with that name in the periods in range, then filters with `walletId in` (at most 30 IDs).
  - The cursor is the base64url of the last document ID. The result is `{ expenses, nextCursor, note? }`.
  - Create `src/tools/listTags.ts`. Read the 200 newest expenses on or after `historyStart`. Count tags. Return at most 50, most used first, as `{ tags: [{ name, count }] }`.
  - Mark the two tools with `annotations: { readOnlyHint: true }`.
  - Modify `config/firestore.indexes.json`: add the `spending` composite indexes that these queries need and that the file does not have. Candidates: (`periodId`, `category`, `date` DESC), (`periodId`, `walletId`, `date` DESC), (`category`, `date` DESC), (`walletId`, `date` DESC).
  - Tests: the default call filters on the current period. A free user with `from` 60 days ago gets a query that starts 30 days ago, and the note. `limit: 500` is refused. The second page starts after the cursor. Tags `food` (3 times) and `gift` (1 time) come back in that order. A 51st tag is dropped.

- [x] Task 2.6: `get_progress`. 45cb2ca
  - Create `src/tools/getProgress.ts`. Mark it read-only.
  - Current period: sum the expenses of the period that are dated on or after `historyStart`. `spent` is the sum of those dated now or earlier. `scheduled` is the sum of those with a future date. `left` is `targetSpend - spent - scheduled`.
  - Return `period: { name, startAt, endAt, daysLeft }`, `targetSpend`, `spent`, `scheduled`, `left`, `wallets: [{ name, limit, spent, available }]`, `categories: [{ category, label, total }]`, `currency`, `plan`, `pastPeriods`.
  - `pastPeriods`: the 5 periods before the current period by `startAt`, newest first. Each has `name`, `startAt`, `endAt`, `budget` and `spent`. `budget` is the sum of the wallet limits. If the period has no wallets, `budget` is `targetSpend`. `spent` is a Firestore `sum('amount')` aggregate on `periodId`, with no 30-day rule.
  - No open period returns `period: null` with `pastPeriods` and the start message.
  - Tests: expenses 100 (past) and 40 (future) with `targetSpend` 1000 give `spent` 100, `scheduled` 40, `left` 860. A free user expense dated 40 days ago is not in `spent`. `pastPeriods` has 5 entries for 7 older periods, newest first. A past period with wallet limits 300 and 200 has `budget` 500.

- [x] Task 2.7: Server instructions, registration and the tool rate limit. f6fd151
  - Create `src/tools/instructions.ts`: `export const SERVER_INSTRUCTIONS: string`. It carries these rules from the spec: how to pick a category, automatic tagging, the receipt rule, the one mood question, the six reconciliation steps and the "More rules" list. It tells the assistant to send the local date of the user.
  - Modify `src/tools/server.ts`: remove `whoami`. Register the six tools. Pass `instructions: SERVER_INSTRUCTIONS` to `McpServer`. Wrap each handler with `toToolResult`.
  - Before each tool runs, call `allow('tools:' + uid, 120, 3600)`. A refused call returns `ToolMessage('Too many requests. Try again later.')`.
  - Put the matching rules in the tool descriptions: `add_expense` (category, tags, receipt, mood), `add_expenses` (statement lines only, approved list, no mood question), `list_tags` (call before the first add).
  - Tests: the server lists exactly `get_progress`, `list_expenses`, `list_tags`, `add_expense`, `add_expenses`, `update_expense`. No tool name contains `delete`. The 121st call in one hour returns the rate message. `SERVER_INSTRUCTIONS` contains `3 days` and `one time`.

### Verification

- Owner, in the dev project with Claude: run the conversation in "Summary" of the spec. Make sure that the expense, the wallet balance and the mood are correct in the app.
- Owner: give Claude a CSV file and a PDF file with one line that is missing in the app. Make sure that Claude shows the three lists and waits. After "yes", the missing line is in the current period. A second run adds nothing.
- Owner: connect ChatGPT in the same way. If ChatGPT needs a developer mode, record that limit in this file.

## Phase 3: Connected assistants

The settings page, disconnect, account deletion cleanup and text.

### Tasks

- [x] Task 3.1: Connection callables. 2499cab
  - Modify `apps/cloud-functions/mcp/src/oauth/callables.ts`: add `mcpListConnections()` that returns `{ connections: [{ id, clientName, createdAt, lastUsedAt }] }` with ISO dates, and `mcpRevokeConnection({ connectionId })` that returns `{ success: true }`.
  - If the connection has a different `uid`, `mcpRevokeConnection` throws `not-found`.
  - Export the two functions from `src/index.ts`.
  - Tests: the list has only the connections of the caller and no revoked connection. A revoke of a connection of a different user throws `not-found` and changes nothing. After a revoke, `lookupAccessToken` returns `null` for the token of that connection.

- [x] Task 3.2: Connected assistants page. 055af77
  - Modify `routes.constants.ts`: add `SETTINGS_ASSISTANTS: '/settings/assistants'`. Add the route to `SettingsRoutes` in `AppRoutes.tsx`.
  - Create `apps/mobile-pwa/src/hooks/functions/useMcpConnections.ts`: `useMcpConnections()` (query key `['mcpConnections']`) and `useMcpRevokeConnection()` (invalidates that key).
  - Create `apps/mobile-pwa/src/pages/settings/ConnectedAssistantsPage.tsx`. It shows `import.meta.env.VITE_MCP_URL` with a copy button and three short steps to connect. It lists each connection with the name, the date connected and the date last used. Disconnect asks one time with an `IonAlert`, then calls the mutation.
  - Use `useInfiniteScrollList`, `LoadingState` and `EmptyState` for the list, as `docs/SHARED_LIST_COMPONENTS.md` describes.
  - Modify `SettingsPage.tsx`: add one `IonItem` that links to the page.
  - Add the `connectedAssistants` text group to `en.ts` and `pt.ts`.
  - Tests: the page shows the address and two connections. The empty state shows with no connection. Disconnect calls the mutation with the connection ID after the alert. Copy writes the address to the clipboard.

- [x] Task 3.3: Account deletion cleanup. 27d4f8e
  - Modify `apps/cloud-functions/functions/src/jobs/deleteAccount.ts`: before the account document is deleted, delete each document where `uid == userId` in `mcpConnections`, `mcpAccessTokens`, `mcpRefreshTokens` and `mcpAuthCodes`. Delete `mcpRateLimits/tools:{userId}`.
  - Use the collection names as string constants in that file. The CommonJS codebase cannot import from the new codebase.
  - Test in `apps/cloud-functions/functions/src/__tests__/jobs/`: the job queries the four collections with the user ID and deletes the documents that come back.

### Verification

- Owner, in the dev project: open Settings, then Connected assistants. The Claude connection is in the list.
- Owner: disconnect it. The next request from Claude fails and Claude asks to connect again.
- Owner: make sure that the page text is correct in English and in Portuguese.

## Final Verification

- [ ] All acceptance criteria in spec.md are met
- [x] `npm run lint`, `npm run typecheck` and `npm test` pass from the repository root
- [x] Coverage of `apps/cloud-functions/mcp` is more than 80%
- [x] `conductor/tech-stack.md` describes the new codebase
- [ ] The owner connected `mcp.getspendless.com` to the production site

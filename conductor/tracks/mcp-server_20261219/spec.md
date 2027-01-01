# Specification: Spendless MCP Server for AI Assistants

**Track ID:** mcp-server_20261219
**Type:** Feature
**Created:** 2026-12-19
**Status:** Approved by the owner on 2026-12-19

## Summary

Spendless offers an MCP server. MCP (Model Context Protocol) is the standard that lets an AI assistant use an outside service. A Spendless user connects an assistant such as Claude or ChatGPT to their account one time. After that, the user adds expenses, reads expense history and sees progress in a conversation.

```
You:       I spent 12 euros on lunch
Assistant: Saved €12.00 "Lunch" under Essentials, Default Wallet.
           How did it feel?
You:       bit of a stress-buy
Assistant: Added "stressed".
You:       how am I doing this month?
Assistant: €640 of €1,000 spent, 9 days left. Rewards is your
           biggest category.
```

## Why

The owner wants people to log and review spending where they already talk to an assistant. Logging becomes faster than the app form. The mindful part of Spendless must survive that speed, so the assistant asks one light question about the mood after it saves.

## Decisions the owner made

- The server is for every Spendless user, on the free plan and on premium.
- A user signs in with their Spendless account and approves access. There are no pasted keys.
- The assistant saves the expense first. Then it asks one time how the purchase felt. If the user answers, the assistant adds the mood. If the user does not answer, the assistant does not ask again.
- Spendless issues the access itself (Option 1 in "Approaches"). No outside sign-in company is involved.
- A user can give the assistant a PDF or CSV file, such as a bank statement. The assistant compares the file with the expenses in Spendless. If a line of the file is not in Spendless, the assistant creates a new expense for it.
- An expense from a file always goes into the current period. It keeps the date of its line.

## Goals

- A user connects Claude or ChatGPT with one address and the normal Spendless sign-in.
- An expense that an assistant adds looks the same in the app as an expense from the app form. The wallet balance is correct.
- A user sees each connected assistant in the app and can disconnect it. Access stops at once.
- An assistant reads and writes only the data of the user who approved it.

## Non-goals

- Deleting expenses. A wrong delete cannot be undone, so delete stays in the app.
- Creating or closing periods, wallets and recurring expenses.
- Storing receipt photos or statement files in Spendless. The server does not read files.
- A "checked against statement" mark on expenses. It can come later.
- Income, refunds and transfers from a statement. Only money that the user spent becomes an expense.
- Reading AI coach chats and AI insights. Those stay premium features of the app.
- A listing in the Claude or ChatGPT connector directories. Users add the server as a custom connector. A directory listing is a later project.
- Changes to the AI coach or to `getCurrentActivePeriod`.

## Anti-goals

- A new outside company that processes user sign-ins. `conductor/product.md` promises privacy first.
- A free user who gets more history from the assistant than from the app.
- An assistant that questions the user about mood and ratings before each save.
- Wallet totals that differ between the app and the assistant.
- A statement that fills the app with duplicate expenses.

## Approaches

Firebase Authentication cannot issue access to outside apps. Version 2 of the MCP TypeScript SDK checks access tokens but does not issue them. The choice was who issues the access.

1. **Spendless issues the access (chosen).** The approval page is in the app, behind the existing sign-in. The backend creates and checks the access tokens. No new company sees users, there is no monthly fee, and disconnect is under Spendless control. The cost is security-sensitive code that Spendless owns and must keep in line with the standard.
2. **An outside sign-in company issues the access** (Stytch, WorkOS, Auth0). There is less security code to write. The cost is a new processor of user sign-ins, fees that grow with users, and a second account system to keep matched with Firebase.
3. **Dropped.** The old sign-in helpers of the SDK are frozen. A move to another host puts the server away from the data and the code.

The owner picked approach 1 because privacy is a core promise, and Spendless wants to own the approval page and the disconnect list.

## Constraints

- **The Admin SDK ignores `config/firestore.rules`.** Each read and write uses the user ID from the access token to build the path `accounts/{uid}/...`. No tool accepts an account ID as input.
- **Current period.** Use the app rule in `useFetchCurrentPeriod.ts`: `closedAt == null`, newest `startAt`, one result. Do not use `getCurrentActivePeriod`, which uses a date range and can pick a different period.
- **Expense shape.** Write the same fields as `mapToFirestore` in `apps/mobile-pwa/src/hooks/api/spend/spendUtils.ts`. Apply the limits in `spendValidation.ts`: description 3 to 100 characters, amount at least 0.01, notes at most 500 characters, ratings 0 to 5.
- **Mood values.** Use the lowercase values `happy`, `neutral`, `sad`, `angry`, `stressed`, `tired`. An expense with no mood is saved as `neutral`, as the app does.
- **Categories.** Stored values and display names: `need` Essentials, `want` Rewards, `rituals` Rituals, `culture` Growth, `connections` Connections, `unexpected` Unexpected.
- **Wallet balance.** After each add or edit, set `currentBalance` of the wallet to the sum of its expenses in the period, as `useUpdateWalletBalance.ts` does. If an edit moves the expense to a different wallet, update the two wallets. Wallets are at `accounts/{uid}/periods/{periodId}/wallets/{walletId}`.
- **Free plan history.** Copy `computeSubscriptionDateRange`: if `subscriptionTier` is not `premium`, no expense older than 30 days is returned.
- **Standard.** Follow the MCP authorization specification of 2026-07-28: OAuth 2.1 authorization code with PKCE (S256), protected resource metadata (RFC 9728), authorization server metadata (RFC 8414), and the `resource` parameter.
- **Project rules.** Follow `conductor/workflow.md`: tests first, more than 80% coverage for new code, and an update of `conductor/tech-stack.md` before the build starts. Use Biome. New app text goes in `en.ts` and `pt.ts`. The connections list uses the shared list components.

## Design

### Parts

| Part | Where | What it does |
|------|-------|--------------|
| MCP endpoint | new Cloud Functions codebase | Checks the access token, runs the tools |
| Authorization endpoints | same codebase | Metadata, client registration, authorize, token, revoke |
| Approval page | PWA, protected route | Shows who asks for access, Approve or Deny |
| Connected assistants | PWA settings | Lists connections, disconnects one, shows the address to copy |

### Backend location (builder's call, with a recommendation)

Version 2 of the SDK (`@modelcontextprotocol/server` 2.6, `@modelcontextprotocol/express` 2.0) is ESM only, needs Node 20 or later, and depends on zod 4. The current functions package compiles to CommonJS with TypeScript 4.9. The recommendation is a second codebase, for example `apps/cloud-functions/mcp`. Add it to the `functions` array in `firebase.json` with the codebase name `mcp`. It uses ESM, TypeScript 5 and Node 22. The CI pipeline in `.github/workflows/deploy.yml` then builds, tests and deploys the two codebases.

One HTTPS function serves an Express app with these routes:

- `POST /mcp`: the MCP endpoint. Streamable HTTP, stateless, JSON responses. No server-side sessions.
- `GET /.well-known/oauth-protected-resource/mcp` and `GET /.well-known/oauth-authorization-server`: the metadata documents.
- `POST /oauth/register`, `GET /oauth/authorize`, `POST /oauth/token`, `POST /oauth/revoke`.

The public address is one stable origin per environment (see "Public address"). Phase 1 must prove that the MCP and `.well-known` routes answer correctly at that address.

The authorization server metadata must include `registration_endpoint` and `client_id_metadata_document_supported: true`. ChatGPT reads these two fields to select its method.

### Sign-in and approval

1. The user pastes the Spendless MCP address into the assistant. The assistant gets a 401 response, reads the metadata and starts the authorization flow.
2. The assistant identifies itself in one of two ways, and the server supports the two. With a Client ID Metadata Document, the client ID is an HTTPS URL that the server fetches. With Dynamic Client Registration, the assistant registers at `/oauth/register`. Claude and ChatGPT support the two methods. All clients are public clients with no secret.
3. `/oauth/authorize` makes sure that the client, the redirect address, the PKCE challenge and the `resource` value are valid. It stores a pending request that expires after 10 minutes. Then it redirects the browser to the PWA approval page with the request ID.
4. The approval page needs a signed-in user. If the user is signed out, the normal sign-in runs and then returns to the page. The page shows the name of the assistant, the host that receives the access, and a plain statement of what access means: the assistant can read expenses and progress, and add and edit expenses. The page also says that this spending data goes to the company that operates the assistant.
5. Approve calls a callable function with the Firebase sign-in of the user. The function creates a one-time code that expires after 5 minutes and returns the redirect address. Deny returns the user to the assistant with an `access_denied` error.
6. The assistant exchanges the code at `/oauth/token` with its PKCE verifier.

Rules for tokens:

- Tokens are random values of 256 bits. Only a SHA-256 hash is stored.
- An access token lives for 1 hour. A refresh token is replaced on each use. If an old refresh token is used again, the whole connection is revoked.
- A connection that is not used for 90 days expires.
- There is one scope, `spendless`, for read and write.
- Token data is stored in new top-level Firestore collections. The default deny rule in `config/firestore.rules` already blocks client access to them. Do not store token data under `accounts/{uid}`, because the rules let the user write there.
- The fetch of a Client ID Metadata Document accepts HTTPS only, refuses private network addresses, and has a size limit and a time limit.
- The registration, authorize and token routes have rate limits.

### Tools

All tool results are data. The assistant writes the sentences, in the language of the user.

| Tool | Input | Result |
|------|-------|--------|
| `get_progress` | none | Current period (name, dates, days left). Target spend, spent, scheduled and amount left. Each wallet (limit, spent, available). Totals per category, currency and plan. The past periods list |
| `list_expenses` | optional: date range (from, to), category, wallet name, limit (default 20, maximum 100), cursor | Expenses, newest first, with a cursor for the next page. For a free user, the result says that history older than 30 days needs premium |
| `list_tags` | none | The tags that the user already uses, most used first, at most 50 |
| `add_expense` | amount, description, category. Optional: date, wallet name, notes, tags, mood, mood contexts, satisfaction rating, necessity rating | The saved expense, the wallet figures after the save, and a `moodMissing` flag |
| `add_expenses` | a list of 1 to 100 expenses. Each has the same fields as `add_expense` and must have a date | The saved expenses, the skipped lines with a reason for each, and the wallet figures of each wallet that changed |
| `update_expense` | expense ID and the fields to change | The updated expense and the wallet figures |

Behavior:

- `get_progress` uses the formula in `PeriodSpendingView.tsx`. It sums the expenses of the current period. "Spent" is the sum of expenses dated now or earlier. "Scheduled" is the sum of expenses with a future date. The amount left is `targetSpend` of the period minus spent minus scheduled. The app applies the 30-day rule of the free plan to these sums, so the tool applies it too.
- `get_progress` also returns a past periods list, so the assistant can compare periods. The list follows the Spend vs Budget chart of the app (`SpendVsBudgetPage.tsx` and `useFetchPeriods.ts`). It holds the 5 periods before the current period, newest first. Each entry has the name, the dates, the budget and the total spent. The budget is the sum of the wallet limits of that period. The total spent is the sum of all expenses of that period. The app shows this chart on the free plan with no 30-day limit, so the list is the same for free and premium users. The list has totals only. It has no category totals and no single expenses of past periods.
- `list_expenses` returns expenses of the current period by default. If a date range is given, it returns expenses of all periods in that range.
- Tags are automatic. Before the first `add_expense` of a conversation, the assistant calls `list_tags`. It reuses an existing tag that fits the expense. If no existing tag fits, it creates a new tag. It applies at most 3 tags to one expense. If nothing fits, it applies no tag. In its reply, the assistant names the tags that it applied, so that the user can correct them. Tags that the user says are always stored. The tool descriptions and the server instructions carry these rules.
- `list_tags` reads the tags of the 200 newest expenses that the plan of the user can read. The app builds its tag suggestions from loaded expenses in the same way (`getUsedSpendingTags` in `SpendingAccountProvider.tsx`). The builder can adjust the numbers.
- Receipts. The assistant reads a photo of a receipt itself. The server gets no image and has no receipt tool. A receipt becomes one expense for the total. If the user asks for a split, the assistant makes more than one expense from a receipt. Before it saves an expense from a receipt, the assistant states the amount, the description and the date that it read. Then it waits for a yes from the user. This is the only case where the assistant asks before it saves. A typed expense is still saved at once. The tool description of `add_expense` and the server instructions carry these rules.
- `add_expense` always saves to the current period. If there is no open period, the tool saves nothing and returns a message that tells the user to start a period in the app.
- If no wallet is named, the tool uses the default wallet of the period. If a named wallet does not exist, the tool returns the list of wallet names and saves nothing.
- If the account does not exist or onboarding is not complete, each tool returns a message. The message tells the user to finish setup in the app.
- If no date is given, the tool uses the current time. The tool description tells the assistant to send the local date of the user.
- `update_expense` is how the assistant adds the mood after the follow-up question. It can edit an expense of any period that the plan of the user can read.
- The server instructions and the tool descriptions also tell the assistant three things: how to pick a category, to ask one time how the purchase felt after a save with no mood, and not to ask again.
- Read tools carry the read-only tool annotation. Write tools do not.
- Each user has a limit of 120 tool calls per hour. One `add_expenses` call counts as one call. The builder can adjust the number.

### Reconciliation with a statement file

The assistant reads the PDF or CSV file itself, as it does with a receipt photo. The server gets no file. The server instructions and the description of `add_expenses` carry the rules for the assistant.

```
You:       [bank-december.csv] reconcile this with Spendless
Assistant: 42 lines. 35 are in Spendless already.
           Missing (6):
             Dec 03  €18.40  Pharmacy       Essentials
             Dec 05  €9.99   Streaming      Rituals
             ...
           Amount differs (1): Dec 09 Groceries, file €54.20, app €45.20
           In the app but not in the file (2): ...
           Add the 6 missing expenses?
You:       yes
Assistant: Added 6 to "December".
```

Rules for the assistant:

1. Read the file. Keep only the lines where the user spent money.
2. Call `list_expenses` with the date range of the file. Read all pages.
3. Match each line to an expense. A match has the same amount and a date at most 3 days apart. If more than one expense fits, the description decides. Each expense matches one line at most.
4. Show three lists: lines that are missing in Spendless, matches where the amount differs, and expenses that are in the app but not in the file. For each missing line, show the category that the assistant picked.
5. Wait for the user to approve the missing list. The user can remove lines or change categories first.
6. Call `add_expenses` with the approved lines. Then tell the user what was added, and which lines were skipped and why.

More rules:

- The assistant does not ask about the mood for expenses from a file. They are saved as `neutral`, and the result has no `moodMissing` flag.
- Automatic tagging applies, with the same rules as for one expense.
- The assistant only reports a different amount. If the user asks, it corrects the expense with `update_expense`.
- The assistant only reports expenses that are in the app but not in the file. It cannot delete them.
- If the currency of the file is not the currency of the account, the assistant says so and adds nothing.

Rules for `add_expenses`:

- Each expense goes into the current period, as with `add_expense`. This is also true for a line with a date before the start of the period. The expense keeps the date of its line. No closed period changes.
- If there is no open period, the tool saves nothing and returns a message that tells the user to start a period in the app.
- If no wallet is named, the tool uses the default wallet of the period. If the named wallet does not exist, the tool skips the line and returns the wallet names.
- A line that breaks a limit in `spendValidation.ts` is skipped and returned with the reason. The other lines are still saved.
- For a free user, the tool skips each line that is older than 30 days. The assistant cannot read those expenses, so it cannot find a duplicate. The result says that older history needs premium.
- After the saves, the tool sets `currentBalance` one time for each wallet that got expenses.
- The tool does not look for duplicates. The match in step 3 is the protection against them.
### App changes

- **Approval page.** A protected route in the PWA, as described in "Sign-in and approval".
- **Connected assistants.** An entry in settings. The page shows the MCP address with a copy button and short steps to connect. It lists each connection with the assistant name, the date connected and the date last used. Disconnect revokes the connection at once. Callable functions do the list and the disconnect, because the client cannot read the token collections.
- **Account deletion.** `jobs/deleteAccount.ts` also deletes the connections and tokens of the user.

## Acceptance Criteria

- [ ] In the dev project, Claude connects as a custom connector with the Spendless address, the Spendless sign-in and the approval page.
- [ ] In the dev project, ChatGPT connects in the same way. If ChatGPT restricts custom connectors to a developer mode, the track records that limit.
- [ ] An expense added by an assistant appears in the app in the current period, with the correct category, wallet and wallet balance.
- [ ] An expense added with no tag named gets a fitting existing tag, and the assistant names the tag in its reply. If no existing tag fits, a new tag is created.
- [ ] For a receipt photo, the assistant states the amount, the description and the date and waits for a yes. Then it saves one expense for the total.
- [ ] For a CSV file and a PDF file, the assistant shows the three lists and waits for a yes. Then it adds only the missing lines, and a second run with the same file adds nothing.
- [ ] An expense from a file with a date before the current period appears in the current period in the app. It has the date of its line. The wallet balance includes it, and no closed period changes.
- [ ] For a free user, `add_expenses` saves no line that is older than 30 days.
- [ ] After a save with no mood, the assistant asks one time. An answer is stored on the same expense.
- [ ] `get_progress` returns the same spent and remaining figures as the app for the same period.
- [ ] `get_progress` returns the same budget and spent totals for past periods as the Spend vs Budget chart of the app.
- [ ] A free user gets no expense older than 30 days from `list_expenses`. A premium user gets full history.
- [ ] A request with a missing, expired or revoked token gets a 401 response. No tool returns data of a different user.
- [ ] Disconnect in the app stops access on the next request. A reused refresh token revokes the connection.
- [ ] Account deletion removes the connections of the user.
- [ ] No tool deletes an expense.
- [ ] Unit tests cover the token rules, each tool and the free plan limit, with more than 80% coverage for new code.

## Phases

1. **Sign-in and approval.** Authorization endpoints, token storage, approval page, and an MCP endpoint with one test tool that returns the name of the signed-in user. Exit test: Claude connects in the dev project.
2. **Tools.** The six tools, the server instructions and the rate limit. Exit test: the conversations in "Summary" and in "Reconciliation with a statement file" work from start to end.
3. **Connected assistants.** The settings page, disconnect, account deletion cleanup, and text in English and Portuguese.

## Left to the builder

- Collection names and document shapes for clients, pending requests, codes and connections.
- File layout, the Express setup, and the home of the callable functions.
- Firestore indexes that the queries need.
- The exact wording of the tool descriptions, the server instructions and the app text.
- Whether the balance update runs in a transaction.
- Sentry spans, in the style of the existing functions.

## Plan format

`plan.md` in this folder uses the Conductor format: phases, and tasks with `[ ]` checkboxes. `conductor/workflow.md` depends on that format.

## Public address (confirmed by the owner)

The address is a separate name: users paste `https://mcp.getspendless.com/mcp` in production. The dev project gets its own name or uses the direct address of the function. The approval page stays in the app at `https://app.getspendless.com`.

The reason is the offline feature of the app. The service worker of the PWA answers page loads on `app.getspendless.com` with the app itself, and `vite.config.ts` has no exclusion list. A browser that goes to `/oauth/authorize` on the app address gets the app and not the server, for each user who opened the app before. A separate name avoids that problem. The alternative is `https://app.getspendless.com/mcp` with Hosting rewrites and a `navigateFallbackDenylist` in `vite.config.ts`. With that alternative, each installed copy of the app must update before sign-in works for that user.

The owner must add the DNS record for the new name. The address is also the identity of the server in each token, so a later change disconnects all users.

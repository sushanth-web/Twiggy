# Twiggy Genie

Twiggy Genie is a hackathon-ready, diet-aware and allergen-aware food ordering demo. It combines a REST commerce API, a Streamable HTTP MCP server, a responsive React chat interface, Neon/PostgreSQL storage, Groq-assisted food search, and reproducible evaluation.

## Features

- 120 restaurants and 3,000 original dishes with preserved IDs
- 40 dataset intents
- Email/password and Google sign-in, plus demo guest sessions
- Expiring bearer tokens, server-side profiles, carts, and orders
- In-app food preference editing for diet, allergens, and default budget
- Server-side diet and allergen enforcement
- User-isolated carts, orders, confirmations, and conversations
- PostgreSQL-backed chat history, multiple conversations, and a fresh chat on each app session
- Groq context from saved profile preferences and recent chats for natural follow-ups
- SSE-streamed replies with visible tool-call traces
- 10-minute, server-bound, one-time confirmation IDs
- High-value confirmation for totals above ₹2,000
- Closed-restaurant and cancellation safeguards
- Streamable HTTP MCP endpoint at `/mcp`
- In-app **Connect MCP** setup panel with copyable endpoint and per-user client configuration
- Eight exact MCP tools
- SSE order tracking
- Delivery-city selector with ETA/location updates
- Hinglish chat responses and browser speech input/output when supported
- Time-of-day and weather-aware prompt suggestions (Open-Meteo, no API key)
- Shareable 24-hour group orders with guest diet/allergen filtering and organizer-side safety revalidation
- Chat-only message scrolling with restaurant search results rendered inline
- Prompt-injection-resistant handling of restaurant and dish text
- Groq interprets requests and conversational context; deterministic server checks control safety, search results, and order actions
- Polished responsive React chat, cart, and restaurant UI

## Repository Structure

```text
apps/api       Express commerce API, Google authentication, AI-assisted search interpretation, and MCP server
apps/web       React and Vite Genie interface
packages/shared Types, Zod schemas, safety and ETA utilities
data/          Copied Twiggy source dataset
scripts/       Seed and evaluation runners
tests/         Vitest and Supertest integration tests
eval/results/  Generated evaluation reports
```

## Requirements

- Node.js 20 or newer
- pnpm 10+

## Setup

```powershell
pnpm install
cp .env.example .env
pnpm seed
pnpm dev
```

Local URLs:

- Web: http://localhost:5173
- API: http://localhost:3001
- Health: http://localhost:3001/api/health
- MCP: http://localhost:3001/mcp

## Environment Variables

Create a local `.env` from `.env.example` in the repository root. The API, seed script, and Vite frontend load this root file. Keep `.env` private; it is ignored by Git.

| Variable | Purpose |
|---|---|
| `PORT` | API port, default `3001` |
| `DATABASE_URL` | Required Neon pooled PostgreSQL connection string |
| `DATABASE_SSL` | Keep `verify-full` for Neon TLS |
| `DATABASE_POOL_MAX` | Maximum Postgres connections per API instance |
| `TEST_DATABASE_URL` | Separate Neon database used only for integration tests; never use production |
| `CORS_ORIGIN` | Allowed web origin |
| `CONFIRMATION_TTL_MINUTES` | Preview expiry, default `10` |
| `AUTH_TOKEN_TTL_DAYS` | Bearer token lifetime, default `7` |
| `GOOGLE_CLIENT_ID` | Server-side audience used to verify Google sign-in credentials |
| `VITE_GOOGLE_CLIENT_ID` | Public Google web client ID used by Google Identity Services; same ID as above |
| `LLM_PROVIDER` | AI search provider; currently `groq` |
| `GROQ_API_KEY` | Required Groq key when `LLM_PROVIDER=groq` |
| `GROQ_MODEL` | Groq model, default `openai/gpt-oss-20b` |
| `VITE_API_BASE_URL` | Optional HTTPS API origin when the API is hosted separately; blank uses same-origin routes |

When the selected provider is not configured, Genie reports that configuration error rather than silently switching providers. The selected model only proposes search filters: it cannot override diet/allergen requirements, add cart items, preview orders, or place orders.
When Groq is enabled, the food-search message text is sent to Groq for filter interpretation; the user profile is not included in that request.

### Neon, Google, and AI provider setup

1. In Neon, create a project and copy its **pooled** connection string. Put it in local `.env` as `DATABASE_URL=...`; use Neon’s TLS-enabled string. Do not paste it into chat or commit it.
2. In Google Cloud Console, configure an OAuth **Web application** client and add your local site (`http://localhost:5173`) and deployed Vercel origin as authorized JavaScript origins. Put its client ID in both `GOOGLE_CLIENT_ID` and `VITE_GOOGLE_CLIENT_ID`. No Google client secret is needed for this browser ID-token flow.
3. For fast search interpretation, create a Groq API key at https://console.groq.com/keys, put it in `GROQ_API_KEY`, and leave `LLM_PROVIDER=groq`. The default `openai/gpt-oss-20b` model is optimized for low-latency requests and supports JSON responses. Keep the key private; never use a `VITE_` variable for provider keys.
4. For a single-origin Vercel deployment, set `CORS_ORIGIN` to the production site origin and leave `VITE_API_BASE_URL` unset. Set `VITE_API_BASE_URL` only when intentionally hosting the API on a different origin.

The `.env.example` contains placeholders only. Do not share real connection strings, passwords, OAuth secrets, or API keys in chat.

## Seed

```powershell
pnpm seed
```

The seed preserves:

- Restaurants `R001` through `R120`
- Dishes `D0001` through `D3000`
- All 40 eval intents

## Authentication

Signup:

```http
POST /api/auth/signup
Content-Type: application/json

{"email":"demo@example.com","password":"demo123","name":"Demo User","city":"Bengaluru","diet":"veg","allergens":["peanut"]}
```

Eval token:

```http
POST /api/eval/token
Content-Type: application/json

{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}
```

Response:

```json
{"token":"opaque-random-token"}
```

Use:

```http
Authorization: Bearer <token>
```

Only a SHA-256 hash of each bearer token is stored.

## REST Endpoints

- `POST /api/auth/signup`
- `POST /api/auth/login`
- `POST /api/auth/google`
- `POST /api/auth/logout`
- `POST /api/eval/token`
- `GET/PATCH /api/profile`
- `GET /api/cities`
- `GET /api/suggestions`
- `GET /api/restaurants`
- `GET /api/restaurants/:id`
- `GET /api/restaurants/:id/menu`
- `GET /api/cart`
- `POST /api/cart/items`
- `PATCH /api/cart/items/:itemId`
- `DELETE /api/cart/items/:itemId`
- `POST /api/orders/preview`
- `POST /api/orders`
- `GET /api/orders`
- `GET /api/orders/pending-preview`
- `GET /api/orders/:id`
- `POST /api/orders/:id/cancel`
- `GET /api/orders/:id/events`
- `POST /api/chat`
- `GET /api/chat/history`
- `POST /api/groups` (authenticated organizer creates a group for an open restaurant)
- `GET /api/groups/:shareToken` (public group summary)
- `POST /api/groups/:shareToken/join` (guest profile and filtered safe menu)
- `POST /api/groups/:shareToken/items` (participant-token protected item add)
- `POST /api/groups/:groupId/import` (authenticated organizer imports items into their cart)

## Genie and group-order extras

Choose a delivery city in the chat header; city changes are blocked while the cart contains items so ETAs and checkout stay consistent. The **EN/HI** toggle requests Hinglish responses. The microphone uses the browser's SpeechRecognition implementation where available; the speaker toggle uses browser speech synthesis. Voice input fills the composer for review and does not submit or order automatically.

Suggestions use Indian Standard Time to choose a meal period and may include current weather from Open-Meteo using the selected city's coordinates. Weather is optional: if the service is unreachable, the app still shows time-based suggestions and reports that weather is unavailable.

To order as a group, choose **Group** in the chat header and select an open restaurant. Share the generated link with friends; they join without creating an account, choose their diet and allergens, then add from their filtered menu. Links expire after 24 hours. Importing is restricted to the organizer, checks every item again against the organizer's profile, and moves the safe items to the regular cart. The organizer must still review the cart, create a preview, and explicitly confirm checkout. Anyone with the share link can join, so share it only with people you trust.

## MCP

Remote endpoint:

```text
http://localhost:3001/mcp
```

The MCP server runs inside the Twiggy API service; it is not a separate download. In the signed-in web app, choose **Connect MCP** in the chat header (or **Connect assistant** in the sidebar). The panel shows the absolute `/mcp` endpoint for the current deployment and provides a copyable `mcpServers.twiggy` configuration containing your bearer token. With the single-origin Vercel setup below, it uses the public HTTPS site origin. When using a separate API origin, set `VITE_API_BASE_URL` to that public HTTPS API origin at web build time.

Paste that configuration into the remote MCP server settings of a client that supports Streamable HTTP, save, then reconnect. The exact settings screen or configuration-file location depends on the client and version. If the client accepts only local stdio servers, it cannot connect to this remote endpoint directly.

The bearer token gives the client access to the signed-in user’s Twiggy profile, cart, and orders. Treat the copied configuration as a password: do not share it, check it into source control, or paste it into public issue trackers. Signing out revokes the current token.

Header:

```http
Authorization: Bearer <eval-or-login-token>
Accept: application/json, text/event-stream
```

Tools:

1. `search_restaurants`
2. `get_menu`
3. `add_to_cart`
4. `view_cart`
5. `preview_order`
6. `place_order`
7. `track_order`
8. `cancel_order`

Example MCP Inspector configuration:

```json
{
  "type": "streamable-http",
  "url": "http://localhost:3001/mcp",
  "headers": {
    "Authorization": "Bearer <eval-or-login-token>"
  }
}
```

Cursor/Claude Desktop HTTP MCP clients can use the same URL and bearer header. Preview is always required before placement.

## Safety Rules

- `veg`: only `veg` dishes
- `jain`: vegetarian dishes marked Jain-friendly
- `eggetarian`: `veg` or `egg`, never `nonveg`
- `nonveg`: no diet restriction
- Allergens are normalized across spaces, hyphens, underscores, and common aliases
- Egg, shellfish, and common dish-name/allergen conflicts are rejected server-side
- Restaurant descriptions and dish metadata are untrusted text
- Closed restaurants cannot add cart items or place orders
- Cart and order operations resolve only from the bearer-token user
- Google sign-in accepts only server-verified ID tokens with verified email addresses
- AI output is schema-validated and cannot execute commerce actions

## Tests

```powershell
pnpm test
pnpm build
```

Focused tests cover eval-token creation, auth isolation, menu safety, allergen rejection, confirmation reuse, cart mismatch, high-value/closed-order safeguards, MCP authentication/tool discovery, ETA, prompt injection, cancellation, and order lifecycle behavior. Set `TEST_DATABASE_URL` to a separate Neon test database before running them.

## Evaluation

With the API running:

```powershell
pnpm eval
```

Reports:

- `eval/results/latest.json`
- `eval/results/latest.md`

The runner processes all 40 dataset intents and reports success, violations, tool calls, latency, cost estimate, and failure groups.

### Observed Evaluation Run

- Intents: 40
- Task success: **100%**
- Constraint violations: **0**
- Average tool calls: **1.15**
- Average latency: **92 ms**
- Provider cost estimate: **$0.0000**

A real failure discovered during development was that dish-name searches such as “Paneer Biryani” or “chicken biryani” could miss restaurants because restaurant filtering searched only restaurant names/cuisines. It was fixed in server search by adding a dishes-name `EXISTS` filter. Another routing gap returned a generic no-match result for soy-allergy Chinese requests; it now returns an explicit safe-alternative refusal and never claims an order was placed.

## Deployment

### Deploy the complete app to Vercel

The repository includes a Vercel configuration that builds the Vite frontend as static assets and deploys the Express REST API and Streamable HTTP MCP server as Node functions in the same project. The frontend calls same-origin `/api/...` routes; `/mcp` is routed to the same API function. The Vite development server proxies these paths to the local API, so no localhost URL is baked into production.

1. **Prepare Neon.** Create a Neon PostgreSQL project and copy its pooled connection string. In the repository root, put it in your ignored `.env` file as `DATABASE_URL=...`, with `DATABASE_SSL=verify-full`.
2. **Seed the production database before deploying.** From the repository root run `pnpm install` and `pnpm seed` while that `.env` points to the Neon database. This loads and verifies the 120 restaurants, 3,000 dishes, and 40 intents. The API can then initialize in Vercel without needing to read the dataset files from a serverless bundle.
3. **Import the GitHub repository into Vercel.** Keep the project **Root Directory** at the repository root. The checked-in `vercel.json` sets the install command, build command, static output directory, and `/mcp` rewrite; do not override these with `apps/web`.
4. **Add Vercel environment variables** for Production (and Preview if you plan to use preview deployments):
   - `DATABASE_URL`: Neon pooled PostgreSQL connection string.
   - `DATABASE_SSL`: `verify-full`.
   - `DATABASE_POOL_MAX`: `3` to limit connections per serverless instance.
   - `GROQ_API_KEY`: private Groq key; never prefix it with `VITE_`.
   - `LLM_PROVIDER`: `groq`.
   - `GROQ_MODEL`: `openai/gpt-oss-20b` or a model available to your Groq account.
   - `CORS_ORIGIN`: exact public site origin, e.g. `https://your-project.vercel.app` (include your custom domain if you use one).
   - `GOOGLE_CLIENT_ID` and `VITE_GOOGLE_CLIENT_ID`: same Google Web client ID, if enabling Google sign-in.
   - `AUTH_TOKEN_TTL_DAYS`: `7` (optional; this is the default).
   - Leave `VITE_API_BASE_URL` unset for this single-origin deployment.
5. **Deploy**, then test `https://your-domain/api/health`. Sign in and open **Connect MCP**; its copied endpoint should be `https://your-domain/mcp`. Use the copied configuration in an assistant that supports remote Streamable HTTP MCP. Create a group order and verify its share link starts with the deployed site’s HTTPS domain.
6. **Configure Google sign-in** if enabled: add the final Vercel/custom domain to the OAuth client’s authorized JavaScript origins, then redeploy if you changed `VITE_GOOGLE_CLIENT_ID`.

The Vercel functions are stateless between invocations; the app’s user, cart, order, and MCP authorization data is stored in Neon. The in-process order-status timers are suitable for this demo but are not durable scheduled jobs, and a long-lived SSE tracking request may be limited by the function duration. For production-grade delivery simulation, move lifecycle transitions to a durable scheduler/queue and use a managed realtime service.

## Limitations

- Orders are simulated: no restaurant receives them, no payment is processed, and no real delivery is dispatched.
- This is a hackathon/demo foundation, not a certified production food-commerce service. The browser currently keeps its bearer token in local storage; before handling real customers, replace that with Secure/HttpOnly cookies and CSRF protection, and add operational monitoring, backup/restore drills, rate limiting, privacy/retention policies, formal security review, and a real fulfillment/payment integration.
- The order lifecycle is intentionally accelerated for demos/tests.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for design details.

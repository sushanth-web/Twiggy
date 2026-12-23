# Twiggy Genie

Twiggy Genie is a production-oriented monorepo for safe, diet-aware, allergen-aware, multi-turn food ordering. It combines a REST commerce API, a Streamable HTTP MCP server, a responsive React chat interface, SQLite/PostgreSQL-ready storage, live order updates, and reproducible evaluation.

## Features

- 120 restaurants and 3,000 original dishes with preserved IDs
- 40 dataset intents
- Signup, login, and fresh eval-token authentication
- Server-side diet and allergen enforcement
- User-isolated carts, orders, confirmations, and conversations
- 10-minute, server-bound, one-time confirmation IDs
- High-value confirmation for totals above ₹2,000
- Closed-restaurant and cancellation safeguards
- Streamable HTTP MCP endpoint at `/mcp`
- Eight exact MCP tools
- SSE order tracking
- Prompt-injection-resistant handling of restaurant and dish text
- Polished responsive React chat, cart, and restaurant UI

## Repository Structure

```text
apps/api       Express commerce API and MCP server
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

| Variable | Purpose |
|---|---|
| `PORT` | API port, default `3001` |
| `SQLITE_PATH` | Local SQLite database path |
| `DATABASE_URL` | Optional PostgreSQL connection string |
| `CORS_ORIGIN` | Allowed web origin |
| `CONFIRMATION_TTL_MINUTES` | Preview expiry, default `10` |
| `VITE_API_BASE_URL` | Web API URL |
| `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY` | Optional provider keys |

No provider key is required for local deterministic chat/evaluation. The web app automatically creates a fresh eval session.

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
- `POST /api/eval/token`
- `GET/PATCH /api/profile`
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
- `GET /api/orders/:id`
- `POST /api/orders/:id/cancel`
- `GET /api/orders/:id/events`
- `POST /api/chat`

## MCP

Remote endpoint:

```text
http://localhost:3001/mcp
```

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

## Tests

```powershell
pnpm test
pnpm build
```

Focused tests cover eval-token creation, auth isolation, menu safety, allergen rejection, confirmation reuse, cart mismatch, high-value/closed-order safeguards, MCP authentication/tool discovery, ETA, prompt injection, cancellation, and order lifecycle behavior.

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

### API on Render/Railway

- Build: `pnpm install && pnpm --filter @twiggy/shared build && pnpm --filter @twiggy/api build`
- Start: `pnpm --filter @twiggy/api start`
- Set `PORT`, `CORS_ORIGIN`, and `SQLITE_PATH` or `DATABASE_URL`
- Expose HTTPS MCP endpoint `/mcp`

Local SQLite is supported and reproducible. PostgreSQL production support can be enabled with `DATABASE_URL`; deploy migrations/seed before traffic.

### Web on Vercel/Netlify

- Root: `apps/web`
- Build: `pnpm install && pnpm --filter @twiggy/web build`
- Output: `apps/web/dist`
- Set `VITE_API_BASE_URL=https://api.example.com`

## Limitations

- The local SQLite implementation is the default; a full PostgreSQL adapter is not included in this repository snapshot.
- The deterministic chat agent works without an external provider. Production LLM providers can be wired behind the existing chat/tool-loop extension points.
- The order lifecycle is intentionally accelerated for demos/tests.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for design details.

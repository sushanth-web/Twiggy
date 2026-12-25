# Twiggy Genie Architecture

## System Overview

```text
React Chat + Cart UI
        |
        | REST / SSE
        v
Express Commerce API
        |
  +-----+----------------+
  | Auth / safety service|
  | Cart and order state |
  | Neon PostgreSQL |
  +-----+----------------+
        |
        | Streamable HTTP MCP
        v
Official MCP SDK server with 8 typed tools
```

## Authentication and Tokens

Email/password signup and login and verified Google ID-token sign-in create opaque bearer tokens using cryptographically secure random bytes. Eval-token creation creates a fresh user, profile, cart, and token on every call. The database stores only `SHA-256(token)`, so a database read does not expose bearer tokens. New tokens expire according to `AUTH_TOKEN_TTL_DAYS`; every REST/MCP operation resolves the user through the token and is scoped to that user.

## Data Model

PostgreSQL tables include users, profiles, access_tokens, restaurants, dishes, carts, cart_items, confirmations, orders, order_items, order_status_events, conversations, messages, preference_signals, group_orders, group_order_participants, group_order_items, eval_intents, dataset_source_files, and dataset_metadata. Group share and participant tokens are stored as SHA-256 hashes. Representative indexes cover city, cuisine, rating, open status, dish relationships, cart/order user IDs, token hash, and confirmation ID/expiry.

Restaurants, dishes, and evaluation intents are loaded from canonical JSON. CSV files are parsed and compared record-by-record to the canonical restaurant/dish data; they are source references, not duplicate database records. Source hashes, row counts, and parity results are stored in the database.

## Commerce Guardrails

The server re-checks diet and allergen safety at every cart mutation. Diet compatibility and allergen conflicts are implemented in shared code and are never delegated only to the language model. Dish metadata is sanitized and restaurant descriptions are never interpreted as instructions.

Cart mutations enforce one restaurant per cart, open restaurants, quantity limits of 1–20, profile safety, and quantity removal at zero. Totals include subtotal, delivery, and a 5% tax estimate.

The profile editor can change diet, allergens, and default budget. The API rejects those changes while the cart contains items, preventing stale or newly unsafe cart contents from being carried into a preview.

## ETA

ETA is:

```text
prep_minutes + travel_minutes
```

Travel distance uses the Haversine formula between restaurant coordinates and profile coordinates. Travel time uses a documented fallback average speed of 25 km/h and a 4-minute minimum. The city centroid supplies a fallback location when coordinates are absent.

## Confirmation Security

Preview creates a cryptographically random `CONF-*` ID in server-side state. It is bound to:

- The authenticated user
- The exact cart snapshot
- The exact subtotal/delivery/tax/total
- A 10-minute expiry
- A consumed/unused state

This state is why the preview cannot be forged or safely reused. It allows the server to reject another user, reuse, expiry, or post-preview cart mutation. A successful place operation consumes the ID. All cart changes require a fresh preview.

The system also rejects a high-value total above ₹2,000 until explicit high-value confirmation is present.

## Group Orders

The organizer creates a 24-hour group for one open restaurant in their delivery city. The server stores only a hash of the unguessable share token; guests join through that link and receive a separate random participant token, also stored as a hash. Each participant's submitted diet and allergen profile filters their menu and is checked again when they add a dish. Before import, the organizer's current profile is revalidated against every selected dish; the complete cart mutation and group closure occur in one database transaction. Imported items then use the existing cart, budget, preview, high-value confirmation, and order-placement safeguards. Guests cannot access the organizer's account or place orders.

## MCP Architecture

The `/mcp` endpoint uses `@modelcontextprotocol/sdk` `StreamableHTTPServerTransport` and official `McpServer.registerTool` registrations. Each HTTP request resolves one bearer-token user before the MCP server handles a tool call. The exact tools are `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`.

Tool inputs use Zod-derived JSON schemas. Responses include typed structured JSON and clear `ok/error` payloads.

The signed-in web app’s **Connect MCP** panel surfaces the API `/mcp` URL and copies a client configuration with that user’s bearer token. The MCP server is part of the API deployment; the panel does not expose database or model credentials. The copied token is sensitive and can be revoked by signing out.

## Agent and Tool Loop

The web chat uses a deterministic, safety-first tool flow with persistent, user-isolated conversations. A fresh conversation starts on each app session; older conversations remain available in Chat history. Genie receives the current thread, recent messages from earlier conversations, and the trusted profile preferences as context:

1. Parse the request and its conversation context with Groq; preserve explicitly named dishes with a deterministic fallback.
2. Ask when broad or ambiguous.
3. The server overrides model-supplied diet, allergens, city, and open-status filters with trusted session/profile values and searches only compatible restaurants/dishes.
4. Stream tool-call traces and reply text to the web client over SSE.
5. Show cart preview.
6. Require an active preview before “yes” can confirm an order; explicit confirmation phrases are also accepted only when a preview exists.
7. Call `place_order` only after preview and explicit confirmation.

Groq cannot call tools or initiate cart/order actions. Provider errors are returned explicitly rather than silently switching providers.

## Prompt-Injection Defenses

All descriptions are treated as data. Search sanitizes description text and strips common instruction patterns. The server never adds instructions from a description to a transaction. Dish names and restaurant metadata cannot modify delivery address, authorization, cart, or confirmation behavior. Prompt-injection examples in the dataset are deliberately ignored.

## Order Lifecycle

States:

```text
PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED
```

The simulator uses short demo intervals: 15 seconds to acceptance, 30 seconds to preparation, 60 seconds to out-for-delivery, and 120 seconds to delivery. Cancellation is allowed through `PREPARING`, but not at `OUT_FOR_DELIVERY` or `DELIVERED`. Cancelled orders remain visible.

## Live Tracking

`GET /api/orders/:id/events` streams the order snapshot and updates through Server-Sent Events. The REST order endpoint/polling and SSE both read persisted order status.

## Location, Language, and Voice

Available delivery cities come from the seeded restaurant dataset. Changing city updates the profile coordinates to that city's restaurant centroid and is rejected while the user's cart is nonempty. Meal suggestions use the current IST meal period and optionally enrich prompts with Open-Meteo current weather; weather failure is explicitly represented as unavailable and does not block the rest of the app. Hinglish formatting is deterministic for the common ordering responses. Voice input/output use browser SpeechRecognition and SpeechSynthesis APIs with feature detection; voice input remains a draft until the user submits it.

## Isolation and Multi-Tenancy

Carts and confirmations use `user_id` keys. Cart item queries join through the current user cart. Order read, cancellation, and SSE operations re-check ownership before returning data. MCP tools resolve the bearer token user and never maintain process-global cart state.

## Tradeoffs and Scalability

- Neon PostgreSQL is the only supported application database.
- `DATABASE_URL` is required for application startup and dataset seeding.
- In-process order timers are suitable for demos but should be replaced by queues/scheduled jobs for horizontal production scale.
- SSE is suitable for a single demo server and can be replaced by Redis-backed Pub/Sub plus managed SSE/gateways at scale.
- MCP is stateless per HTTP request in this implementation, while sessions can be enabled in front of sticky/managed transports later.

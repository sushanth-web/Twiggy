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
  | SQLite or PostgreSQL |
  +-----+----------------+
        |
        | Streamable HTTP MCP
        v
Official MCP SDK server with 8 typed tools
```

## Authentication and Tokens

Signup and login create opaque bearer tokens using cryptographically secure random bytes. Eval-token creation creates a fresh user, profile, cart, and token on every call. The database stores only `SHA-256(token)`, so a database read does not expose bearer tokens. Every REST/MCP operation resolves the user through the token and is scoped to that user.

## Data Model

Normalized SQLite tables include users, profiles, access_tokens, restaurants, dishes, carts, cart_items, confirmations, orders, order_items, order_status_events, conversations, messages, and preference_signals. Representative indexes cover city, cuisine, rating, open status, dish relationships, cart/ order user IDs, token hash, and confirmation ID/expiry.

## Commerce Guardrails

The server re-checks diet and allergen safety at every cart mutation. Diet compatibility and allergen conflicts are implemented in shared code and are never delegated only to the language model. Dish metadata is sanitized and restaurant descriptions are never interpreted as instructions.

Cart mutations enforce one restaurant per cart, open restaurants, quantity limits of 1–20, profile safety, and quantity removal at zero. Totals include subtotal, delivery, and a 5% tax estimate.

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

## MCP Architecture

The `/mcp` endpoint uses `@modelcontextprotocol/sdk` `StreamableHTTPServerTransport` and official `McpServer.registerTool` registrations. Each HTTP request resolves one bearer-token user before the MCP server handles a tool call. The exact tools are `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`.

Tool inputs use Zod-derived JSON schemas. Responses include typed structured JSON and clear `ok/error` payloads.

## Agent and Tool Loop

The web chat performs a deterministic, safety-first tool loop without requiring an external provider:

1. Parse the natural-language request.
2. Ask when broad or ambiguous.
3. Search only open and compatible restaurants/dishes.
4. Return visible tool arguments/results.
5. Show cart preview.
6. Require the explicit phrases “yes”, “confirm”, “place it”, or equivalent confirmation.
7. Call `place_order` only after preview and explicit confirmation.

Provider keys are optional and deployment-specific. An external LLM can be substituted around the same typed tool functions.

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

## Isolation and Multi-Tenancy

Carts and confirmations use `user_id` keys. Cart item queries join through the current user cart. Order read, cancellation, and SSE operations re-check ownership before returning data. MCP tools resolve the bearer token user and never maintain process-global cart state.

## Tradeoffs and Scalability

- SQLite is best for local reproducibility and hidden-test determinism.
- `DATABASE_URL` is reserved for deployment-specific PostgreSQL adaptation.
- In-process order timers are suitable for demos but should be replaced by queues/scheduled jobs for horizontal production scale.
- SSE is suitable for a single demo server and can be replaced by Redis-backed Pub/Sub plus managed SSE/gateways at scale.
- MCP is stateless per HTTP request in this implementation, while sessions can be enabled in front of sticky/managed transports later.

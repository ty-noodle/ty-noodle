# Agent Order & Stock API Design

## Goal

Enable Antigravity Mobile (`Remote` cloud mode) and desktop/CLI agents to look up customers, products, stock levels, and customer-specific prices, preview an order with full line totals and warnings, and submit the order only after explicit user approval—without opening a computer or bypassing the existing manual-order workflow.

## Architecture

1. **Bearer Token Auth & Org/User Resolution** (`src/lib/auth/agent-api-token.ts`, `src/lib/auth/agent-api.ts`)
   - Authenticates requests using `Authorization: Bearer <AGENT_API_TOKEN>` with constant-time comparison (`timingSafeEqual`).
   - Resolves `organizationId` from `AGENT_ORGANIZATION_SLUG` (falling back to `SEED_ORGANIZATION_SLUG`, or the sole active row in `organizations`) and `userId` from `AGENT_USER_ID` (falling back to the first active `admin` row in `app_users` for that organization).

2. **Shared Manual Order Service** (`src/lib/orders/manual-order-service.ts`, `src/lib/orders/agent-order-resolution.ts`)
   - Extracts the core manual-order creation logic from `createManualOrderAction` (`src/app/(workspace)/orders/incoming/actions.ts`) into a shared server-only function so the web modal and the agent API share one source of truth (item validation, merging into an existing non-cancelled order for the same customer and date, order number generation, delivery note sync, billing snapshot sync, and LINE receipt notification).
   - Adds a read-only `previewManualOrder` service and pure matching helpers to resolve customer (`id`, `code`, or fuzzy name), product (`id`, `sku`, or fuzzy name), sale unit (`id`, label, or default), customer price (`customer_product_prices`), quantity rules (`isValidOrderQuantity`), and stock warnings without mutating the database.

3. **Agent HTTP Endpoints**
   - `GET /api/agent/context`: Returns active customers, active products with sale units, on-hand/reserved/available stock, low-stock items (`available <= 5` by default), and optional customer prices (`?customerId=...`).
   - `POST /api/agent/orders/preview`: Resolves and validates a proposed order, returning line items, prices, total amount, merge status, errors (e.g., missing customer price, ambiguous match, invalid quantity), and stock warnings without writing to the database.
   - `POST /api/agent/orders`: Requires `approved: true` in the JSON body; re-validates via `previewManualOrder`, then executes the shared `createManualOrder` service.

4. **Repository Skill** (`.agents/skills/ty-noodle-orders/SKILL.md`)
   - Instructs Antigravity agents to query `/api/agent/context`, always run `/api/agent/orders/preview` first, present a clear Thai review summary, and stop for explicit user approval before calling `POST /api/agent/orders` with `approved: true`.

## Safeguards & Error Handling

- **Approval Gate**: Calling `POST /api/agent/orders` without `approved: true` returns HTTP `400`.
- **Missing Customer Price**: If a customer has no configured price in `customer_product_prices` for a product/sale-unit and no explicit `unitPrice` override was supplied, preview marks `canCreate: false` with a clear Thai error asking the user to specify a price instead of guessing `0`.
- **Ambiguous Match**: If a fuzzy customer or product query matches multiple active records without an exact match, preview returns an error listing the top candidates so the user can disambiguate.
- **Channel Metadata**: Orders created via the agent API record `channel: "agent"` (or provided channel) and `source: "agent_api"` in `orders.metadata` while preserving `source: "manual"` for web UI calls.

## Verification

- Pure unit tests (`node --test`):
  - `src/lib/auth/agent-api-token.test.mjs`
  - `src/lib/orders/agent-order-resolution.test.mjs`
- Repository-wide checks:
  - `npm run lint`
  - `npm run build`

# Agent Order & Stock API Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add authenticated `/api/agent/*` endpoints and a repository skill so Antigravity Mobile (`Remote` mode) can check stock, preview orders, get user approval, and create orders via the existing manual-order workflow.

**Architecture:** Extract manual-order persistence from `src/app/(workspace)/orders/incoming/actions.ts` into a shared server-only service (`src/lib/orders/manual-order-service.ts`), pair it with pure entity/price matching helpers (`src/lib/orders/agent-order-resolution.ts`) and constant-time Bearer token auth (`src/lib/auth/agent-api-token.ts`, `src/lib/auth/agent-api.ts`), and expose `GET /api/agent/context`, `POST /api/agent/orders/preview`, and `POST /api/agent/orders` alongside `.agents/skills/ty-noodle-orders/SKILL.md`.

**Tech Stack:** Next.js 16 App Router, TypeScript (`strict`), Supabase Admin client, Node built-in `node:test` + `node:crypto`.

**Spec:** `docs/superpowers/specs/2026-12-22-agent-order-api-design.md`

## Global Constraints

- Follow repository TypeScript conventions: 2-space indentation, double quotes, semicolons, `@/*` path alias in Next.js code, relative `.ts` imports in pure modules tested by `node --test`.
- Never hardcode secrets or expose `AGENT_API_TOKEN` in client code, docs, or responses.
- Preserve existing behavior of `createManualOrderAction` in `src/app/(workspace)/orders/incoming/actions.ts`.
- Verification gate: all `node --test` suites, `npm run lint`, and `npm run build` must pass after final edits.

## Review Focus

- Missing or empty `Authorization` header / short `AGENT_API_TOKEN` -> return `401 Unauthorized` without throwing or leaking config state.
- Ambiguous fuzzy customer or product name (e.g., `"เส้น"` matching multiple products) -> fail closed in preview with candidate choices instead of picking an arbitrary item.
- Customer has no price in `customer_product_prices` and no explicit `unitPrice` -> block order creation (`canCreate: false`) with an actionable Thai error.
- Calling `POST /api/agent/orders` without `approved: true` -> reject with HTTP `400` even if items are valid.
- Quantity violating `min_order_qty` / `step_order_qty` (`isValidOrderQuantity`) -> reject in both preview and creation with the same rule as the web modal.

---

### Task 1: Bearer Token Auth & Org/User Context

**Files:**
- Create: `src/lib/auth/agent-api-token.ts`
- Create: `src/lib/auth/agent-api.ts`
- Test: `src/lib/auth/agent-api-token.test.mjs`

**Interfaces:**
- Produces:
  - `extractBearerToken(authorizationHeader: string | null): string | null`
  - `isValidAgentToken(providedHeader: string | null, configuredSecret: string | undefined): boolean`
  - `requireAgentApiContext(request: Request): Promise<{ ok: true; context: { organizationId: string; userId: string; displayName: string } } | { ok: false; status: 401 | 500; error: string }>`

- [ ] **Step 1: Write failing unit tests in `src/lib/auth/agent-api-token.test.mjs`**
- [ ] **Step 2: Run `node --test src/lib/auth/agent-api-token.test.mjs` to verify failure**
- [ ] **Step 3: Implement `src/lib/auth/agent-api-token.ts` and `src/lib/auth/agent-api.ts`**
- [ ] **Step 4: Run `node --test src/lib/auth/agent-api-token.test.mjs` to verify pass**

### Task 2: Pure Customer/Product/Price/Stock Resolution

**Files:**
- Create: `src/lib/orders/agent-order-resolution.ts`
- Test: `src/lib/orders/agent-order-resolution.test.mjs`

**Interfaces:**
- Consumes: `normalizeSearch` from `../utils/search.ts`, `isValidOrderQuantity` / `calculateBaseQuantity` / `calculateLineTotal` from `./quantity-rules.ts`
- Produces: `resolveCustomerMatch`, `resolveProductMatch`, `resolveSaleUnitMatch`, `resolveItemUnitPrice`, `buildAgentStockList`

- [ ] **Step 1: Write failing unit tests in `src/lib/orders/agent-order-resolution.test.mjs`** (covering exact/fuzzy customer & product match, ambiguity failure, default/labeled sale unit, explicit vs customer price vs missing price, stock calculation & low-stock filtering)
- [ ] **Step 2: Run `node --test src/lib/orders/agent-order-resolution.test.mjs` to verify failure**
- [ ] **Step 3: Implement `src/lib/orders/agent-order-resolution.ts`**
- [ ] **Step 4: Run `node --test src/lib/orders/agent-order-resolution.test.mjs` to verify pass**

### Task 3: Shared Manual Order Service & `actions.ts` Refactor

**Files:**
- Create: `src/lib/orders/manual-order-service.ts`
- Modify: `src/app/(workspace)/orders/incoming/actions.ts:1228-1523`

**Interfaces:**
- Consumes: `getCustomersForOrder`, `getProductsForOrder`, `mergeItemsIntoOrder`, `syncDeliveryNoteForOrder`, `syncBillingSnapshotsForDeliveryNumbers`, `notifyUpdatedCustomerReceiptForOrder`, `resolveCustomerMatch`, `resolveProductMatch`, `resolveSaleUnitMatch`, `resolveItemUnitPrice`
- Produces: `previewManualOrder`, `executeManualOrder`

- [ ] **Step 1: Implement `src/lib/orders/manual-order-service.ts` containing `previewManualOrder` and `executeManualOrder`**
- [ ] **Step 2: Update `createManualOrderAction` in `src/app/(workspace)/orders/incoming/actions.ts` to delegate persistence to `executeManualOrder` while keeping its exact auth check, revalidation, and `ActionResult` return shape**

### Task 4: Agent HTTP Route Handlers & Repo Skill

**Files:**
- Create: `src/app/api/agent/context/route.ts`
- Create: `src/app/api/agent/orders/preview/route.ts`
- Create: `src/app/api/agent/orders/route.ts`
- Create: `.agents/skills/ty-noodle-orders/SKILL.md`
- Modify: `GEMINI.md` (document optional `AGENT_API_TOKEN`, `AGENT_ORGANIZATION_SLUG`, `AGENT_USER_ID` env vars)

- [ ] **Step 1: Implement `GET /api/agent/context`**
- [ ] **Step 2: Implement `POST /api/agent/orders/preview`**
- [ ] **Step 3: Implement `POST /api/agent/orders` with `approved: true` check**
- [ ] **Step 4: Author `.agents/skills/ty-noodle-orders/SKILL.md` and update `GEMINI.md`**

### Task 5: Full Verification

- [ ] **Step 1: Run all `node --test` tests (`src/lib/auth/agent-api-token.test.mjs`, `src/lib/orders/agent-order-resolution.test.mjs`, plus existing `.test.mjs` files)**
- [ ] **Step 2: Run `npm run lint` and verify 0 errors**
- [ ] **Step 3: Run `npm run build` and verify exit code 0**

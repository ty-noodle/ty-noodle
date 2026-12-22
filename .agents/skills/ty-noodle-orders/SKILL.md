---
name: ty-noodle-orders
description: Check stock, look up customers/prices, preview orders, and submit approved orders for T&Y Noodles via the /api/agent/* endpoints. Use whenever the user asks to check noodle stock, find low-stock items, look up customer prices, or create/key in an order (from text, voice, or an attached order photo/chat screenshot).
---

# T&Y Noodles Order & Stock Agent Workflow

Use the T&Y Noodles Agent API (`https://ty-noodle.vercel.app`, or `$TY_NOODLE_BASE_URL` if set) to inspect stock and key in orders safely.

## Authentication

- If Antigravity **Network secrets** is configured for `ty-noodle.vercel.app` (Bearer token), the proxy injects the `Authorization: Bearer ...` header automatically on outbound requests.
- Otherwise, if `$AGENT_API_TOKEN` is present in the environment, pass `-H "Authorization: Bearer $AGENT_API_TOKEN"`. Never print or echo token values.

## 1. Checking Stock, Customers, and Prices

Call `GET /api/agent/context`:

- Low-stock items (`available <= 5`):
  `GET ${TY_NOODLE_BASE_URL:-https://ty-noodle.vercel.app}/api/agent/context?lowStockOnly=true`
- Search products or customers:
  `GET .../api/agent/context?q=<search_term>`
- Include a customer's configured prices:
  `GET .../api/agent/context?customerQuery=<name_or_code>`

Report stock using `availableQuantity` (on-hand minus reserved), `onHandQuantity`, `reservedQuantity`, and `unit`, highlighting items where `isLowStock` is `true`.

## 2. Creating an Order (Mandatory Review & Approval)

**CRITICAL RULE:** Never call `POST /api/agent/orders` without explicit user approval in the conversation, even if Turbo permission preset is active. Always preview first and wait for confirmation.

### Step A: Extract and Preview

1. Extract from the user's message, voice transcript, or attached photo/screenshot:
   - Customer (`customerId`, `customerCode`, or `customerQuery`)
   - Delivery date (`orderDate` as `YYYY-MM-DD`, omit to default to today in Asia/Bangkok)
   - Optional `notes`
   - Items (`productId` / `sku` / `productQuery`, optional `saleUnitId` / `saleUnitLabel`, `quantity`, optional `unitPrice`)
2. Call `POST ${TY_NOODLE_BASE_URL:-https://ty-noodle.vercel.app}/api/agent/orders/preview` with JSON body.
3. Inspect the response:
   - If `canCreate` is `false` or `errors` is non-empty (for example: ambiguous store/product name, invalid quantity rule, or missing customer price in `customer_product_prices`), show the errors and candidate choices clearly in Thai and ask the user to clarify or provide the unit price. Do **not** guess a missing price.

### Step B: Present Thai Review Summary and Stop for Approval

When `canCreate` is `true`, show a clear Thai summary and stop:

- **ร้านค้า:** `<customer.name> (<customer.code>)`
- **วันที่จัดส่ง:** `<orderDate>` (if `willMergeIntoExistingOrder` is `true`, explicitly warn that items will merge into existing order `<existingOrder.orderNumber>`)
- **รายการสินค้า:** each item's `productName`, `quantity`, `saleUnitLabel`, `unitPrice` (note whether from customer price or explicit), and `lineTotal`
- **ยอดรวม:** `<totalAmount>` บาท (plus `notes` and any stock `warnings`)
- Ask clearly: **"ยืนยัน / อนุมัติ ให้บันทึกออเดอร์นี้ (และส่งใบแจ้งเตือน LINE ลูกค้าตามระบบ) เลยไหมครับ?"**

### Step C: Submit Only After Explicit Approval

Only after the user explicitly approves (e.g., `"อนุมัติ"`, `"ยืนยัน"`, `"บันทึกเลย"`), call:

`POST ${TY_NOODLE_BASE_URL:-https://ty-noodle.vercel.app}/api/agent/orders`

Send `confirmedPayload` from the preview response (which has `"approved": true`). Then report the saved `orderNumber`, `deliveryNumber`, `totalAmount`, whether it merged into an existing order, and any `receiptWarning`.

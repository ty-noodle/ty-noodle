# Stock receipt cancellation

Implemented 2026-11-27. The database migrations are already applied to the configured project; application deployment is still required.

- `20261127015429_cancel_stock_receipts.sql`: receipt cancellation metadata, receipt-linked cost history, atomic/idempotent cancellation and receipt edit guards.
- `20261127020805_fix_receipt_cancellation_legacy_units.sql`: reverse actual recorded stock movements for older pack/unit receipts and preserve older unit conversion.
- `20261127122824_isolate_receipt_prices_allow_zero_items.sql`: receipt prices affect the bill only; creation, editing and cancellation never change product master costs, sale-unit costs or master units. Removes cost restoration and hides obsolete receipt-generated cost events from master cost history. Existing configured product prices remain unchanged.

Open Stock > Receipts > a bill > Cancel receiving. Confirmation explains that purchased and free stock are both removed and subsequent usage may leave a negative balance. The original bill, image and audit records remain. Cancelled bills cannot be edited and are excluded from receipt totals. Exported bill images include a cancellation notice.

The RPC locks the receipt and affected products and reverses the current receipt revision exactly once. Product master prices and units remain as configured in product management, including for legacy receipts. Existing orders, stock issues and reservations remain; cancelling receiving does not cancel those separate transactions or rewrite historical order cost snapshots.

Receipt prices and average prices including bonus quantities belong to the receipt document only. Receiving no longer records cost changes in product cost history, and cancellation needs no opening-cost snapshot. Missing stock movement history still prevents cancellation rather than subtracting a guessed quantity.

Editing a purchased or free quantity to zero omits that line from the saved bill. The server validates price and flags even for removed rows; negatives remain invalid. Removing every line leaves an empty bill with total zero and withdraws the complete receipt contribution from stock. Empty bills can save metadata or be cancelled without subtracting stock again. Decrement controls stop at zero.

Verification of the current behavior: 86 Node tests, ESLint, production build and whitespace checks passed. Database assertions inside rolled-back transactions cover master cost/unit isolation (including fixed sale-unit prices), purchased+bonus quantities, zero paid and gift rows, empty edits and cancellation, negative validation with atomic rollback, old pack stock quantities, tenant/actor checks, negative stock and idempotence. Product master price/unit checksums and receipt counts matched before and after applying the migration and tests; no fixtures persisted. At 390 × 844 the actual edit component with fixture server actions saved a paid row as zero (only the gift remained), then removed the gift (empty bill, total zero). No console errors were observed. No real bill was edited. The existing Next.js security advisory remains; no dependency upgrade was included.

Temporary SQL/query helpers remain in `.codex/tmp/` and are not application deliverables. The temporary preview server was stopped; tracked preview files were restored to their pre-task versions.

## Immediate preview after receiving

After successful receiving, the server action returns the committed receipt ID. The shared receiving form fetches that exact organization-scoped receipt and replaces the receiving wizard with the existing receipt viewer, ready to save an image. This applies to stock/settings, dashboard and movement-page entry points without separate caller changes. Closing the viewer refreshes the caller's stock data. The history viewer retains editing; the immediate viewer prioritizes saving the receipt image.

If the detail read fails after receiving was committed, the form states that receiving succeeded and offers to retry opening the bill. It never submits stock again. Failed receiving does not open a receipt. A missing result ID displays recovery guidance rather than enabling another submission.

Verification for this addition: 82 Node tests, ESLint and production build passed. At 390 × 844 the in-app browser exercised the actual components with fixture server actions: selected factory, purchased 1000 kg plus 100 kg free at 20, reviewed, saved, automatically viewed the matching receipt ID, generated its image preview, and closed back to stock. The document showed 20000 total and 1100 combined quantity; body scrolling was restored after closing and no console errors were observed. No actual receipt was created in these browser checks. Native phone file saving was not tested; the existing Next.js security advisory remains. No new SQL migration is required for this addition.

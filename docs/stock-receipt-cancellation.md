# Stock receipt cancellation

Implemented 2026-11-27. The database migrations are already applied to the configured project; application deployment is still required.

- `20261127015429_cancel_stock_receipts.sql`: receipt cancellation metadata, receipt-linked cost history, atomic/idempotent cancellation and receipt edit guards.
- `20261127020805_fix_receipt_cancellation_legacy_units.sql`: reverse actual recorded stock movements for older pack/unit receipts, preserve older unit conversion, and correct reconstructed base-unit costs.

Open Stock > Receipts > a bill > Cancel receiving. Confirmation explains that purchased and free stock are both removed and subsequent usage may leave a negative balance. The original bill, image and audit records remain. Cancelled bills cannot be edited and are excluded from receipt totals. Exported bill images include a cancellation notice.

The RPC locks the receipt and affected products, reverses the current receipt revision exactly once and restores the applicable prior cost/unit. It preserves later receipt prices and manual price changes. Existing orders, stock issues and reservations remain; cancelling receiving does not cancel those separate transactions or rewrite historical order cost snapshots.

Earlier receipts were backfilled from actual receipt movements and existing manual cost history. An unknown opening cost is never guessed: if cancellation would need an unavailable opening cost, the complete transaction fails and the UI asks the administrator to verify/set the correct product cost first. Missing stock movement history also prevents cancellation rather than subtracting a guessed quantity. New receiving records the actual pre-receipt cost even when older history is incomplete.

Verification: 77 Node tests, ESLint, production build and whitespace checks passed. Real database assertions, including paid+bonus quantities, both cancellation orders, repeat calls, edits, manual/untracked prices, old pack quantities, negative balances, tenant/actor checks and restricted function privileges ran inside rolled-back transactions. Fixture products were absent afterwards and no actual receipt was cancelled. The in-app browser at 390 × 844 verified declining/accepting confirmation, disabled editing and the cancellation notice in the generated image. Browser server actions used fixture responses; native phone saving and a physical mobile device were not tested. The existing Next.js security advisory remains; no dependency upgrade was included.

Temporary SQL/query helpers remain in `.codex/tmp/` and are not application deliverables. The temporary preview server was stopped; tracked preview files were restored to their pre-task versions.

## Immediate preview after receiving

After successful receiving, the server action returns the committed receipt ID. The shared receiving form fetches that exact organization-scoped receipt and replaces the receiving wizard with the existing receipt viewer, ready to save an image. This applies to stock/settings, dashboard and movement-page entry points without separate caller changes. Closing the viewer refreshes the caller's stock data. The history viewer retains editing; the immediate viewer prioritizes saving the receipt image.

If the detail read fails after receiving was committed, the form states that receiving succeeded and offers to retry opening the bill. It never submits stock again. Failed receiving does not open a receipt. A missing result ID displays recovery guidance rather than enabling another submission.

Verification for this addition: 82 Node tests, ESLint and production build passed. At 390 × 844 the in-app browser exercised the actual components with fixture server actions: selected factory, purchased 1000 kg plus 100 kg free at 20, reviewed, saved, automatically viewed the matching receipt ID, generated its image preview, and closed back to stock. The document showed 20000 total and 1100 combined quantity; body scrolling was restored after closing and no console errors were observed. No actual receipt was created in these browser checks. Native phone file saving was not tested; the existing Next.js security advisory remains. No new SQL migration is required for this addition.

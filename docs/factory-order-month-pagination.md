# Factory order monthly pagination

Verified 2026-11-29 against the configured database, using November 1–30, 2026 and the existing organization scope.

The shared vehicle-product summary queried all orders in one Data API request. A live request returned 1000 orders while the exact database count was 1919. Factory-order sheets and vehicle-product summary sheets both called this loader. The problem affected data loading before layout, printing or image export.

The loader now reads 500 orders per page ordered by order_date and unique id, retaining tenant/status/date filters on each page. It continues until the last short page. A failed page rejects the summary rather than returning partial quantities. Product/category/vehicle catalogs and existing factory SKU filtering are unchanged.

Read-only verification compared the actual revised loader's November results to direct SQL aggregation: all 172 product/vehicle cells matched. There were no multiple active delivery notes in the checked dataset. Example factory product TYN036 was 890 kg in the capped result and 1730 kg with the complete result; TYN010 was 5254 kg and 9907 kg respectively. No orders or product quantities were modified.

Regression tests cover a monthly range exceeding the 1000-row API cap, a product appearing only on the final page, per-product/per-vehicle equivalence to separate day ranges, an exact page boundary, empty results and later-page failure. All 90 Node tests, ESLint and production build passed. The first build attempt stopped after compilation on the existing Next.js security advisory; the identical retry completed. No dependency upgrade was included.

Application deployment is still required. No SQL migration is needed. Verification exercised the real data loader and database; the live website UI and physical print output were not retested for this data-only change.

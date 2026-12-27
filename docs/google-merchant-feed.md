# Google Merchant feeds

The Render service serves two US English RSS feeds in USD. Each authenticated fetch reads current active listings and the seller fee waivers. This does not push updates to Google between fetches.

| URL | Destination |
| --- | --- |
| https://www.hexxo.store/feeds/google/hexxo.xml | Hexxo's own seller sub-account |
| https://www.hexxo.store/feeds/google/marketplace.xml | Multi-seller sub-account for independent sellers |

## Before enabling

1. Roll out the [inventory safeguards](inventory-business-rules.md) and reconcile legacy stock. Confirm Merchant Center has approved the [multi-seller account structure](https://support.google.com/merchants/answer/15108683) and the separate Hexxo sub-account.
2. Confirm every Firebase UID that owns Hexxo inventory. Set MERCHANT_HEXXO_SELLER_IDS to those comma-separated IDs on Render. Admin privileges do not establish product ownership. All other valid seller IDs go to the marketplace feed. Check both feeds against known listings before submission. An omitted owner will be misclassified.
3. Set MERCHANT_FEED_PASSWORD to a new random password in Render secrets. Both endpoints return 404 while unconfigured. They require HTTPS with Basic credentials using the username hexxo and this password. Keep credentials out of URLs, commits and logs.
4. Verify each file over HTTPS. Check Render's included and skipped counts, image accessibility, stock, product pages, and checkout totals. A failed read returns 503. A successful query with zero eligible products returns an empty channel. Investigate unexpected empty channels before syncing.
5. Add each URL as a [file source](https://support.google.com/merchants/answer/12158380) with its credentials in the corresponding account. Confirm US delivery coverage, returns, and the initial fetch in Merchant Center. Check diagnostics for missing identifiers and compare availability after a sale. Review automatic item updates for rapidly changing stock. Disable scheduled fetches before rotating credentials or rolling back.

## Business rules

- One offer per listing ID. A stable pseudonymous [external seller ID](https://support.google.com/merchants/answer/11537846) groups independent listings by seller. The Hexxo channel omits this attribute.
- Only active, released items qualify. Checkout and structured data share the same available-unit calculation. Fully reserved and sold-out listings report out_of_stock. Omit legacy sales with no confirmed quantity. Legacy unsold items default to one unit.
- Use the displayed price. Report the standard buyer fee under [Google's shipping cost rules](https://support.google.com/merchants/answer/6324371), including the legacy waiver. Physical shipping is free. Personalized discounts and sales tax are excluded.
- Require a valid ID, seller, title, brand, condition, positive cent price and HTTPS image. Worn items map to used. Men's and women's items in apparel and accessories map to adult and require color. Shoes and clothing also require size. Skip unisex accessories until age group is recorded. Collectible subtypes are not sizes.
- Do not infer GTIN or MPN from style codes, or claim a product has no identifiers. Verify manufacturer identifiers on applicable products before launch. Google may limit visibility when these are missing.

Run `npm run test:merchant` with Node 22.12+, Firebase CLI and Java 21. It uses synthetic listings, local HTTP and the demo Firestore emulator. No production credentials are needed.

When sharing a demo emulator, run the suites sequentially with `node --test --test-concurrency=1 scripts/testCheckoutDeductions.js scripts/testFirestoreRules.js scripts/testMerchantFeed.js scripts/testInventory.js`. The rules suite clears the database.

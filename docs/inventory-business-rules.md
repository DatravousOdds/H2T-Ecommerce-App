# Hexxo inventory business rules

## Confirmed decision

Hexxo and independent sellers can list a single item or multiple identical units. Resellers and custom brands can use either model. Each sale reduces the available quantity by the number of units purchased. At zero, the listing sells out.

- A reseller lists one pair of size 10 sneakers. The first sale leaves zero pairs available. A second buyer cannot buy that pair.
- A brand lists 50 identical large black hoodies. Selling one leaves 49. Selling the last one closes sales for that variant. Other sizes and colors retain their own counts.

## Proposed operating rules for implementation

- Track whole units separately by seller, listing, size, color and condition. Default a new listing to one unit. Require a positive whole number to start selling. Reject negative or fractional counts.
- Only offer active, released items with available units. A scheduled release can appear on the calendar before launch. Keep purchase controls disabled until release.
- Adding to a cart does not hold stock. Reserve units before payment. When two buyers compete for the last unit, only one can reserve it. Recheck availability on the server for direct purchases and accepted offers.
- Keep reserved units unavailable while payment is authorized. On successful payment, convert the reservation to a sale exactly once. Repeated payment notifications must leave the count unchanged. Release a canceled or expired hold only after the payment can no longer complete.
- Preserve sold-out listings and order history. Restock only when the seller confirms units are available again. A refund alone does not establish that an item is fit for resale.
- Use the same availability decision for browsing, product pages, checkout, structured data and the Google Merchant feed. Never advertise an unavailable item as in stock. Keep Hexxo inventory separate from independent seller inventory.
- Review existing listings with past sales and no recorded quantity before advertising them. A historical sale count alone cannot establish remaining stock.

## Open decisions

Choose the reservation expiry window and decide whether buyers can purchase multiple units in one checkout. Supporting multiple units in a listing also works with one unit per order.

## First implementation defaults

The initial checkout reserves one unit when it creates the payment session. Abandoned forms become eligible for cancellation after 15 minutes. If the same buyer opens checkout for that item again, their earlier unpaid payment is canceled and its hold is released first, so refreshing never locks them out. Leaving checkout without paying releases the hold right away. The 15-minute limit covers cases where that message does not arrive, such as a closed app or lost connection. Authorization for authentication keeps a unit reserved until capture or cancellation. The expiry time and one-unit order size are provisional.

Before rollout, verify Firestore permissions protect reservations and prevent overwriting stock during checkout. Test payment capture, cancellation, expiry and webhook redelivery in staging. Reconcile existing listings with past sales and drain older checkout sessions that lack reservations.

[Feature spec in Hexxo HQ](https://app.notion.com/p/Inventory-Availability-Business-Rules-44086072bf4e8044a1f2ea90fc7ba273)

## Reservation safeguards and rollout

1. Run the server on Node 22.12+ with a continuously running process for the expiry sweep. Verify STRIPE_ENDPOINT_SECRET for the target environment. Without it, the webhook returns 503. Subscribe to payment_intent.succeeded, payment_intent.canceled and payment_intent.amount_capturable_updated.
2. Before rolling out checkout, publish the reviewed default Firestore rules. Clients may set whole-unit stock on their own unreserved listings. They cannot set reservation counts, change sales totals, access payment holds or modify a reserved listing.
3. Exercise a Stripe test checkout with the Firestore emulator. Test Stripe sessions against the shared production database skip stock reservations. Keep test orders and discount checks in the emulator.
4. Drain pre-rollout checkout sessions and pending authorizations. Review old active listings without quantities. The storefront assumes one unit if there are no recorded sales and zero if sales are recorded. Sellers must explicitly confirm stock to restock those listings.
5. Monitor failed webhook deliveries and expired inventoryHolds. If settlement fails, reconcile the payment, listing and hold before replaying the Stripe event. A successful payment with a missing hold requires investigation. Never clear a reservation based on age alone.

The paid order, stock count, sales count, active hold removal and applicable promo deductions commit together. If a rollback is necessary, stop new checkouts and keep the settlement handler and reservation rules active until all outstanding holds are resolved.

"use strict";

import { escapeHtml } from "../../core/escapeHtml.js";
import { adminRequest, formatDate, itemCell, photoGrid, shortId, startReviewQueue } from "./reviewQueue.js";

// The carrier's own tracking page, so an admin can check delivery before money
// moves. Self-ship orders have no carrier scan of their own.
const USPS = { name: "USPS", trackingUrl: (n) => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}` };
const UPS = { name: "UPS", trackingUrl: (n) => `https://www.ups.com/track?tracknum=${n}` };
const FEDEX = { name: "FedEx", trackingUrl: (n) => `https://www.fedex.com/fedextrack/?trknbr=${n}` };
const CARRIERS = { usps: USPS, stamps_com: USPS, ups: UPS, ups_walleted: UPS, fedex: FEDEX, fedex_walleted: FEDEX };

// Nothing left to send (the seller's balance owed or fees covered it) still counts as paid.
const PAID = new Set(["transferred", "absorbed_by_debt", "absorbed_by_fee"]);
const HOLD_REASONS = {
  connect_account_not_ready: "the seller hasn't finished setting up payouts",
  funds_pending: "the money from this sale isn't available in Stripe yet",
  insufficient_balance: "Hexxo's Stripe balance is too low right now",
  debt_settlement_error: "the seller's balance owed couldn't be settled",
  stripe_error: "Stripe returned an error",
};

const buyerOf = (item) => item.buyerEmail || item.buyerId || "--";
const ratingOf = (item) => (item.rating ? `${item.rating} out of 5` : "--");
const priceOf = (item) => (item.saleAmount == null ? "--" : `$${item.saleAmount}`);
const payoutOf = (item) => (item.amount == null ? "--" : `$${item.amount}`);
const carrierStatusOf = (item) => item.trackingStatusDescription || "No updates yet";
const holdReason = (payout) => HOLD_REASONS[payout?.payoutHoldReason] || payout?.payoutHoldReason || "no reason given";

// One per kind of order, in the order the list shows them. Each key matches a
// tile's data-stat and a filter option's value. details() is shown as-is, so it escapes.
const KINDS = {
  dispute: {
    url: "/api/admin/disputes",
    badge: `<span class="status-badge status-disputed">Problem reported</span>`,
    dated: "Reported",
    dateField: "submittedAt",
    meta: buyerOf,
    details: (item) => [escapeHtml(priceOf(item)), "Sale price"],
    body: disputeBody,
  },
  failed: {
    url: "/api/admin/failed-payouts",
    badge: `<span class="status-badge status-failed">Payout failed</span>`,
    dated: "Last tried",
    dateField: "attemptedAt",
    // The list has no buyer email, and a raw account id means nothing to read.
    meta: () => "",
    details: (item) => [escapeHtml(payoutOf(item)), "Payout"],
    body: failedBody,
  },
  confirmation: {
    url: "/api/admin/delivery-confirmations",
    badge: `<span class="status-badge status-submitted">Ready to approve</span>`,
    dated: "Confirmed",
    dateField: "submittedAt",
    meta: buyerOf,
    details: (item) => [escapeHtml(ratingOf(item)), "Buyer's rating"],
    body: confirmationBody,
  },
  transit: {
    url: "/api/admin/in-transit-orders",
    badge: `<span class="status-badge status-pending_review">In transit</span>`,
    dated: "Shipped",
    dateField: "shippedAt",
    meta: buyerOf,
    details: (item) => [
      escapeHtml(carrierStatusOf(item)),
      // No year: a carrier update is always recent, and the full date wraps in this narrow column.
      item.trackingUpdatedAt ? `Updated ${new Date(item.trackingUpdatedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : "Carrier status",
    ],
    body: transitBody,
  },
};
const KIND_ORDER = Object.keys(KINDS);

async function fetchItems() {
  // All at once: if one list fails, the page says so instead of looking clear.
  const lists = await Promise.all(KIND_ORDER.map(async (kind) => {
    const { items } = await adminRequest(KINDS[kind].url);
    // Kind in the id: an approval whose payout fails returns as a failed payout with the same order number.
    // The order number stays last, so shortId() still shows it.
    return items.map((item) => ({
      ...item, id: `${kind}:${item.orderId}`, kind, at: item[KINDS[kind].dateField] || null, photoUrls: (item.photoUrls || []).filter(Boolean),
    }));
  }));

  // The server doesn't sort these. Within each kind, whoever has waited longest goes first.
  return lists.flatMap((items) => items.sort((a, b) => (a.at || 0) - (b.at || 0)));
}

function renderStats(items) {
  for (const kind of KIND_ORDER) {
    document.querySelector(`[data-stat="${kind}"]`).textContent = items.filter((item) => item.kind === kind).length;
  }
}

// Self-ship sellers type the carrier themselves, so match loosely, and only on our own keys ("constructor" isn't a carrier).
function carrierOf(item) {
  const key = String(item.shippingCarrier ?? "").trim().toLowerCase();
  return Object.hasOwn(CARRIERS, key) ? CARRIERS[key] : null;
}

function trackingLink(item) {
  if (!item.trackingNumber) return "--";
  const carrier = carrierOf(item);
  if (!carrier) return escapeHtml(item.trackingNumber);
  // A fixed https:// address with the number encoded, so a stored value can't change where the link goes.
  const url = carrier.trackingUrl(encodeURIComponent(item.trackingNumber));
  return `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Check tracking</a>`;
}

// Item names, comments, emails and photo links come from buyers and sellers, so
// every value goes through escapeHtml: this page runs in an admin's session.
function renderRow(item) {
  const kind = KINDS[item.kind];
  const [detail, detailLabel] = kind.details(item);
  // "#" included, so an order number copied from the table finds its row.
  const searchText = `${shortId(item.orderId)} ${item.orderId} ${item.itemName} ${buyerOf(item)}`.toLowerCase();

  return `
    <tr data-search="${escapeHtml(searchText)}" data-status="${item.kind}">
      <td class="review-c-req">
        <span class="review-num">${escapeHtml(shortId(item.orderId))}</span>
        <span class="review-meta">${kind.dated} ${formatDate(item.at)}</span>
      </td>
      <td class="review-c-item">${itemCell(item, kind.meta(item))}</td>
      <td class="review-c-match">
        <span class="review-num">${detail}</span>
        <span class="review-meta">${detailLabel}</span>
      </td>
      <td class="review-c-status">${kind.badge}</td>
      <td class="review-c-act review-col-action">
        <button type="button" class="review-open-btn" data-open-item="${escapeHtml(item.id)}">Review</button>
      </td>
    </tr>
  `;
}

function quoteSection(item) {
  if (!item.comment) return "";
  return `
    <section class="review-panel-section">
      <h3>What the buyer said</h3>
      <p class="review-quote">${escapeHtml(item.comment)}</p>
    </section>
  `;
}

function orderDetails(item, rows, heading = "Order details") {
  const all = [
    ["Buyer", escapeHtml(buyerOf(item))],
    ...rows,
    ["Carrier", escapeHtml(carrierOf(item)?.name || item.shippingCarrier || "--")],
    ["Tracking", trackingLink(item)],
  ];
  return `
    <section class="review-panel-section">
      <h3>${heading}</h3>
      <dl class="review-panel-details">
        ${all.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join("")}
      </dl>
    </section>
  `;
}

function confirmationBody(item) {
  return `
    <section class="review-panel-section">
      <h3>Buyer's rating</h3>
      <p class="review-num">${escapeHtml(ratingOf(item))}</p>
    </section>
    ${quoteSection(item)}
    <section class="review-panel-section">
      <h3>Buyer's photos (${item.photoUrls.length})</h3>
      ${photoGrid(item.photoUrls)}
    </section>
    ${orderDetails(item, [])}

    <div class="review-actions review-actions--hint">
      <p class="review-meta">Approving releases the seller's payout.</p>
      <button type="button" class="approve-btn" data-action="approve">Approve payout</button>
    </div>
  `;
}

function disputeBody(item) {
  return `
    ${quoteSection(item)}
    <section class="review-panel-section">
      <h3>Buyer's photos (${item.photoUrls.length})</h3>
      ${photoGrid(item.photoUrls)}
    </section>
    ${orderDetails(item, [["Sale price", escapeHtml(priceOf(item))]])}

    <section class="review-panel-section">
      <label for="return-shipping-input">Return shipping cost</label>
      <span class="review-money">
        <span aria-hidden="true">$</span>
        <input id="return-shipping-input" type="text" inputmode="decimal" autocomplete="off" placeholder="0.00" aria-describedby="return-shipping-hint" data-draft />
      </span>
      <p id="return-shipping-hint" class="review-meta">Only used if you refund the buyer. The seller is charged this amount.</p>
    </section>

    <div class="review-actions review-actions--hint">
      <p class="review-meta">Both ask you to confirm first. Neither can be undone.</p>
      <button type="button" class="approve-btn" data-action="pay-seller">Pay seller</button>
      <button type="button" class="reject-btn" data-action="refund-buyer">Refund buyer</button>
    </div>
  `;
}

function failedBody(item) {
  const known = HOLD_REASONS[item.payoutHoldReason];
  const why = known
    ? `${known.charAt(0).toUpperCase()}${known.slice(1)}.`
    : `No plain-words reason for this one. Reason code: ${item.payoutHoldReason || "none"}.`;

  return `
    <section class="review-panel-section">
      <h3>Why it failed</h3>
      <p class="review-quote">${escapeHtml(why)}</p>
      ${item.lastError ? `<p class="review-meta">Stripe said: ${escapeHtml(item.lastError)}</p>` : ""}
    </section>

    <section class="review-panel-section">
      <h3>Payout details</h3>
      <dl class="review-panel-details">
        <div><dt>Amount</dt><dd>${escapeHtml(payoutOf(item))}</dd></div>
        <div><dt>Order</dt><dd>${escapeHtml(item.orderId)}</dd></div>
      </dl>
    </section>

    <div class="review-actions review-actions--hint">
      <p class="review-meta">Retry once the problem above is fixed.</p>
      <button type="button" class="approve-btn" data-action="retry">Retry payout</button>
    </div>
  `;
}

function transitBody(item) {
  return `
    ${orderDetails(item, [
      ["Carrier status", escapeHtml(carrierStatusOf(item))],
      ["Last update", formatDate(item.trackingUpdatedAt)],
    ], "Shipping")}

    <div class="review-actions review-actions--hint">
      <p class="review-meta">Check the carrier's page first. This starts the buyer's 3 days to confirm.</p>
      <button type="button" class="approve-btn" data-action="mark-delivered">Mark delivered</button>
    </div>
  `;
}

function renderCard(item) {
  const kind = KINDS[item.kind];
  return `
    <article class="review-card" data-item-id="${escapeHtml(item.id)}">
      <header class="review-panel-head">
        <h2>${escapeHtml(shortId(item.orderId))} ${kind.badge}</h2>
        ${itemCell(item, `${kind.dated} ${formatDate(item.at)}`)}
      </header>
      ${kind.body(item)}
    </article>
  `;
}

// Empty means no return shipping. Dollars and cents only: the server keeps it to the cent.
function parseShippingCost(text) {
  const amount = text.replace(/^\$/, "").trim();
  if (amount === "") return 0;
  return /^(\d+(\.\d{0,2})?|\.\d{1,2})$/.test(amount) ? Number(amount) : null;
}

function confirmAction(item, action, draft) {
  const id = shortId(item.orderId);
  if (action === "approve") {
    return window.confirm(`Approve ${id}? This releases the seller's payout and can't be undone.`);
  }
  if (action === "retry") {
    return window.confirm(`Retry the payout for ${id}? If it goes through, the seller is paid ${payoutOf(item)}.`);
  }
  if (action === "pay-seller") {
    return window.confirm(`Pay the seller for ${id}? This closes the buyer's report, releases the seller's payout and can't be undone.`);
  }
  if (action === "mark-delivered") {
    return window.confirm(`Mark ${id} delivered? Only do this after the carrier's tracking page shows it was delivered. The buyer then has 3 days to confirm.`);
  }

  const shippingCost = parseShippingCost(draft);
  if (shippingCost === null) {
    alert("Enter the return shipping cost in dollars, like 12.50, or leave it empty.");
    return false;
  }
  // A return label costing more than the item is almost always a typo, like 1250 for 12.50.
  if (item.saleAmount != null && shippingCost > Number(item.saleAmount)) {
    alert(`The return shipping cost can't be more than the sale price ($${item.saleAmount}). Check for a typo.`);
    return false;
  }
  const charge = shippingCost > 0 ? `, and charge the seller $${shippingCost.toFixed(2)} for return shipping` : "";
  // The server refunds the whole payment (shipping and tax too), not just the sale price.
  return window.confirm(`Refund the buyer's full payment for ${id}${charge}? This can't be undone.`);
}

// Approved either way. A payout that didn't go through is saved as failed for a retry.
function warnIfUnpaid(item, payout) {
  if (PAID.has(payout?.status)) return;
  alert(`${shortId(item.orderId)} is approved, but the payout didn't go through: ${holdReason(payout)}. It's saved as a failed payout you can retry.`);
}

async function sendAction(item, action, draft) {
  if (action === "mark-delivered") {
    // "Already delivered" (the carrier's scan got there first) also comes back fine: it leaves the list either way.
    await adminRequest(`/api/admin/orders/${encodeURIComponent(item.orderId)}/mark-delivered`, { method: "POST" });
    return;
  }

  const order = `/api/orders/${encodeURIComponent(item.orderId)}`;

  if (action === "refund-buyer") {
    await adminRequest(`${order}/dispute/uphold`, {
      method: "POST",
      body: JSON.stringify({ returnShippingCost: parseShippingCost(draft) }),
    });
    return;
  }

  if (action === "retry") {
    const { payout } = await adminRequest(`${order}/payout/retry`, { method: "POST" });
    // Still failed: it stays in the list, and the panel redraws with the new reason.
    if (!PAID.has(payout?.status)) alert(`${shortId(item.orderId)}'s payout still didn't go through: ${holdReason(payout)}.`);
    return;
  }

  const url = { approve: `${order}/delivery-confirmation/approve`, "pay-seller": `${order}/dispute/reject` }[action];
  // A new button must never fall through to a route that pays the seller.
  if (!url) throw new Error(`Unknown action "${action}"`);
  const { payout } = await adminRequest(url, { method: "POST" });
  warnIfUnpaid(item, payout);
}

startReviewQueue({
  emptyMessage: "No deliveries or payouts need a decision.",
  fetchItems,
  renderStats,
  renderRow,
  renderCard,
  confirmAction,
  sendAction,
});

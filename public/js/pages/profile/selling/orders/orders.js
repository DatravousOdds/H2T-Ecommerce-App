"use strict";

import { checkUserStatus } from "../../../../auth/auth.js";
import {
  auth,
  collection,
  db,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  getStorage,
  ref,
  uploadBytes,
  getDownloadURL,
} from "../../../../api/firebase-client.js";
import { escapeHtml } from "../../../../core/escapeHtml.js";
import { isPaidOrder, salePrice } from "../../../../core/paidOrder.js";

// Populated by refreshOrders -- the click-delegation handler
// in wireOrderActions() looks orders up here by docId rather than
// re-querying Firestore on every "View Details" click.
let currentOrders = [];

/**
 * Real order shape, first written by POST /orders/init (checkout submit,
 * fulfillmentStatus: "pending") and then updated in place by the Stripe
 * webhook (fulfillmentStatus: "processing") and PUT/DELETE /orders/:id
 * (shipped/delivered/cancelled):
 *   { id, buyerId, sellerId, buyerEmail, createdAt, subtotal, status,
 *     fulfillmentStatus, shippingCost, shippingAddress, item: { name, size,
 *     brand, image, salesTax, marketplaceFee } }
 *
 * order.status is Stripe's own payment status ("succeeded", etc) and is
 * unrelated to fulfillmentStatus, which is what this file's status badge
 * and the "Pending Orders" stat below actually track.
 *
 * Two gotchas handled explicitly below, not assumed away:
 *   - subtotal is a STRING (server does .toFixed(2)) -- summing without
 *     Number() does string concatenation, not addition.
 *   - createdAt is a raw Stripe Unix timestamp in SECONDS, not a Firestore
 *     Timestamp -- different shape than listings.createdAt in products.js.
 */

function toDate(createdAt) {
  return new Date(createdAt * 1000);
}

function isWithinRange(order, range) {
  if (range === "all") return true;

  const orderDate = toDate(order.createdAt);
  const now = new Date();

  if (range === "today") {
    return orderDate.toDateString() === now.toDateString();
  }
  if (range === "week") {
    const weekAgo = new Date(now);
    weekAgo.setDate(now.getDate() - 7);
    return orderDate >= weekAgo;
  }
  if (range === "month") {
    return (
      orderDate.getMonth() === now.getMonth() &&
      orderDate.getFullYear() === now.getFullYear()
    );
  }
  if (range === "year") {
    return orderDate.getFullYear() === now.getFullYear();
  }
  return true;
}

function matchesSearch(order, searchTerm) {
  if (!searchTerm) return true;
  const term = searchTerm.toLowerCase();
  return (
    (order.item?.name || "").toLowerCase().includes(term) ||
    (order.item?.brand || "").toLowerCase().includes(term) ||
    (order.buyerEmail || "").toLowerCase().includes(term) ||
    (order.id || "").toLowerCase().includes(term)
  );
}

function orderRow(order) {
  const subtotal = Number(order.subtotal) || 0;
  const isPaid = order.status === "succeeded";

  return `
    <tr class="product-row" data-doc-id="${order.docId}">
      <td>
        <div class="product-info">
          <div class="product-details">
            <p class="product-id" title="${order.id}">#${(order.id || "").slice(-8)}</p>
          </div>
        </div>
      </td>
      <td>
        <div class="date-info">
          <span class="date">${toDate(order.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</span>
        </div>
      </td>
      <td>
        <div class="customer-info">
          <span class="customer-name">${escapeHtml(order.buyerEmail || "--")}</span>
        </div>
      </td>
      <td>
        <div class="items-info">
          <span class="items">${escapeHtml(order.item?.name || "--")}${order.item?.brand ? ` (${escapeHtml(order.item.brand)})` : ""}</span>
        </div>
      </td>
      <td>
        <div class="total-info">
          <span class="total">$${subtotal.toFixed(2)}</span>
        </div>
      </td>
      <td>
        <div class="status-info">
          <span class="status-badge ${isPaid ? "active" : "pending"}">${order.fulfillmentStatus || "pending"}</span>
        </div>
      </td>
      <td>
        <div class="payment-info">
          <span class="payment-method">Card</span>
          <span class="payment-status">${isPaid ? "Paid" : "Unpaid"}</span>
        </div>
      </td>
      <td>
        <div class="action-buttons">
          <button class="action-button view">View Details</button>
        </div>
      </td>
    </tr>
  `;
}

// Mirrors orderRow's 8-column shape so the table doesn't reflow when real
// rows swap in.
function orderSkeletonRow() {
  return `
    <tr class="product-row skeleton-item">
      ${Array.from({ length: 8 }, () => `<td><span class="skeleton skeleton-line medium"></span></td>`).join("")}
    </tr>
  `;
}

function renderOrderSkeletons(count = 5) {
  const tbody = document.querySelector(".order-table tbody");
  if (!tbody) return;
  tbody.innerHTML = Array.from({ length: count }, orderSkeletonRow).join("");
}

function renderOrders(orders) {
  const tbody = document.querySelector(".order-table tbody");
  if (!tbody) return;

  if (orders.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" class="default-paragraph" style="text-align:center; padding: 24px !important;">No orders match this view.</td></tr>`;
    return;
  }

  tbody.innerHTML = orders.map(orderRow).join("");
}

/**
 * "Pending Orders" here counts by order.status !== "succeeded" (Stripe
 * payment status), not fulfillmentStatus -- i.e. it's "awaiting payment
 * capture", a real and normally short-lived state now that orders get
 * created at checkout submit instead of only after payment succeeds.
 */

function updateOrderTotals(orders, prefix = "") {
  // The Orders tab counts every order it lists, but only paid ones are revenue.
  const paid = orders.filter(isPaidOrder);
  const totalRevenue = paid.reduce((sum, o) => sum + salePrice(o), 0);
  const averageOrderValue = paid.length ? totalRevenue / paid.length : 0;

  setStat(prefix + "total-orders", orders.length.toLocaleString());
  setStat(prefix + "total-revenue", `$${totalRevenue.toFixed(2)}`);
  setStat(prefix + "average-order-value", `$${averageOrderValue.toFixed(2)}`);
}

function analyticsOrders() {
  const range = document.getElementById("analytics-time-filter")?.value || "all";
  return currentOrders.filter((order) => isPaidOrder(order) && isWithinRange(order, range));
}

function renderAnalytics() {
  const orders = analyticsOrders();
  updateOrderTotals(orders, "analytics-");
  const customers = new Set(orders.map((order) => order.buyerId).filter(Boolean));
  setStat("analytics-active-customers", customers.size.toLocaleString());
}

function exportToCsv(orders) {
  const headers = ["Order ID", "Date", "Buyer Email", "Item", "Brand", "Sale Price", "Status"];
  const rows = orders.map((o) => [
    o.id || "",
    toDate(o.createdAt).toLocaleDateString("en-US"),
    o.buyerEmail || "",
    o.item?.name || "",
    o.item?.brand || "",
    salePrice(o).toFixed(2),
    o.status || "",
  ]);

  const csvContent = [headers, ...rows]
    .map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(","))
    .join("\n");

  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `orders-export-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function setStat(articleId, value) {
  const el = document.querySelector(`#${articleId} .stat-value`);
  if (el) el.textContent = value;
}

async function fetchSellerOrders(userId) {
  const ordersRef = collection(db, "orders");
  const q = query(ordersRef, where("sellerId", "==", userId));
  const snapshot = await getDocs(q);

  // docId is the actual Firestore document id -- distinct from order.id,
  // which is the Stripe payment intent id. PUT/DELETE /orders/:id key off
  // the Firestore doc, so this has to be captured here or there's no way
  // to address a specific order for the ship/deliver/cancel actions below.
  return snapshot.docs.map((docSnap) => ({ ...docSnap.data(), docId: docSnap.id }));
}

function applyFiltersAndRender(allOrders, range, searchTerm) {
  const filtered = allOrders.filter(
    (order) => isWithinRange(order, range) && matchesSearch(order, searchTerm)
  );

  renderOrders(filtered);
  updateOrderTotals(filtered);
  setStat("pending-orders", filtered.filter((o) => o.status !== "succeeded").length);
}

function wireControls() {
  const timeFilter = document.getElementById("analytics-time-filter");
  const exportBtn = document.getElementById("analytics-export-btn");
  if (timeFilter) {
    timeFilter.disabled = false;
    timeFilter.addEventListener("change", renderAnalytics);
  }
  if (exportBtn) {
    exportBtn.disabled = false;
    exportBtn.addEventListener("click", () => exportToCsv(analyticsOrders()));
  }

  const rangeSelect = document.getElementById("orders-filter");
  const filterBtn = document.getElementById("orders-filter-btn");
  const searchInput = document.querySelector("#orders-filters .search-bar input");
  const form = document.getElementById("orders-filters");

  // The form has no submit handler today, and a bare <button type="button">
  // inside a <form> won't submit it anyway -- but guard against a future
  // type="submit" change causing a real page reload here regardless.
  if (form) {
    form.addEventListener("submit", (e) => e.preventDefault());
  }

  rangeSelect?.addEventListener("change", rerenderCurrentOrders);
  filterBtn?.addEventListener("click", rerenderCurrentOrders);
  searchInput?.addEventListener("input", rerenderCurrentOrders);
}

// Re-fetches and re-renders after a ship/deliver/cancel action, without
// re-attaching the filter/search listeners wireControls sets up -- those
// only need wiring once, and doing it again on every action would stack
// duplicate listeners each time.
async function refreshOrders(userId) {
  currentOrders = await fetchSellerOrders(userId);
  renderAnalytics();
  rerenderCurrentOrders();
}

function rerenderCurrentOrders() {
  const rangeSelect = document.getElementById("orders-filter");
  const searchInput = document.querySelector("#orders-filters .search-bar input");
  const range = rangeSelect ? rangeSelect.value : "all";
  const term = searchInput ? searchInput.value.trim() : "";

  applyFiltersAndRender(currentOrders, range, term);
}

// The table is a page-load snapshot, and ShipStation's tracking webhook can
// move an order to "shipped" (carrier's first scan) after that -- so the one
// order being opened is re-read right before its actions are shown, rather
// than offering Mark Shipped/Cancel off stale status. Falls back to the
// cached copy if the read fails: the server re-checks status inside a
// transaction regardless, so a stale menu is a UX gap, not a correctness one.
// Capped because an offline read can take ~10s to fail, leaving View looking dead.
const FRESH_ORDER_TIMEOUT_MS = 3000;

async function fetchFreshOrder(cached) {
  try {
    const snap = await Promise.race([
      getDoc(doc(db, "orders", cached.docId)),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timed out")), FRESH_ORDER_TIMEOUT_MS))
    ]);
    if (!snap.exists()) return cached;

    const fresh = { ...snap.data(), docId: snap.id };
    const index = currentOrders.findIndex((o) => o.docId === fresh.docId);
    if (index !== -1) currentOrders[index] = fresh;

    // Keep the table row's status badge in sync with what the menu shows.
    if (fresh.fulfillmentStatus !== cached.fulfillmentStatus) rerenderCurrentOrders();

    return fresh;
  } catch (error) {
    console.error("Couldn't refresh order before opening its actions:", error);
    return cached;
  }
}

function getOrderActionState(order) {
  const status = order.fulfillmentStatus || "pending";
  return {
    status,
    canShip: status === "pending" || status === "processing",
    canCancel: status === "pending" || status === "processing",
    needsAuthPhotos: status === "pending_authentication",
    hasCertificate: order.authenticationStatus === "passed",
  };
}

function showActionError(message) {
  const errorEl = document.querySelector("#seller-order-action-menu .order-action-error");
  if (!errorEl) return;
  errorEl.textContent = message;
  errorEl.classList.toggle("visible", Boolean(message));
}

function openOrderActionMenu(order) {
  const menu = document.getElementById("seller-order-action-menu");
  if (!menu) return;

  menu.dataset.docId = order.docId;
  showActionError("");

  const { status, canShip, canCancel, needsAuthPhotos, hasCertificate } = getOrderActionState(order);

  // Prepaid-shipping sales already have trackingNumber/shippingCarrier
  // written onto the order at purchaseShippingLabel() time (server.js) --
  // the seller shouldn't have to retype what ShipStation already gave us.
  // Self-ship listings (no shipstationShipmentId) still enter it by hand.
  const isPrepaid = Boolean(order.shipstationShipmentId);

  menu.querySelector(".seller-order-action-item-name").textContent = order.item?.name || "Item";
  // shippedSource is set server-side by markOrderShipped -- "carrier" means
  // the package's first carrier scan marked it shipped, not the seller.
  const carrierConfirmed = status === "shipped" && order.shippedSource === "carrier";
  // trackingStatusDescription is the carrier's latest word on prepaid-label
  // orders (written by /webhooks/shipstation) -- textContent, so no escaping.
  const carrierStatus = order.trackingStatusDescription && status !== "delivered"
    ? ` · Carrier: ${order.trackingStatusDescription}`
    : "";
  menu.querySelector(".seller-order-action-status").textContent =
    `Status: ${status}${carrierConfirmed ? " · confirmed by carrier scan" : ""}${carrierStatus}`;
  menu.querySelector(".seller-order-action-ship-fields").style.display = canShip && !isPrepaid ? "flex" : "none";

  const prepaidInfo = menu.querySelector(".seller-order-action-prepaid-info");
  if (prepaidInfo) {
    prepaidInfo.style.display = canShip && isPrepaid ? "block" : "none";
    if (isPrepaid) {
      prepaidInfo.querySelector("#seller-prepaid-carrier").textContent = order.shippingCarrier || "";
      prepaidInfo.querySelector("#seller-prepaid-tracking").textContent = order.trackingNumber || "";
    }
  }
  // Pulled out of .seller-order-action-ship-fields so it can sit visually
  // right above Mark Shipped while staying independently visible -- it used
  // to be implicitly shown/hidden along with that container.
  menu.querySelector("#seller-mark-shipped-btn").style.display = canShip ? "block" : "none";
  menu.querySelector("#seller-cancel-order-btn").style.display = canCancel ? "block" : "none";
  menu.querySelector(".seller-order-action-auth-fields").style.display = needsAuthPhotos ? "flex" : "none";

  const certificateBtn = menu.querySelector("#seller-view-certificate-btn");
  if (certificateBtn) {
    certificateBtn.style.display = hasCertificate ? "block" : "none";
    certificateBtn.onclick = () => window.open(`/certificate.html?orderId=${order.docId}`, "_blank");
  }

  const downloadLabelBtn = menu.querySelector("#seller-download-label-btn");
  if (downloadLabelBtn) {
    downloadLabelBtn.style.display = order.shippingLabelUrl ? "block" : "none";
    downloadLabelBtn.onclick = () => window.open(order.shippingLabelUrl, "_blank");
  }

  document.getElementById("seller-tracking-number").value = order.trackingNumber || "";
  document.getElementById("seller-shipping-carrier").value = order.shippingCarrier || "";

  // Reset on every open -- a leftover file selection or error from a
  // previously-opened order shouldn't bleed into this one.
  const authPhotosInput = document.getElementById("seller-auth-photos-input");
  if (authPhotosInput) authPhotosInput.value = "";
  const authPhotosError = document.querySelector(".seller-auth-photos-error");
  if (authPhotosError) authPhotosError.textContent = "";

  menu.classList.add("active");
}

function closeOrderActionMenu() {
  document.getElementById("seller-order-action-menu")?.classList.remove("active");
}

async function patchOrder(docId, body) {
  // currentUser.idToken is a snapshot from page load, via checkUserStatus()'s
  // permanent-for-the-session cache -- on a tab left open longer than the
  // ~1hr token lifetime, that string is expired even though the user is
  // still genuinely logged in, and every request using it 401s. getIdToken()
  // (no force flag) returns the cached token if it's still valid or
  // transparently refreshes it if not, so it's always safe/cheap to call
  // fresh right before a request instead of trusting the old snapshot.
  const idToken = await auth.currentUser.getIdToken();

  const response = await fetch(`/orders/${docId}`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${idToken}`,
    },
    body: JSON.stringify(body),
  });

  const result = await response.json();
  if (!response.ok) throw new Error(result.message || "Update failed");
  return result;
}

// Uploads straight to Storage first, same pattern as authenticationRequests'
// proof photos and deliveryConfirmations' review photos -- the server route
// only ever receives the resulting download URLs, never raw file bytes.
async function uploadAuthenticationPhotos(files, sellerId, orderId) {
  const storage = getStorage();

  const uploadPromises = Array.from(files).map(async (file, index) => {
    const imagePath = `orderAuthentications/${sellerId}/${orderId}/image_${index}_${Date.now()}.jpg`;
    const storageRef = ref(storage, imagePath);
    const uploadResult = await uploadBytes(storageRef, file);
    return getDownloadURL(uploadResult.ref);
  });

  return Promise.all(uploadPromises);
}

const AUTHENTICATION_MIN_PHOTOS = 8;

async function submitAuthenticationPhotos(docId, sellerId) {
  const fileInput = document.getElementById("seller-auth-photos-input");
  const errorEl = document.querySelector(".seller-auth-photos-error");
  const submitBtn = document.getElementById("seller-submit-auth-photos-btn");
  const files = fileInput.files;

  errorEl.textContent = "";

  // Server re-validates this too -- this check just saves the seller from
  // uploading a batch of photos to Storage only to have the submission
  // rejected afterward.
  if (!files || files.length < AUTHENTICATION_MIN_PHOTOS) {
    errorEl.textContent = `Upload at least ${AUTHENTICATION_MIN_PHOTOS} photos to continue (${files?.length || 0} selected).`;
    return;
  }

  submitBtn.disabled = true;
  submitBtn.textContent = "Uploading...";

  try {
    const photoUrls = await uploadAuthenticationPhotos(files, sellerId, docId);
    const idToken = await auth.currentUser.getIdToken();

    const response = await fetch(`/api/orders/${docId}/authentication-photos`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${idToken}`,
      },
      body: JSON.stringify({ photoUrls }),
    });

    const result = await response.json();
    if (!response.ok) throw new Error(result.message || "Submission failed");

    closeOrderActionMenu();
    await refreshOrders(sellerId);
  } catch (error) {
    errorEl.textContent = error.message;
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = "Submit Photos";
  }
}

async function cancelOrder(docId) {
  const idToken = await auth.currentUser.getIdToken();

  const response = await fetch(`/orders/${docId}`, {
    method: "DELETE",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${idToken}`,
    },
    body: JSON.stringify({}),
  });

  const result = await response.json();
  if (!response.ok) throw new Error(result.message || "Cancel failed");
  return result;
}

// Delegated to the table itself (not per-row) so re-rendered rows after
// every filter/search/refresh stay wired without re-attaching listeners.
function wireOrderActions(userId) {
  const table = document.querySelector(".order-table");
  const menu = document.getElementById("seller-order-action-menu");
  const closeBtn = document.getElementById("close-seller-order-action-menu");
  const shipBtn = document.getElementById("seller-mark-shipped-btn");
  const cancelBtn = document.getElementById("seller-cancel-order-btn");
  const submitAuthPhotosBtn = document.getElementById("seller-submit-auth-photos-btn");

  if (table) {
    let latestViewRequest = 0;

    table.addEventListener("click", async (e) => {
      const viewBtn = e.target.closest(".action-button.view");
      if (!viewBtn) return;

      const docId = viewBtn.closest("tr")?.dataset.docId;
      const order = currentOrders.find((o) => o.docId === docId);
      if (!order) return;

      const requestId = ++latestViewRequest;
      const fresh = await fetchFreshOrder(order);
      // A slower read from an earlier click must not replace the order opened since.
      if (requestId === latestViewRequest) openOrderActionMenu(fresh);
    });
  }

  if (closeBtn) closeBtn.addEventListener("click", closeOrderActionMenu);

  if (shipBtn) {
    shipBtn.addEventListener("click", async () => {
      const docId = menu.dataset.docId;
      const order = currentOrders.find((o) => o.docId === docId);
      const isPrepaid = Boolean(order?.shipstationShipmentId);

      // Prepaid orders already have real tracking/carrier values on the
      // order doc -- read those instead of the (hidden, never filled in)
      // input fields, which only apply to the self-ship path.
      const trackingNumber = isPrepaid
        ? order.trackingNumber
        : document.getElementById("seller-tracking-number").value.trim();
      const shippingCarrier = isPrepaid
        ? order.shippingCarrier
        : document.getElementById("seller-shipping-carrier").value.trim();

      if (!trackingNumber) {
        showActionError("Tracking number is required.");
        return;
      }

      try {
        const result = await patchOrder(docId, { fulfillmentStatus: "shipped", trackingNumber, shippingCarrier });

        // Already shipped by the time this click landed (most often the
        // carrier's scan beat a menu left open) -- the server made no
        // change. Re-open on fresh data instead of closing, so the seller
        // sees *why* nothing happened ("confirmed by carrier scan") rather
        // than a menu that just vanishes.
        if (result.alreadyShipped) {
          await refreshOrders(userId);
          const fresh = currentOrders.find((o) => o.docId === docId);
          if (fresh) openOrderActionMenu(fresh);
          return;
        }

        closeOrderActionMenu();
        await refreshOrders(userId);
      } catch (error) {
        showActionError(error.message);
      }
    });
  }

  if (cancelBtn) {
    cancelBtn.addEventListener("click", async () => {
      const docId = menu.dataset.docId;

      try {
        await cancelOrder(docId);
        closeOrderActionMenu();
        await refreshOrders(userId);
      } catch (error) {
        showActionError(error.message);
      }
    });
  }

  if (submitAuthPhotosBtn) {
    submitAuthPhotosBtn.addEventListener("click", () => {
      const docId = menu.dataset.docId;
      submitAuthenticationPhotos(docId, userId);
    });
  }
}

async function loadSellerOrders() {
  renderOrderSkeletons();
  try {
    const user = await checkUserStatus();
    if (!user?.userId) throw new Error("Seller session unavailable");

    await refreshOrders(user.userId);
    wireControls();
    wireOrderActions(user.userId);
  } catch (error) {
    console.error("Error loading seller orders:", error);
    for (const id of ["total-orders", "total-revenue", "average-order-value", "pending-orders"]) {
      setStat(id, "—");
    }
    const tbody = document.querySelector(".order-table tbody");
    if (tbody) tbody.innerHTML = '<tr><td colspan="8">Unable to load orders. Please reload the page.</td></tr>';
    document.querySelectorAll("#analytics .metrics-grid .stat-value").forEach((el) => {
      el.textContent = "Unavailable";
    });
  }
}

await loadSellerOrders();

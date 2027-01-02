import { welcomePrice } from './welcomePrice.js';
import { collection, getDocs, db } from '../api/firebase-client.js';
import { checkUserStatus } from '../auth/auth.js';
import { escapeHtml, safeIcon } from '../core/escapeHtml.js';
let stripe;
const defaultLiveKey = "pk_live_51TfzCeClJc0GzijRcUvKdnm7dCkWSNuBzQMI3hgeoJsQ97IXaDCQtrLZCyuVVXiPZOWpyfGD2jfj13IpIJeQwy3X00GHsIsrzz";

// Checkout intentionally skips the full nav.js component (search, cart,
// auth dropdown, mobile menu) -- a stripped-down bar with just the logo and
// a trust signal keeps the buyer focused on completing payment.
renderCheckoutNav();

const searchQuery = new URLSearchParams(window.location.search);
const listingId = searchQuery.get('listingId');
const authRequestId = searchQuery.get('authRequestId');
const queryItem = JSON.parse(sessionStorage.getItem('item'));

let checkout;
let actions;
let elements;
let paymentIntentId;
let currentUser = await checkUserStatus();

// Authentication payments skip the address/tax step entirely (flat service
// fee, server.js's /order-summary already returns tax: 0 for them), so
// isTaxReady starts true for that flow and false otherwise until the buyer
// completes the shipping AddressElement below.
let isAuthPayment = false;
let isTaxReady = false;
let taxRequestSeq = 0;
let taxQueue = Promise.resolve();
let shipping;
let appliedCode;
let retryQuote = false;
let paying = false;
// Distinct from isAuthPayment above, which means "this checkout IS an
// authentication-tier service fee purchase." This means "this listing
// purchase qualifies for the buyer-authentication feature" -- set from
// /order-summary's authenticationEligible field once data loads below.
let authenticationEligible = false;

if(!currentUser) {
    window.location.href = '/login';
} else {
    // Authentication requests have no seller/shipping/marketplace-fee
    // concept -- they're a flat service fee, not a product sale.
    isAuthPayment = queryItem?.itemType === 'authentication';
    isTaxReady = isAuthPayment;

    let data;
    try {
        data = isAuthPayment
            ? await getAuthOrderSummary(authRequestId, currentUser)
            : await getOrderSummary(listingId, currentUser);
    } catch (error) {
        displayCheckoutError(error.message);
        data = null;
    }
    // console.log("order summary:", data)

    if (data) {
        queryItem.price = data.total;
        queryItem.buyerId = currentUser.userId;
        queryItem.buyerEmail = currentUser.email;

        if (isAuthPayment) {
            queryItem.authRequestId = authRequestId;
            displayAuthOrderDetails(queryItem);
        } else {
            queryItem.listingId = listingId;
            queryItem.salesTax = data.tax;
            queryItem.marketplaceFee = data.marketplaceFee;
            // Authentication is mandatory when eligible, not a buyer choice
            // -- server.js's /create-checkout-session recomputes and enforces
            // this itself from the listing, ignoring anything sent from here.
            // This is only used to decide whether displayOrderSummary shows
            // the informational badge below, and whether handleSubmit waits
            // for pending_authentication before redirecting.
            authenticationEligible = !!data.authenticationEligible;
            displayOrderDetails(queryItem);
        }

        console.log("item to pay",queryItem)
        displayOrderSummary(data, isAuthPayment);

        try {
            await initializeCheckout();
        } catch (error) {
            displayCheckoutError(error.status === 409 ? 'This item is no longer available.' : 'Payment setup failed. Please try again later.');
        }
    }
}

function renderCheckoutNav() {
    const header = document.querySelector('#header');
    if (!header) return;

    header.innerHTML = `
        <nav class="checkout-navbar" aria-label="Checkout">
            <a href="/" class="checkout-navbar-logo" aria-label="Go to homepage">
                <img src="/images/Hexxo_Bg_Removed.png" alt="Hexxo" width="60" height="60" />
            </a>
            <span class="checkout-navbar-secure">Secure checkout</span>
        </nav>
    `;
}

// Stops checkout cold instead of letting downstream code crash on a missing
// `data` object -- e.g. /order-summary rejects a buyer trying to purchase
// their own listing with a 400 + message, and that message needs to reach
// the buyer rather than just being console.error'd away.
function displayCheckoutError(message) {
    const wrapper = document.querySelector('.container-wrapper');
    if (!wrapper) return;
    wrapper.innerHTML = `
        <div class="checkout-error">
            <p>${escapeHtml(message || "We couldn't load this checkout. Please try again.")}</p>
            <a href="/products">Back to shopping</a>
        </div>
    `;
}

async function initializeCheckout() {
    // console.log("cart item:",cartItem)
    const response = await fetch("/create-checkout-session", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${currentUser.idToken}`
        },
        body: JSON.stringify( { priceData: [queryItem] } )
    })
    
    if(!response.ok) throw Object.assign(new Error('Server error'), {status: response.status});

    const { clientSecret, publishableKey, livemode } = await response.json();
    const key = publishableKey || (livemode ? defaultLiveKey : null);
    if (!key?.startsWith(livemode ? 'pk_live_' : 'pk_test_')) {
        throw new Error('Stripe key does not match checkout mode');
    }
    stripe = Stripe(key);

    paymentIntentId = clientSecret.split('_secret')[0];

    const appearance = {
        theme: 'stripe',
        variables: {
          colorPrimary: '#e10505',
        }
    }

    elements = stripe.elements({appearance, clientSecret})

    const paymentElement = elements.create("payment");
    paymentElement.mount("#payment-element");

    // Collect contact details once, on billing only for services with no delivery.
    const contactOptions = {
        display: { name: "split" },
        fields: { phone: "always" },
        validation: { phone: { required: "always" } },
        defaultValues: {
            firstName: currentUser.firstName || "",
            lastName: currentUser.lastName || "",
            phone: currentUser.shipping?.phoneNumber || currentUser.phoneNumber || ""
        }
    };
    const billingAddressElement = elements.create("address", {
        mode: "billing",
        ...(isAuthPayment ? contactOptions : {})
    });
    billingAddressElement.mount("#billing-address-element");

    // Tax is destination-based, so this is what actually drives
    // calculateTax() below -- distinct from the billing address.
    if (isAuthPayment) {
        const shippingToSection = document.querySelector('#shipping-to-section');
        if (shippingToSection) shippingToSection.style.display = 'none';
    } else {
        const shippingAddressElement = elements.create("address", {
            mode: "shipping",
            allowedCountries: ["US"],
            ...contactOptions
        });
        shippingAddressElement.mount("#shipping-address-element");
        shippingAddressElement.on("change", handleShippingAddressChange);
    }
};

// Lets go of the item when the buyer leaves without paying. Not while paying:
// a bank check can also leave the page, and that payment must go through.
window.addEventListener('pagehide', () => {
    if (paying || isAuthPayment || !paymentIntentId) return;
    fetch('/checkout/release', {
        method: 'POST',
        keepalive: true, // lets the request finish after the page is gone
        headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${currentUser.idToken}`
        },
        body: JSON.stringify({ paymentIntentId })
    }).catch(() => {});
});

// Pressing Forward can bring this page back exactly as it was, with a cancelled payment.
window.addEventListener('pageshow', (event) => {
    if (event.persisted) window.location.reload();
});

function handleShippingAddressChange(event) {
    const { firstName, lastName, phone } = event.value;
    if (!event.complete || !firstName?.trim() || !lastName?.trim() || !phone?.trim()) {
        // Discard any pending tax response for the previous, complete address.
        shipping = null;
        taxRequestSeq++;
        isTaxReady = false;
        updateSubmitState();
        return;
    }
    shipping = event.value;
    calculateTax(shipping);

    // This Address Element is now the only place the buyer enters a
    // delivery address (the old standalone "Shipping Address" card/profile
    // address was removed), so it's what has to feed shippingFrom too --
    // server.js's buildOrderDataFromPaymentIntent reads the order's
    // shippingAddress straight off the PaymentIntent's shipping_from
    // metadata, which this patches on every completed edit.
    queryItem.shippingFrom = formatShippingAddress(event.value.address);
    updateOrderShipping(queryItem.shippingFrom).catch((error) => {
        console.error("Failed to update shipping address on payment intent:", error);
    });
}

// Recomputes tax server-side (server.js's /tax/calculate) whenever the
// buyer finishes entering a shipping address, and pushes the corrected
// amount onto the already-created PaymentIntent. requestId guards against a
// slower, earlier calculation overwriting a newer one if the buyer edits
// the address again before the first call resolves.
// Serialize Stripe updates as well as ignoring stale UI responses.
function calculateTax(contact, code = appliedCode) {
    const { address, firstName, lastName, phone } = contact;
    const requestId = ++taxRequestSeq;
    retryQuote = false;
    isTaxReady = false;
    updateSubmitState();

    taxQueue = taxQueue.then(async () => {
        try {
            const response = await fetch("/tax/calculate", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${currentUser.idToken}`
                },
                body: JSON.stringify({ paymentIntentId, listingId, address, firstName, lastName, phone, welcomeCode: code })
            });

            const result = await response.json();

            if (response.ok && result.welcomeCents && code) appliedCode = code;
            if (requestId !== taxRequestSeq) return; // superseded by a newer address change

            if (!response.ok) {
                if (code && response.status === 400 && !appliedCode) {
                    document.querySelector('#welcome-error').textContent = result.message;
                    calculateTax(contact);
                    return;
                }
                showMessage(result.message || "We couldn't calculate tax for that address. Please double-check it and try again.");
                return;
            }

            queryItem.salesTax = parseFloat(result.tax);
            queryItem.price = parseFloat(result.total);

            document.querySelector('#summary-tax').textContent = `$${result.tax}`;
            document.querySelector('#summary-total').textContent = `$${result.total} USD`;

            if (result.welcomeCents) {
                document.querySelector('#welcome-form').hidden = true;
                document.querySelector('#item-price').textContent = '$' + result.originalPrice.toFixed(2);
                document.querySelector('#marketplace-fee').textContent = '$' + result.marketplaceFee;
                document.querySelector('.promo-discount-line')?.remove();
                const row = document.querySelector('#welcome-saving');
                const price = welcomePrice(result.originalPrice, result.welcomeCents);
                document.querySelector('.cart-item-price').innerHTML = price.item;
                row.hidden = false;
                row.innerHTML = price.saving;
            }
            const update = await elements.fetchUpdates();
            if (update?.error) throw update.error;
            if (requestId === taxRequestSeq) isTaxReady = true;
        } catch (error) {
            if (requestId !== taxRequestSeq) return;
            console.error("Tax calculation failed:", error);
            showMessage("We couldn't calculate tax for that address. Please double-check it and try again.");
        } finally {
            if (requestId === taxRequestSeq) {
                retryQuote = !isTaxReady;
                updateSubmitState();
            }
        }
    });
}

function pendingWelcomeCode() {
    const input = document.querySelector('#welcome-code');
    return input && !input.form.hidden ? input.value.trim() : '';
}

function updateSubmitState() {
    const submitBtn = document.querySelector('#submit');
    const buttonText = document.querySelector('#button-text');
    if (!submitBtn) return;
    const canRetry = retryQuote && shipping;
    const needsCode = !!pendingWelcomeCode();
    submitBtn.disabled = paying || (!canRetry && (!isTaxReady || needsCode));
    const apply = document.querySelector('#welcome-form button');
    if (apply) apply.disabled = !isTaxReady || paying;
    if (buttonText) {
        if (canRetry) buttonText.textContent = "Retry price update";
        else if (!isTaxReady) buttonText.textContent = shipping ? "Updating total…" : "Enter shipping address to continue";
        else buttonText.textContent = needsCode ? "Apply or clear your code" : "Pay now";
    }
}

async function handleSubmit(e) {
    e.preventDefault()

    if (paying) return;
    if (retryQuote && shipping) {
        calculateTax(shipping, pendingWelcomeCode() || appliedCode);
        return;
    }
    if (pendingWelcomeCode()) return;
    if (!isTaxReady) {
        showMessage("Please enter a valid shipping address before continuing.");
        return;
    }

    console.log("confirming payment...");

    // Show the loading state as soon as the buyer commits -- previously this
    // only got set inside the error branch (immediately undone right after)
    // or inside waitForPendingAuthentication, which never runs for a normal
    // purchase. Without this the button just sat there doing nothing for the
    // full /orders/init + confirmPayment round trip.
    setLoading(true);

    // Writes the order as "pending" now, right as the buyer commits to
    // paying -- not blocking/aborting checkout if this fails, since the
    // payment itself is the critical path and the webhook will still
    // create the order from the PaymentIntent's metadata as a fallback.
    const isAuthPayment = queryItem?.itemType === 'authentication';
    if (!isAuthPayment && paymentIntentId) {
        try {
            const initResponse = await fetch("/orders/init", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${currentUser.idToken}`
                },
                body: JSON.stringify({ paymentIntentId })
            });

            if (!initResponse.ok) {
                const body = await initResponse.json().catch(() => ({}));
                console.error(`Failed to initialize pending order (${initResponse.status}):`, body.message);
            }
        } catch (error) {
            console.error("Failed to initialize pending order:", error);
        }
    }

    // Every other checkout keeps Stripe's default automatic redirect
    // (unchanged, still untouched below) -- only an authentication-eligible
    // order needs redirect: 'if_required' here, so control actually returns
    // to this function on success instead of the browser navigating away
    // immediately, letting waitForPendingAuthentication hold the buyer on a
    // loader until the order doc is genuinely at pending_authentication
    // rather than just "card confirmed."
    const { error, paymentIntent: confirmedPaymentIntent } = await stripe.confirmPayment({
        elements,
        confirmParams: {
            return_url: `${window.location.origin}/confirm.html`
        },
        ...(authenticationEligible ? { redirect: 'if_required' } : {})
    });

    if (error) {
        showMessage(error.message);
        setLoading(false);
        return;
    }

    if (authenticationEligible) {
        await waitForPendingAuthentication(confirmedPaymentIntent.id);
    }
}

async function fetchOrderByPaymentIntent(paymentIntentId) {
    try {
        const response = await fetch(`/api/orders/by-payment-intent/${paymentIntentId}`, {
            headers: { "Authorization": `Bearer ${currentUser.idToken}` }
        });
        if (!response.ok) return null;
        const result = await response.json();
        return result.data;
    } catch (error) {
        console.error("Error polling order status:", error);
        return null;
    }
}

// Polls rather than trusting "card confirmed" alone, since the order only
// actually reaches pending_authentication once the webhook processes
// amount_capturable_updated -- a real, if usually short, async gap. Redirects
// to confirm.html regardless of whether polling ever saw
// pending_authentication -- the card is already authorized either way by
// this point, and confirm.js has its own displayOrderPendingFallback() for a
// doc that's still slow to show up. Never leave the buyer stuck on this page
// over a webhook delay.
async function waitForPendingAuthentication(paymentIntentId) {
    setLoading(true);

    const MAX_ATTEMPTS = 10;
    const DELAY_MS = 1000;

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        const order = await fetchOrderByPaymentIntent(paymentIntentId);
        if (order?.fulfillmentStatus === 'pending_authentication') break;
        await new Promise(resolve => setTimeout(resolve, DELAY_MS));
    }

    window.location.href = `${window.location.origin}/confirm.html?payment_intent=${paymentIntentId}&redirect_status=succeeded`;
}

async function getCartItems(userId) {
    
    try {
        const cartRef = collection(db, 'carts', userId, 'items');
        const itemSnapshot = await getDocs(cartRef);

        if (itemSnapshot.empty) {
            return [];
        }
    
        const cartItems = itemSnapshot.docs.map(doc => doc.data())
        // console.log(cartItems)
        if (listingId) {
            const filtered = cartItems.filter(i => i.listingId === listingId);
            return filtered.length > 0 ? filtered : [];
        }
        

        return cartItems;
    } catch (error) {
        console.error(`Failed to fetch cart items for user ${userId}:`, error);
        throw error;
    }
}

async function getOrderSummary(listingId, currentUser) {
    console.log("Getting summary for listing:", listingId);
    const response = await fetch('/order-summary', {
        method: 'POST',
        headers: {
            "Content-Type": 'application/json',
            "Authorization": `Bearer ${currentUser.idToken}`
        },
        body: JSON.stringify({listingId})
    });

    const result = await response.json();

    if (!response.ok) {
        throw new Error(result.message || "We couldn't load this order.");
    }

    return result;
}

async function getAuthOrderSummary(authRequestId, currentUser) {
    console.log("Getting summary for authentication request:", authRequestId);
    const response = await fetch('/order-summary', {
        method: 'POST',
        headers: {
            "Content-Type": 'application/json',
            "Authorization": `Bearer ${currentUser.idToken}`
        },
        body: JSON.stringify({ authRequestId })
    });

    const result = await response.json();

    if (!response.ok) {
        throw new Error(result.message || "We couldn't load this order.");
    }

    return result;
}

function displayOrderSummary(data, isAuthPayment = false) {

    console.log("summary", data)
    const section = document.querySelector('.checkout-section');
    section.innerHTML = "";

    const checkoutBox = document.createElement('div');
    checkoutBox.classList.add('checkout-box');

    const lineItemsHTML = isAuthPayment
        ? `
            <div class="line-item-container">
              <dd>Authentication Fee:</dd>
              <dt>$${data.price.toFixed(2)}</dt>
            </div>
        `
        : `
            <div class="line-item-container">
              <dd>Item Price:</dd>
              <dt id="item-price">$${data.originalPrice.toFixed(2)}</dt>
            </div>
            <div role="status" aria-atomic="true">
              <div id="welcome-saving" class="line-item-container welcome-saving" hidden></div>
            </div>
            ${data.promoDiscountApplied ? `
            <div class="line-item-container promo-discount-line">
              <dd>Promo Discount:</dd>
              <dt>-$${(data.originalPrice - data.price).toFixed(2)}</dt>
            </div>
            ` : ''}
            <div class="line-item-container">
              <dd>Delivery Price:</dd>
              <dt>$${data.delivery}</dt>
            </div>
            <div class="line-item-container">
              <dd>Marketplace fee:</dd>
              <dt id="marketplace-fee">$${data.marketplaceFee}</dt>
            </div>
            <div class="line-item-container">
              <dd>Sales Tax:</dd>
              <dt id="summary-tax">$${data.tax}</dt>
            </div>
        `;

    // Informational only, not a choice -- authentication is mandatory for
    // eligible items (server.js enforces this independent of anything sent
    // from the client). Not a checkbox: a buyer being able to opt out would
    // let a counterfeit item in an authenticate-required category skip
    // review entirely.
    const authenticationBadgeHTML = isAuthPayment
        ? ''
        : data.authenticated
        ? `
            <div class="authentication-guarantee-badge">
              <img src="/images/hexxo_auth_badge.png" alt="" style="width: 20px; height: 20px; object-fit: contain;">
              <span>This item has already been authenticated.</span>
            </div>
        `
        : data.authenticationEligible
        ? `
            <div class="authentication-guarantee-badge">
              <i class="fa-solid fa-shield-halved"></i>
              <span>Authenticity Check — this item will be authenticated before it ships to you.</span>
            </div>
        `
        : '';

    checkoutBox.innerHTML = `
        <h3>Order Summary</h3>
        ${lineItemsHTML}
        ${isAuthPayment ? '' : `
            <form id="welcome-form">
              <label for="welcome-code">Welcome code</label>
              <div>
                <input id="welcome-code" required maxlength="16" autocomplete="off" placeholder="Enter your code">
                <button type="submit" disabled>Apply</button>
              </div>
              <small>Enter shipping details first. Use your signup email.${data.promoDiscountApplied ? ' Replaces your current discount.' : ''}</small>
              <div id="welcome-error" role="alert"></div>
            </form>
        `}
        ${authenticationBadgeHTML}
            <hr>
            <div class="line-item-container">
              <dt>Total</dt>
              <dd class="total-cost" id="summary-total">$${data.total.toFixed(2)} USD</dd>
            </div>
            <button id="submit" class="place-order-btn" disabled>
              <div class="spinner hidden" id="spinner"></div>
              <span id="button-text">${isAuthPayment ? "Pay now" : "Enter shipping address to continue"}</span>
            </button>
            <p class="checkout-legal">
              By placing your order, you agree to our <a href="/terms" target="_blank" rel="noopener">Terms</a>
              and acknowledge our <a href="/privacy" target="_blank" rel="noopener">Privacy Policy</a>.
            </p>
            <div id="payment-message" class="hidden"></div>
    `;


    section.append(checkoutBox);

    // Submission is gated on isTaxReady (set once /tax/calculate succeeds,
    // or immediately for auth payments which skip tax entirely) rather than
    // the disabled attribute alone -- see handleSubmit's guard and
    // updateSubmitState().
    document.querySelector('#welcome-code')?.addEventListener('input', () => {
        document.querySelector('#welcome-error').textContent = '';
        updateSubmitState();
    });
    document.querySelector('#welcome-form')?.addEventListener('submit', event => {
        event.preventDefault();
        if (!shipping || !isTaxReady || paying) return;
        document.querySelector('#welcome-error').textContent = '';
        const code = document.querySelector('#welcome-code').value.trim();
        if (code) calculateTax(shipping, code);
    });
    document.querySelector('#submit').addEventListener('click', handleSubmit);
    updateSubmitState();
}

function displayOrderDetails(item) {
    console.log("displaying",item)
    const cart = document.querySelector('.cart');
    cart.innerHTML = "";

    const cartItem = document.createElement('div');
    cartItem.classList.add('cart-item');
    cartItem.innerHTML = `
        <div class="product-info-wrapper">
                <img src="${escapeHtml(item.image)}" />
               <div class="cart-item-info">
                 <div class="cart-product-info" data-listingId="${escapeHtml(item.listingId)}">
                   <p class="cart-item-brand">${escapeHtml(item.brand)}</p>
                   <p class="cart-item-name">${escapeHtml(item.productName)}</p>
                   <p class="cart-item-size">Size: ${escapeHtml(item.size)}</p>
                   <p class="cart-item-price">$${item.listingPrice.toFixed(2)}</p>
                 </div>
                 
               </div> 
               </div>
              <div class="seller-profile" data-id="${escapeHtml(item.sellerId)}">
                <img src="${escapeHtml(item.sellerPicture || '/images/default-avatar.svg')}" alt="" class="seller-profile-picture">
                <a href="#" class="seller-name">
                  <span>${escapeHtml(item.sellerName)}</span>
                </a>
              </div>
    `;
    cart.append(cartItem)



}

// Authentication requests have no seller and nothing ships at payment time --
// the item preview just shows what's being authenticated and which tier.
function displayAuthOrderDetails(item) {
    console.log("displaying auth item", item)
    const cart = document.querySelector('.cart');
    cart.innerHTML = "";

    const cartItem = document.createElement('div');
    cartItem.classList.add('cart-item');
    cartItem.innerHTML = `
        <div class="product-info-wrapper">
                <img src="${escapeHtml(item.primaryImage)}" />
               <div class="cart-item-info">
                 <div class="cart-product-info" data-authRequestId="${escapeHtml(item.authRequestId)}">
                   <p class="cart-item-brand">${escapeHtml(item.category)}</p>
                   <p class="cart-item-name">${escapeHtml(item.productName)}</p>
                   <p class="cart-item-size">${safeIcon(item.tier?.icon)} ${escapeHtml(item.tier?.name || '')} Tier</p>
                   <p class="cart-item-price">$${item.price.toFixed(2)}</p>
                 </div>
               </div>
               </div>
    `;
    cart.append(cartItem)
}

// Sourced from the Stripe shipping AddressElement's `value.address` (see
// handleShippingAddressChange) now that the standalone "Shipping Address"
// card is gone -- that Element is the only place left where the buyer
// enters a delivery address.
function formatShippingAddress(address) {
    const line2 = address.line2 ? `, ${address.line2}` : '';
    return `${address.line1}${line2}, ${address.city}, ${address.state} ${address.postal_code}`;
}

// Patches the shipping_from metadata on the already-created PaymentIntent so
// the edit actually reaches the order -- buildOrderDataFromPaymentIntent
// (server.js) reads shippingAddress straight off that metadata, not off
// whatever queryItem looks like at the moment "Pay now" is clicked.
async function updateOrderShipping(shippingFrom) {
    const response = await fetch("/orders/update-shipping", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${currentUser.idToken}`
        },
        body: JSON.stringify({ paymentIntentId, shippingFrom })
    });

    if (!response.ok) {
        throw new Error(`Failed to update shipping (${response.status})`);
    }
}

function setLoading(isLoading) {
    paying = isLoading;
    updateSubmitState();
    if (isLoading) {
      // Disable the button and show a spinner
      document.querySelector("#submit").disabled = true;
      document.querySelector("#spinner").classList.remove("hidden");
      document.querySelector("#button-text").classList.add("hidden");
    } else {

      document.querySelector("#spinner").classList.add("hidden");
      document.querySelector("#button-text").classList.remove("hidden");
    }
}

function showMessage(messageText) {
const messageContainer = document.querySelector("#payment-message");

messageContainer.classList.remove("hidden");
messageContainer.textContent = messageText;

setTimeout(function () {
    messageContainer.classList.add("hidden");
    messageContainer.textContent = "";
}, 4000);
}  






    
    

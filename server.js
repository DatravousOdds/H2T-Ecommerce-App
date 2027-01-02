"use strict";
require("dotenv").config();

// importing packages
const inventory = require('./services/inventory');
const { canPurchase } = require('./public/js/core/inventory.mjs');
const express = require("express");
const fs = require("fs");
const path = require("path");
const nodemailer = require("nodemailer");
const resend = require("resend")
const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY)

const { quoteRates, createLabel, toV2LabelId, getLabelTracking } = require('./services/shipstation');
const { TRACK_EVENT_RESOURCE_TYPE, DELIVERED, parseLabelId, planTrackingUpdate } = require('./services/shipstationTracking');
const { verifyShipstationWebhook } = require('./services/shipstationWebhookAuth');
const { templateBuilder } = require('./services/emailTemplates');
const { emptyUserTally, tallyUser, summarizeOrders, averageReviewMs, summarizeDisputes, summarizeSellerDebt, countQueues, CAPTURED, itemValueCents } = require('./services/adminStats');
const { getProfileReviews, getPublicReviews } = require('./services/profileReviews');
const { addBusinessDays } = require('./services/businessDays');
const { getBrandAction, planBrandAction } = require('./services/brandReview');
const { merchantFeed } = require("./services/merchantFeed");
const { renderProductPage, renderProductSitemap } = require('./services/productPage');
const { renderSellerPage } = require('./services/sellerPage');
const { renderBrands, renderReleases } = require("./services/catalogPages");
const { renderShopPage } = require('./services/shopPage');
const { isReleaseLive, NOT_RELEASED_MESSAGE } = require('./services/releaseDates');



// Import Firebase configuration
const { initializeFirebase, getDb, getAdmin } = require("./firebase");
const { verifyAuth } = require("./middleware/auth.js");
const { matchAuthenticationRequest } = require("./services/matching.js");
const { readCachedModels } = require("./services/catalogModels.js");

// Initialize Firebase
const { admin, db } = initializeFirebase();
const bucket = admin.storage().bucket();

// aws config
const aws = require("aws-sdk");
const dotenv = require("dotenv");
const { data } = require("jquery");
const { type } = require("os");
const { error } = require("console");
dotenv.config();

// aws parameters
const region = "us-east-1";
const bucketName = "ecom-websiteh2t";
const accessKeyId = process.env.aws_access_key_id;
const secretKeyId = process.env.aws_secret_access_key;
// Shown to people on /how-it-works and in the /contact FAQ. Update those too.
const MARKETPLACE_FEE_RATE = 0.07
const DELIVERY_CONFIRMATION_WINDOW_MS = 3 * 24 * 60 * 60 * 1000
// Referral perk granted at signup when a promo code validates against the
// codes collection -- see /promo-code/redeem and handlePaymentIntentSucceeded.
// The seller fee waiver half of this perk is retired (replaced by the 2027
// promo below); sellerFeeWaiversRemaining is still honored for sellers who
// redeemed before that, until they've spent it.
const PROMO_BUYER_DISCOUNT_COUNT = 5
const PROMO_BUYER_DISCOUNT_RATE = 0.01

const { START_MS: ZERO_FEE_2027_START_MS, END_MS: ZERO_FEE_2027_END_MS,
  createZeroFeeSnapshot } = require("./services/zeroFee2027");
const zeroFeeSnapshot = createZeroFeeSnapshot({ db, admin });

// Affiliate commission for a shop's code (codes collection), separate from
// and uncapped unlike the signup perks above -- tiered by that shop's total
// redemptions (signups + purchases) so far in the current calendar month.
// Paid out of Hexxo's own marketplaceFee revenue, never affects what the
// buyer/seller see. maxCount is inclusive -- the redemption that crosses a
// threshold gets the new tier's rate immediately, not the next one.
const AFFILIATE_COMMISSION_TIERS = [
  { maxCount: 10, rate: 0.01 },  // Bronze: 1-10/mo
  { maxCount: 25, rate: 0.02 },  // Silver: 11-25/mo
  { maxCount: Infinity, rate: 0.03 }  // Gold: 26+/mo
];

function getAffiliateCommissionRate(monthlyCount) {
  return AFFILIATE_COMMISSION_TIERS.find((tier) => monthlyCount <= tier.maxCount).rate;
}

async function creditShopCommission(orderId) {
  const redemptionsSnap = await db.collection('redemptions')
    .where('orderId', '==', orderId)
    .where('refunded', '==', false)
    .where('commissionSettled', '==', false)
    .get();

  if (redemptionsSnap.empty) {
    console.log(`No uncredited redemptions found for order ${orderId}`);
    return;
  }

  const redemptionRef = redemptionsSnap.docs[0].ref;
  const now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

  await db.runTransaction(async (transaction) => {
    // transaction.get() needs the DocumentReference, not the QuerySnapshot
    // from above -- re-reading this specific doc here (instead of trusting
    // the query result) is what protects against a concurrent call (e.g.
    // two payout retries firing close together) double-crediting the same
    // commission: if a second call's transaction commits after this one,
    // Firestore retries it against fresh data and it'll see the flag below
    // already flipped.
    const freshRedemptionSnap = await transaction.get(redemptionRef);
    const redemption = freshRedemptionSnap.data();

    if (!redemption || redemption.commissionSettled || redemption.refunded) {
      console.log(`Commission for order ${orderId} already settled or refunded, skipping.`);
      return;
    }

    const commissionCents = Math.round(parseFloat(redemption.commissionAmount || 0) * 100);

    if (commissionCents > 0) {
      const bucketRef = db.collection('shopCommissionBuckets').doc(`${redemption.shopCode}_${month}`);
      const bucketSnap = await transaction.get(bucketRef);

      if (!bucketSnap.exists) {
        // Last day of `month` at end-of-day, +30 days -- asking for day 0 of
        // *next* month gives JS Date "the day before the 1st", i.e. the last
        // day of this one.
        const lastDayOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
        const dueAt = new Date(lastDayOfMonth.getTime() + 30 * 24 * 60 * 60 * 1000);

        transaction.set(bucketRef, {
          shopCode: redemption.shopCode,
          month,
          amountCents: commissionCents,
          status: 'open',
          dueAt: admin.firestore.Timestamp.fromDate(dueAt),
          payoutTransferId: null,
          payoutHoldReason: null,
          lastError: null,
          paidAt: null,
          createdAt: admin.firestore.FieldValue.serverTimestamp()
        });
      } else {
        transaction.update(bucketRef, { amountCents: admin.firestore.FieldValue.increment(commissionCents) });
      }
    }

    transaction.update(redemptionRef, {
      commissionSettled: true,
      settledAt: admin.firestore.FieldValue.serverTimestamp()
    });
  });
}

// Records one signup or purchase against a shop's code for affiliate
// tracking/payout, tiering the commission rate off that shop's redemption
// count so far this calendar month (see AFFILIATE_COMMISSION_TIERS). Fires
// on every purchase by a referred buyer, not just their first
// PROMO_BUYER_DISCOUNT_COUNT -- this is an ongoing affiliate relationship,
// unlike the capped signup perks.
async function recordRedemption({ actionType, shopCode, userId, saleAmount = 0, orderId = null }) {
  const monthStart = new Date();
  monthStart.setDate(1);
  monthStart.setHours(0, 0, 0, 0);

  // Composite index on (shopCode ==, timestamp >=) required -- Firestore
  // will log a console link to create it the first time this runs.
  const monthlySnap = await db.collection('redemptions')
    .where('shopCode', '==', shopCode)
    .where('timestamp', '>=', admin.firestore.Timestamp.fromDate(monthStart))
    .get();

  // +1 counts the redemption being recorded right now, not just prior ones.
  const commissionRate = getAffiliateCommissionRate(monthlySnap.size + 1);
  const commissionAmount = parseFloat((saleAmount * commissionRate).toFixed(2));

  await db.collection('redemptions').add({
    actionType,
    shopCode,
    userid: userId,
    saleAmount,
    refunded: false,
    // Not in the original schema -- added so a later refund can find and
    // flag the specific redemption doc it corresponds to, since a shop can
    // have multiple purchase redemptions in the same month.
    orderId,
    commissionRate,
    commissionAmount,
    commissionSettled: false,
    timestamp: admin.firestore.FieldValue.serverTimestamp()
  });
}

// shipstation parameters
const shipStationKey = process.env.SHIPSTATION_KEY;
const shipStationSecretKey = process.env.SHIPSTATION_SECRET_KEY;

// Initializing the Resend client with the API key
const resendClient = new resend.Resend(process.env.RESEND_API_KEY);

// Best-effort notifications to the site owner (new sale / signup / auth
// request queued). Never throws -- callers fire this without awaiting so a
// Resend hiccup can't block a webhook or an API response.
//
// AUTH_REVIEW_EMAIL is a second recipient cc'd only on AUTH_REQUEST_QUEUED
// (the authentication reviewer), separate from ADMIN_EMAIL which every other
// notification type still uses alone.
async function sendAdminNotification(notificationType, data) {
  const recipients = [process.env.ADMIN_EMAIL];
  if (notificationType === 'AUTH_REQUEST_QUEUED' && process.env.AUTH_REVIEW_EMAIL) {
    recipients.push(process.env.AUTH_REVIEW_EMAIL);
  }
  const to = recipients.filter(Boolean);

  if (to.length === 0) {
    console.warn(`No admin email configured, skipping ${notificationType} admin notification`);
    return;
  }

  try {
    const template = templateBuilder(notificationType, data);
    if (!template) return;

    await resendClient.emails.send({
      from: 'noreply@hexxo.store',
      to,
      subject: template.subject,
      html: template.html
    });
  } catch (error) {
    console.error(`Error sending admin notification (${notificationType}):`, error);
  }
}

// Best-effort email to a customer from a server-side event, e.g. an admin
// decision (unlike /send/update, there's no request from that user to answer).
// Never throws. Returns whether it sent, so the caller can tell the admin.
// Resend's SDK reports failures as { error } instead of throwing, so that's
// checked explicitly.
async function sendUserEmail(to, notificationType, data) {
  try {
    const template = templateBuilder(notificationType, data);
    if (!to || !template) return false;

    const { error } = await resendClient.emails.send({
      from: 'noreply@hexxo.store',
      to,
      subject: template.subject,
      html: template.html
    });
    if (error) throw error;
    return true;
  } catch (error) {
    console.error(`Error sending ${notificationType} email:`, error);
    return false;
  }
}

// This price and these brands are listed on /how-it-works. Update it too.
const AUTHENTICATION_MIN_PRICE = 150;
const SNEAKER_FOOTWEAR_BRANDS = [
  "nike", "jordan", "adidas", "yeezy", "new balance", "asics", "vans",
  "converse", "reebok", "hoka", "on", "saucony", "salomon", "veja",
  "alexander mcqueen", "gucci", "balenciaga", "christian louboutin",
  "off-white", "dior", "louis vuitton"
];
const STREETWEAR_APPAREL_BRANDS = [
  "supreme", "bape", "stussy", "palace", "travis scott", "denim tears",
  "fear of god essentials", "eric emanuel", "hellstar", "moncler",
  "the north face", "polo ralph lauren", "mcm", "canada goose"
];
// Keyed by the de-gendered value actually stored in listing.category (see
// seller.js's collectListingInfo: category.split('-')[1] -- gender lives
// separately in categoryMeta). This used to be keyed by gender-prefixed
// values ("men-sneakers" etc.) that never matched any real listing doc, so
// the brand-match path silently never fired for sneakers/shoes -- only
// listingPrice >= AUTHENTICATION_MIN_PRICE was ever qualifying them.
const AUTHENTICATION_CATALOG = {
  "sneakers": SNEAKER_FOOTWEAR_BRANDS,
  "shoes": SNEAKER_FOOTWEAR_BRANDS,
  "apparel": STREETWEAR_APPAREL_BRANDS
};

// Two independent qualifying paths, not one combined AND: price alone
// qualifies any listing regardless of category (including the categories
// with no entry in AUTHENTICATION_CATALOG at all -- a $200 hat still
// qualifies here), and separately, an approved category+brand combo
// qualifies regardless of price.
function isAuthenticationEligible(listing) {
  if (listing.listingPrice >= AUTHENTICATION_MIN_PRICE) return true;

  const approvedBrands = AUTHENTICATION_CATALOG[listing.category];
  return !!approvedBrands && approvedBrands.includes(listing.brand?.toLowerCase());
}

aws.config.update({
  region,
  accessKeyId,
  secretKeyId
});

// init s3
const s3 = new aws.S3();

// generate img upload link
async function generateUrl() {
  let date = new Date();
  let id = parseInt(Math.random() * 10000000000);

  const imgName = `${id}${date.getTime()}.jpg`;

  const params = {
    Bucket: bucketName,
    Key: imgName,
    Expires: 300, //300 ms
    ContentType: "image/jpeg"
  };
  const uploadURL = await s3.getSignedUrlPromise("putObject", params);
  return uploadURL;
}

// declare static path
let staticPth = path.join(__dirname, "public");
console.log(staticPth);

const endpointSecret = process.env.STRIPE_ENDPOINT_SECRET;
// intial express.js
const app = express();

// Trust the first hop proxy (Render/Heroku/nginx/etc.) so req.protocol
// reflects the client's original scheme via X-Forwarded-Proto instead of
// always reporting 'http' -- without this, Stripe live-mode redirect URLs
// built from req.protocol (see accountLinks.create) get rejected with
// "Livemode requests must always be redirected via HTTPS."
app.set("trust proxy", 1);

function sendNotFound(res) {
  res.status(404).sendFile(path.join(staticPth, "static/404.html"));
}

// product page. Registered ahead of express.static, which would otherwise
// serve the empty template without the listing's details.
app.get("/shop/product.html", async (req, res) => {
  const { id } = req.query;
  if (typeof id !== "string" || !/^[\w-]{1,128}$/.test(id)) return sendNotFound(res);

  const templatePath = path.join(staticPth, "shop/product.html");
  try {
    const listing = await withTimeout(db.collection("listings").doc(id).get(), 3000, "Product page");
    if (!listing.exists) return sendNotFound(res);

    // This read skips the Firestore rules, so a paused listing's details
    // must not go into the page. Nor should search engines list an item
    // for sale before its drop.
    if (listing.get("status") !== "active" || !isReleaseLive(listing.data())) {
      return res.set("X-Robots-Tag", "noindex").sendFile(templatePath);
    }

    const template = await fs.promises.readFile(templatePath, "utf8");
    res.type("html").send(renderProductPage(template, id, listing.data()));
  } catch (error) {
    // The page can still load the listing itself in the browser.
    console.error("Product page details failed:", error.message);
    res.sendFile(templatePath);
  }
});

// seller profile page (public-facing, viewed via ?id=<sellerId>). Ahead of
// express.static, which would first redirect it to /sellerProfile/.
app.get("/sellerProfile", async (req, res) => {
  const { id } = req.query;
  const templatePath = path.join(staticPth, "sellerProfile/sellerProfile.html");
  // The page shows its own message for a missing or unknown seller.
  if (typeof id !== "string" || !/^[\w-]{1,128}$/.test(id)) return res.sendFile(templatePath);

  try {
    const profile = await withTimeout(db.collection("userProfiles").doc(id).get(), 3000, "Seller page");
    if (!profile.exists) return res.sendFile(templatePath);

    const template = await fs.promises.readFile(templatePath, "utf8");
    // Same header sendFile sets; without one Cloudflare keeps old copies.
    res.set("Cache-Control", "public, max-age=0").type("html").send(renderSellerPage(template, id, profile.data()));
  } catch (error) {
    // The page can still load the seller itself in the browser.
    console.error("Seller page details failed:", error.message);
    res.sendFile(templatePath);
  }
});

// Catch old shop links before express.static serves the unpopulated template.
app.get("/shop/shop.html", (req, res) => {
  const query = req.url.slice(req.path.length);
  if (query === "?category=accessories") return res.redirect(301, "/accessories");
  if (query === "?category=collectibles") return res.redirect(301, "/collectibles");
  res.redirect(301, "/shop/" + query);
});

// middlewares
app.use(
  express.static(staticPth, {
    setHeaders: (res, path) => {
      if (path.endsWith(".js") || path.endsWith(".mjs")) {
        res.setHeader("Content-Type", "application/javascript; charset=utf-8");
      }
    }
  })
);

app.post('/webhook', express.raw({type: 'application/json'}), async (request, response) => {
  // A webhook can now release or consume stock. Only Stripe may authorize it.
  if (!endpointSecret) {
    console.error('Missing STRIPE_ENDPOINT_SECRET');
    return response.sendStatus(503);
  }
  let event;
  try {
    event = stripe.webhooks.constructEvent(request.body, request.headers['stripe-signature'], endpointSecret);
  } catch (err) {
    console.error('Stripe webhook signature verification failed');
    return response.sendStatus(400);
  }

  // Handle the event
  switch (event.type) {
    case 'payment_intent.canceled':
      if (event.data.object.metadata?.inventory_hold === '1') {
        try { await inventory.release(db, event.data.object); }
        catch (error) {
          console.error('Inventory release failed', error.message);
          return response.sendStatus(500);
        }
      }
      break;
    case 'payment_intent.succeeded':
      const paymentIntent = event.data.object;
      console.log(`PaymentIntent for ${paymentIntent.amount} was successful!`);
      // Then define and call a method to handle the successful payment intent.
      try {
        await handlePaymentIntentSucceeded(paymentIntent);
      } catch (err) {
        console.error('Payment webhook processing failed:', err);
        return response.sendStatus(500);
      }
      break;
    case 'payment_intent.amount_capturable_updated':
      // Only fires for capture_method: 'manual' PaymentIntents (i.e.
      // authentication-opted orders) -- this is the authorization moment,
      // distinct from and prior to the actual capture that later fires
      // payment_intent.succeeded above.
      handlePaymentIntentAuthorized(event.data.object);
      break;
    default:
      // Unexpected event type
      console.log(`Unhandled event type ${event.type}.`);
  }

  // Return a 200 response to acknowledge receipt of the event
  response.sendStatus(200);
});

// ShipStation API V2 tracking webhook (event `track_event_v2`, registered via
// POST /v2/environment/webhooks). Registered before express.json() for the
// same reason as Stripe's above: signature verification needs the exact raw
// bytes. `type: '*/*'` so the body stays a Buffer regardless of the
// Content-Type ShipStation sends.
//
// Response codes matter here -- ShipStation retries a non-2xx up to twice
// (~30 min apart) and then drops the event. So: 2xx for anything a retry
// can't fix (unknown label, non-tracking event), 5xx only for our own
// transient failures (Firestore, the fetch-back below) where a retry helps.
// limit: every delivery carries the package's full event history (~700
// bytes/event), so the final "delivered" payload is the largest -- the
// 100kb default would 413 it (and ShipStation drop it) past ~140 events.
app.post('/webhooks/shipstation', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
  const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';

  const auth = await verifyShipstationWebhook(req.headers, rawBody, {
    expectedToken: process.env.SHIPSTATION_WEBHOOK_TOKEN
  }).catch((err) => ({ ok: false, status: 500, reason: err.message }));

  if (!auth.ok) {
    console.error(`ShipStation webhook rejected (${auth.status}): ${auth.reason}`);
    return res.sendStatus(auth.status);
  }
  if (!auth.signed) {
    // See the TEMPORARY note in shipstationWebhookAuth.js -- once this stops
    // appearing in logs for real deliveries, signatures can be required.
    console.warn('ShipStation webhook accepted without signature headers (shared token only)');
  }

  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return res.sendStatus(400);
  }

  if (event?.resource_type !== TRACK_EVENT_RESOURCE_TYPE) {
    return res.sendStatus(200);
  }

  const labelId = parseLabelId(event.resource_url);
  const data = event.data;
  if (!labelId || !data?.status_code) {
    console.error('ShipStation tracking webhook missing label id or status_code:', event.resource_url);
    return res.sendStatus(400);
  }

  try {
    const snapshot = await db.collection('orders').where('shipstationLabelId', '==', labelId).limit(1).get();
    if (snapshot.empty) {
      // Labels bought outside this app (or before shipstationLabelId existed)
      // -- nothing of ours to update, and a retry won't change that.
      console.warn(`ShipStation tracking webhook: no order for label ${labelId}`);
      return res.sendStatus(200);
    }

    await handleShipstationTrackingUpdate(snapshot.docs[0].ref, labelId, data);
    res.sendStatus(200);
  } catch (err) {
    console.error(`Failed to process ShipStation tracking webhook for label ${labelId}:`, err);
    res.sendStatus(500);
  }
});

async function handleShipstationTrackingUpdate(orderRef, labelId, data) {
  const initialOrder = (await orderRef.get()).data();
  if (!initialOrder) return;
  if (data.tracking_number && initialOrder.trackingNumber && data.tracking_number !== initialOrder.trackingNumber) {
    console.error(`ShipStation tracking for label ${labelId} has tracking_number ${data.tracking_number}, order has ${initialOrder.trackingNumber} -- ignored`);
    return;
  }

  const transition = planTrackingUpdate({
    fulfillmentStatus: initialOrder.fulfillmentStatus,
    lastTrackingEventAtMs: initialOrder.lastTrackingEventAt?.toMillis?.() ?? null,
    outForDeliveryNotified: Boolean(initialOrder.outForDeliveryNotifiedAt)
  }, data);

  // Finish retriable transitions before consuming the tracking event.
  if (transition.ship) {
    await markOrderShipped(orderRef, { source: 'carrier' });
  }

  if (transition.deliver) {
    // Delivery starts the buyer's confirmation window and with it the
    // seller's payout clock, so it's confirmed against ShipStation directly
    // rather than trusted from the payload alone. A throw here (timeout,
    // 5xx) propagates to a 500, and ShipStation's retry tries again.
    const confirmed = await getLabelTracking(labelId);
    if (DELIVERED.has(confirmed?.status_code)) {
      // A package can go from label-created to delivered with no scan
      // reaching us in between -- ship first so delivered always follows
      // shipped (and shippedAt exists).
      await markOrderShipped(orderRef, { source: 'carrier' });
      await markOrderDelivered(orderRef, { source: 'carrier' });
    } else {
      // Thrown (-> 500), not swallowed: /track can lag the webhook, and a
      // 200 here would consume the only "delivered" event ShipStation sends.
      // Its retries (~30 min apart) re-check once /track has caught up; a
      // genuinely wrong DE is simply refused again and then dropped.
      throw new Error(`ShipStation webhook said ${data.status_code} for ${labelId}, but /track reports ${confirmed?.status_code} -- not marking delivered yet`);
    }
  }

  // Re-read and claim notifications atomically so concurrent deliveries notify once.
  const plan = await db.runTransaction(async (tx) => {
    const order = (await tx.get(orderRef)).data();
    if (!order || (data.tracking_number && order.trackingNumber && data.tracking_number !== order.trackingNumber)) return null;

    const plan = planTrackingUpdate({
      fulfillmentStatus: order.fulfillmentStatus,
      lastTrackingEventAtMs: order.lastTrackingEventAt?.toMillis?.() ?? null,
      outForDeliveryNotified: Boolean(order.outForDeliveryNotifiedAt)
    }, data);

    if (!plan.stale) {
      tx.update(orderRef, {
        ...plan.snapshot,
        ...(plan.notifyOutForDelivery ? { outForDeliveryNotifiedAt: admin.firestore.FieldValue.serverTimestamp() } : {}),
        trackingUpdatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
    }
    return { ...plan, order };
  });
  if (!plan) return;

  // Transaction callbacks can re-run; send notifications only after commit.
  const { order } = plan;
  const itemName = order.item?.name || "your item";

  if (plan.notifyOutForDelivery) {
    await createNotification(
      order.buyerId,
      "order_status",
      "Out for Delivery",
      `Your order for ${itemName} is out for delivery today.`,
      "/profile?tab=purchases"
    );
  }

  if (plan.notifyAttention) {
    const { kind, description } = plan.notifyAttention;
    const detail = description ? ` (${description})` : "";
    const title = kind === "attempt" ? "Delivery Attempted" : "Shipping Issue";

    await createNotification(
      order.buyerId,
      "order_status",
      title,
      kind === "attempt"
        ? `The carrier tried to deliver your order for ${itemName} but couldn't complete it${detail}. Check tracking for next steps.`
        : `There's a problem with the delivery of your order for ${itemName}${detail}. Check tracking for details.`,
      "/profile?tab=purchases"
    );
    await createNotification(
      order.sellerId,
      "order_status",
      title,
      kind === "attempt"
        ? `Delivery of your sale ${itemName} was attempted but not completed${detail}.`
        : `The carrier reported a problem delivering your sale ${itemName}${detail}.`,
      "/profile?tab=selling"
    );
  }
}

app.use(express.json());
const { signupHandler, preferenceHandler, reserveWelcome } = require("./services/welcomeOffer");
const stripeLive = /^(sk|rk)_live_/.test(process.env.STRIPE_SECRET_KEY);
app.post("/api/welcome", signupHandler(db, resendClient, stripeLive));
app.get("/api/newsletter", verifyAuth, preferenceHandler(resendClient));
app.post("/api/newsletter", verifyAuth, preferenceHandler(resendClient));
require("./services/usernames").registerUsernameRoutes(app, db, verifyAuth);
// Off on the live site until bulk upload is finished
if (process.env.BULK_UPLOAD === "on") {
  const { createBulkUpload, registerBulkRoutes } = require("./services/bulkUpload");
  const { createSorter } = require("./services/bulkUpload/sorter");
  const { createCatalog, createSpend } = require("./services/verifiedCheck/catalog");
  const { createGemini } = require("./services/gemini");
  const { project_id: projectId, client_email, private_key } = JSON.parse(process.env.FIREBASE_CONFIG);
  const bulkUpload = createBulkUpload({
    db,
    // Named, because the default bucket isn't the one listing photos live in
    bucket: admin.storage().bucket("ecom-website-94d87"),
    quoteRates,
    sortPhotos: createSorter({ askGemini: createGemini({ projectId, credentials: { client_email, private_key } }) }),
    // Bulk upload stops at 800 of the site's 1,000 lookups a month, and name searches earlier, because codes are worth more
    catalog: createCatalog({ db, apiKey: process.env.KICKDB_KEY, spend: createSpend({ db, limits: { code: 800, name: 600 } }) }),
  });
  registerBulkRoutes(app, bulkUpload, verifyAuth);
  // Only on the live site, which Render marks itself: a developer's computer shares its photos
  if (process.env.RENDER) bulkUpload.sweepDaily();
} else {
  // The listing and account pages ask. Never cached, or it would look off after it's switched on.
  app.get("/api/bulk", (req, res) => res.set("Cache-Control", "no-store").json({ desk: null }));
}

// New accounts get one free Tier 1 (QuickCheck) authentication. Granted here
// -- server-side, the first time ACCOUNT_CREATED fires for a uid -- rather
// than by the signup client writing the flag itself, since that write would
// be just as easy for the client to repeat after the credit is redeemed. The
// transaction makes the grant a one-time thing per account: once either field
// exists (granted, or already used), every later call is a no-op, so a
// retried/duplicate ACCOUNT_CREATED call can't re-arm a spent credit.
// freeAuthCheckUsed is set only by the redemption route below, never here.
async function grantFreeAuthCheckIfEligible(uid) {
  const profileRef = db.collection('userProfiles').doc(uid);

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(profileRef);
    const data = snap.exists ? snap.data() : {};

    if (data.freeAuthCheckAvailable !== undefined || data.freeAuthCheckUsed !== undefined) {
      return;
    }

    tx.set(profileRef, { freeAuthCheckAvailable: true }, { merge: true });
  });
}


app.post('/send/update', verifyAuth, async (req, res) => {
  const { notificationType, metadata } = req.body;

  if (!notificationType) {
    return res.status(400).json({ success: false, message: 'Missing notificationType' });
  }

  try {
    const userRecord = await admin.auth().getUser(req.token.uid);
    const template = templateBuilder(notificationType, { firstName: userRecord.displayName, ...metadata });

    if (!template) {
      return res.status(400).json({ success: false, message: 'Unknown notificationType' });
    }

    await resendClient.emails.send({
      from: 'noreply@hexxo.store',
      to: userRecord.email,
      // The welcome email invites replies, so they can't go to noreply@.
      ...(notificationType === 'ACCOUNT_CREATED' && process.env.ADMIN_EMAIL && { replyTo: process.env.ADMIN_EMAIL }),
      subject: template.subject,
      html: template.html
    });

    if (notificationType === 'ACCOUNT_CREATED') {
      sendAdminNotification('NEW_SIGNUP', { firstName: userRecord.displayName, email: userRecord.email });

      // Isolated from the welcome-email try/catch above -- a credit-grant
      // failure shouldn't surface as a "failed to send email" error to a user
      // whose account (and welcome email) were actually fine.
      try {
        await grantFreeAuthCheckIfEligible(req.token.uid);
      } catch (error) {
        console.error(`Failed to grant free auth check to ${req.token.uid}:`, error);
      }
    }

    res.json({ success: true });
  } catch (error) {
    console.error('Error sending email:', error);
    res.status(500).json({ success: false, message: 'Failed to send email' });
  }
});

// Admin-only notification types a logged-in client is allowed to trigger
// directly (as opposed to NEW_SALE, which only ever fires server-side from
// the Stripe webhook -- an allow-list here stops a client from forging one).
const CLIENT_TRIGGERABLE_ADMIN_NOTIFICATIONS = ['AUTH_REQUEST_QUEUED'];

app.post('/send/admin-notify', verifyAuth, async (req, res) => {
  const { notificationType, metadata } = req.body;

  if (!CLIENT_TRIGGERABLE_ADMIN_NOTIFICATIONS.includes(notificationType)) {
    return res.status(400).json({ success: false, message: 'Unknown notificationType' });
  }

  await sendAdminNotification(notificationType, metadata || {});
  res.json({ success: true });
});

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Deliberately no verifyAuth -- the contact page has to work for logged-out
// visitors, unlike /send/update and /send/admin-notify above (both require
// a Firebase session). Not routed through sendAdminNotification() either:
// that helper is fire-and-forget and swallows errors, but this route needs
// to actually report success/failure back to the submitter.
app.post('/send/contact', async (req, res) => {
  const { name, email, subject, message, website } = req.body;

  // Honeypot -- a hidden field real visitors never see or fill in, but a
  // naive bot filling every field in the form will. Report success so it
  // doesn't learn to look elsewhere, just silently drop the message instead
  // of actually sending it.
  if (website) {
    return res.json({ success: true });
  }

  if (!name?.trim() || !email?.trim() || !subject?.trim() || !message?.trim()) {
    return res.status(400).json({ success: false, message: 'All fields are required.' });
  }
  if (!EMAIL_PATTERN.test(email.trim())) {
    return res.status(400).json({ success: false, message: 'Enter a valid email address.' });
  }
  if (!process.env.ADMIN_EMAIL) {
    console.warn('ADMIN_EMAIL not set, cannot send contact form submission');
    return res.status(500).json({ success: false, message: 'Contact form is temporarily unavailable.' });
  }

  try {
    const template = templateBuilder('CONTACT_FORM_SUBMISSION', {
      name: name.trim(),
      email: email.trim(),
      subject: subject.trim(),
      message: message.trim(),
    });

    await resendClient.emails.send({
      from: 'noreply@hexxo.store',
      to: process.env.ADMIN_EMAIL,
      replyTo: email.trim(),
      subject: template.subject,
      html: template.html,
    });

    return res.json({ success: true });
  } catch (error) {
    console.error('Error sending contact form email:', error);
    return res.status(500).json({ success: false, message: 'Failed to send message. Please try again.' });
  }
});

// ---- Upcoming brand onboarding ----
// One application per account: upcomingBrands/{uid}. The full EIN lives in
// brandApplicationsPrivate/{uid} instead, so admin list reads and the public
// carousel route (both read upcomingBrands) can never carry it by accident.

// Category shown on the brand's Upcoming Brands card. Must match the <select>
// in public/brandOnboarding/apply.html; "Other" is the catch-all so no brand
// is forced into a category that doesn't fit.
const BRAND_CATEGORIES = ['Apparel', 'Graphic Tees', 'Outerwear', 'Sneakers', 'Accessories', 'Jewelry', 'Headwear', 'Bags', 'Other'];
const BRAND_REAPPLY_COOLDOWN_BUSINESS_DAYS = 3;
const INSTAGRAM_HANDLE_PATTERN = /^[A-Za-z0-9._]{1,30}$/;

// Accepts a pasted profile link as well as a handle. Keep in sync with
// normalizeInstagram in public/js/pages/brandOnboarding/apply.js. A link with
// more path (a post, /p/abc) doesn't match, so it fails the handle check.
function normalizeInstagram(value) {
  const profileLink = value.match(/^(?:https?:\/\/)?(?:www\.|m\.)?instagram\.com\/([^/?#]+)\/?(?:[?#].*)?$/i);
  return (profileLink ? profileLink[1] : value).replace(/^@/, '');
}

// Returns { error } or { application, ein }. Repeats every check the form
// does, since anyone can send this request without using our form.
function parseBrandApplication(body = {}) {
  const text = (value) => (typeof value === 'string' ? value.trim() : '');
  const brandName = text(body.brandName);
  const category = text(body.category);
  const description = text(body.description);
  const instagram = normalizeInstagram(text(body.instagram));
  const website = text(body.website);
  const einDigits = text(body.ein).replace(/[\s-]/g, '');

  if (!brandName || brandName.length > 60) return { error: 'Brand name is required (60 characters max).' };
  if (!BRAND_CATEGORIES.includes(category)) return { error: 'Choose a category from the list.' };
  if (description.length < 20 || description.length > 1000) return { error: 'Description must be 20 to 1000 characters.' };
  if (!INSTAGRAM_HANDLE_PATTERN.test(instagram)) return { error: 'Enter your Instagram handle, like @yourbrand, or a link to your profile.' };

  let websiteUrl = null;
  if (website) {
    try {
      // "yourbrand.com" is what most people type, so assume https when no scheme is given
      const url = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`);
      if (!url.hostname.includes('.') || url.href.length > 200) throw new Error('bad url');
      websiteUrl = url.href;
    } catch {
      return { error: 'Enter a valid website address, like yourbrand.com.' };
    }
  }

  // Format check only -- it can't prove the EIN belongs to this brand.
  if (einDigits && !/^\d{9}$/.test(einDigits)) return { error: 'An EIN is 9 digits, like 12-3456789.' };

  return {
    application: { brandName, category, description, instagram, website: websiteUrl },
    ein: einDigits ? `${einDigits.slice(0, 2)}-${einDigits.slice(2)}` : null,
  };
}

// When a rejected applicant may apply again, or null if the cooldown doesn't apply.
function brandReapplyAt(application) {
  if (application.status !== 'rejected' || !application.rejectedAt) return null;
  return addBusinessDays(application.rejectedAt.toDate(), BRAND_REAPPLY_COOLDOWN_BUSINESS_DAYS);
}

// The caller's own application, or null. Picks fields explicitly so internal
// fields added later (reviewer ids, asset paths) don't leak out by default.
app.get('/api/brand-onboarding/me', verifyAuth, async (req, res) => {
  try {
    const [snap, profileSnap] = await Promise.all([
      db.collection('upcomingBrands').doc(req.token.uid).get(),
      db.collection('userProfiles').doc(req.token.uid).get(),
    ]);
    // Older accounts may still need to choose a username before applying.
    // Reported here so the page can ask before the owner fills in the form.
    const hasUsername = Boolean(profileSnap.data()?.username);
    if (!snap.exists) return res.json({ success: true, hasUsername, application: null });

    const data = snap.data();
    return res.json({
      success: true,
      hasUsername,
      application: {
        brandName: data.brandName,
        category: data.category,
        description: data.description,
        instagram: data.instagram,
        website: data.website,
        einLast4: data.einLast4,
        status: data.status,
        reviewerNotes: data.reviewerNotes,
        submittedAt: data.submittedAt?.toDate?.().getTime() || null,
        reapplyAt: brandReapplyAt(data)?.getTime() || null,
        // Lets the upload page show what's already uploaded (e.g. after an
        // admin asks for changes)
        assets: data.assets
          ? Object.fromEntries(Object.entries(data.assets).map(([kind, asset]) => [kind, asset.url]))
          : null,
      },
    });
  } catch (error) {
    console.error('Error loading brand application:', error);
    return res.status(500).json({ success: false, message: 'Could not load your application.' });
  }
});

// A published brand shows the "New" badge for its first 30 days.
const BRAND_NEW_BADGE_MS = 30 * 24 * 60 * 60 * 1000;

// Public card data for the homepage Upcoming Brands carousel and
// /shop/brands.html#upcoming. Published brands only; fields are picked
// explicitly so contactEmail, einLast4 and reviewer data never go out.
// An empty list is what hides the carousel on the frontend.
// Every homepage view calls this, and Firestore bills per document read, so
// results are cached in memory for a minute: about one query per minute
// instead of one per visitor. Concurrent requests share one in-flight query.
// shortcut: per-process cache, so an admin's change shows right away only on the
// instance that handled it; others lag up to 60s. Use a shared cache if we run several.
const UPCOMING_BRANDS_TTL_MS = 60 * 1000;
let upcomingBrandsCache = { brands: null, expiresAt: 0, pending: null };

async function loadUpcomingBrands() {
  const snap = await db.collection('upcomingBrands').where('status', '==', 'published').get();
  if (snap.empty) return [];

  // The handle saved at submit goes stale if the owner changes their
  // username, so cards use the current one (one batched read per cache
  // refresh, not per visitor) and fall back to the saved handle.
  const profiles = await db.getAll(...snap.docs.map((doc) => db.collection('userProfiles').doc(doc.id)));
  const currentHandles = new Map(profiles.map((profile) => [profile.id, profile.data()?.username]));
  const now = Date.now();

  // shortcut: sorted in memory to avoid a composite index; fine while
  // published brands number in the dozens.
  return snap.docs
    .map((doc) => ({ doc, publishedAt: doc.data().publishedAt?.toMillis?.() || 0 }))
    .sort((a, b) => b.publishedAt - a.publishedAt)
    .map(({ doc, publishedAt }) => {
      const data = doc.data();
      return {
        name: data.brandName,
        founderHandle: currentHandles.get(doc.id) || data.founderHandle,
        category: data.category,
        // The approved card image; null falls back to the card's wordmark
        image: data.assets?.card?.url || null,
        // Computed at load, so it can lag the 30-day mark by up to the cache TTL
        isNew: publishedAt > 0 && now - publishedAt < BRAND_NEW_BADGE_MS,
      };
    });
}

// Call after an admin changes which brands are live. Swapping in new objects,
// not just expiring the old ones, means a load that began before the change
// can't put the old list back.
function refreshUpcomingBrands() {
  upcomingBrandsCache = { brands: null, expiresAt: 0, pending: null };
  shopPages.brands = { html: null, expiresAt: 0, pending: null };
}

app.get('/api/upcoming-brands', async (req, res) => {
  // Cloudflare and browsers would keep showing a brand after it's unpublished
  res.set('Cache-Control', 'no-store');

  const cached = upcomingBrandsCache;
  if (cached.brands && Date.now() < cached.expiresAt) {
    return res.json({ success: true, brands: cached.brands });
  }

  try {
    cached.pending ||= loadUpcomingBrands();
    cached.brands = await cached.pending;
    cached.expiresAt = Date.now() + UPCOMING_BRANDS_TTL_MS;
    cached.pending = null;
    return res.json({ success: true, brands: cached.brands });
  } catch (error) {
    cached.pending = null;
    console.error('Error loading upcoming brands:', error);
    // Serve the last good list rather than hiding the carousel on a blip
    if (cached.brands) return res.json({ success: true, brands: cached.brands });
    return res.status(500).json({ success: false, message: 'Could not load upcoming brands.' });
  }
});

// Submit a new application, or reapply after a rejection once the cooldown
// has passed. The read-then-write runs in a transaction so a double submit
// can't create two applications or reapply twice.
app.post('/api/brand-onboarding', verifyAuth, async (req, res) => {
  const { error, application, ein } = parseBrandApplication(req.body);
  if (error) return res.status(400).json({ success: false, message: error });

  const uid = req.token.uid;
  const contactEmail = req.token.email;
  if (!contactEmail) {
    return res.status(400).json({ success: false, message: 'Your account needs an email address to apply.' });
  }

  try {
    // Handle and email come from the account, never the request body, so an
    // applicant can't put someone else's @handle on their brand card.
    const profileSnap = await db.collection('userProfiles').doc(uid).get();
    const founderHandle = profileSnap.data()?.username;
    if (!founderHandle) {
      return res.status(400).json({ success: false, message: 'Add a username to your profile before applying. It shows on your brand card.' });
    }

    const applicationRef = db.collection('upcomingBrands').doc(uid);
    const privateRef = db.collection('brandApplicationsPrivate').doc(uid);

    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(applicationRef);
      const existing = snap.exists ? snap.data() : null;

      // Still waiting for review = the owner is editing it in place
      const isEdit = existing?.status === 'pending_review';
      if (existing && existing.status !== 'rejected' && !isEdit) {
        return { conflict: 'Your application has already been reviewed, so it can\'t be changed.' };
      }

      const reapplyAt = existing && brandReapplyAt(existing);
      if (reapplyAt && Date.now() < reapplyAt.getTime()) {
        return { conflict: 'You can reapply after the waiting period.', reapplyAt: reapplyAt.getTime() };
      }

      const now = admin.firestore.FieldValue.serverTimestamp();
      // An edit isn't a new attempt
      const applicationCount = isEdit ? existing.applicationCount : (existing?.applicationCount || 0) + 1;

      // Full overwrite (no merge) so a reapply starts clean: the old
      // rejection notes and timestamps don't carry over. An edit keeps its
      // original submittedAt so it doesn't jump the admin's queue.
      tx.set(applicationRef, {
        ...application,
        founderHandle,
        contactEmail,
        einLast4: ein ? ein.slice(-4) : null,
        status: 'pending_review',
        applicationCount,
        reviewerNotes: null,
        createdAt: existing?.createdAt || now,
        submittedAt: isEdit ? existing.submittedAt : now,
        ...(isEdit && { updatedAt: now }),
      });

      if (ein) {
        tx.set(privateRef, { ein, updatedAt: now });
      } else {
        // A reapply without an EIN shouldn't leave the previous one behind
        tx.delete(privateRef);
      }

      return { applicationCount, isEdit };
    });

    if (result.conflict) {
      return res.status(409).json({ success: false, message: result.conflict, reapplyAt: result.reapplyAt || null });
    }

    // Fire-and-forget: sendAdminNotification never throws, and the
    // application is already saved whether or not the email goes out.
    sendAdminNotification('BRAND_APPLICATION_SUBMITTED', {
      ...application,
      founderHandle,
      contactEmail,
      hasEin: Boolean(ein),
      applicationCount: result.applicationCount,
      isUpdate: result.isEdit,
    });

    return res.status(result.isEdit ? 200 : 201).json({ success: true, status: 'pending_review', updated: result.isEdit });
  } catch (error) {
    console.error('Error submitting brand application:', error);
    return res.status(500).json({ success: false, message: 'Could not submit your application. Please try again.' });
  }
});

// Withdraw an application that hasn't been reviewed yet: deletes it and the
// private EIN record. With no application left, the owner can apply again
// right away (no cooldown, since they weren't rejected).
app.delete('/api/brand-onboarding', verifyAuth, async (req, res) => {
  const applicationRef = db.collection('upcomingBrands').doc(req.token.uid);
  const privateRef = db.collection('brandApplicationsPrivate').doc(req.token.uid);

  try {
    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(applicationRef);
      if (!snap.exists) return { notFound: true };
      if (snap.data().status !== 'pending_review') return { conflict: true };

      tx.delete(applicationRef);
      tx.delete(privateRef);
      return {};
    });

    if (result.notFound) return res.status(404).json({ success: false, message: 'You don\'t have an application to withdraw.' });
    if (result.conflict) return res.status(409).json({ success: false, message: 'Your application has already been reviewed, so it can\'t be withdrawn.' });
    return res.json({ success: true });
  } catch (error) {
    console.error('Error withdrawing brand application:', error);
    return res.status(500).json({ success: false, message: 'Could not withdraw your application. Please try again.' });
  }
});

// ---- Brand onboarding: owner image upload ----
// The browser uploads straight to Storage at upcomingBrands/{uid}/{kind}
// (fixed names, no extension, so a re-upload replaces the file instead of
// leaving an orphan). This is the bucket every other browser upload uses
// (seller.js, profile-media.js); the Admin SDK's default bucket from
// FIREBASE_CONFIG is a different one (.appspot.com, used for shipping labels).
const brandAssetsBucket = admin.storage().bucket('ecom-website-94d87');
const crypto = require('crypto');
const BRAND_ASSET_KINDS = ['card', 'logo', 'cover'];
const BRAND_ASSET_MAX_BYTES = 5 * 1024 * 1024;
const BRAND_ASSET_CONTENT_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

// Submitted images are frozen: each upload is copied to
// brandAssets/{uid}/{kind}-{version}, a path browsers can't write (Storage
// denies it by default), and the copy is what gets reviewed and published.
// Without this, the owner could overwrite upcomingBrands/{uid}/{kind} after
// review and either swap the approved image or break its URL.
const BRAND_FROZEN_PREFIX = 'brandAssets/';

function brandAssetUrl(path, token) {
  return `https://firebasestorage.googleapis.com/v0/b/${brandAssetsBucket.name}/o/${encodeURIComponent(path)}?alt=media&token=${token}`;
}

// Copies one upload to its frozen path and checks the COPY, so what's
// validated is exactly what's saved, even if the owner re-uploads mid-request.
// Returns { path, url } or { error }; a copy that fails the checks is deleted.
async function freezeBrandAsset(uid, kind, version) {
  const source = brandAssetsBucket.file(`upcomingBrands/${uid}/${kind}`);
  const frozen = brandAssetsBucket.file(`${BRAND_FROZEN_PREFIX}${uid}/${kind}-${version}`);

  try {
    await source.copy(frozen);
  } catch (error) {
    if (error.code === 404) return { error: `Upload your ${kind} image.` };
    throw error;
  }

  const [metadata] = await frozen.getMetadata();
  let problem = null;
  if (!BRAND_ASSET_CONTENT_TYPES.includes(metadata.contentType)) {
    problem = `Your ${kind} image must be a JPG, PNG, or WebP.`;
  } else if (Number(metadata.size) > BRAND_ASSET_MAX_BYTES) {
    problem = `Your ${kind} image is over 5 MB. Upload a smaller one.`;
  }
  if (problem) {
    await frozen.delete({ ignoreNotFound: true });
    return { error: problem };
  }

  // A fresh token, so the URL is the copy's own and unrelated to the upload's
  const token = crypto.randomUUID();
  await frozen.setMetadata({ metadata: { firebaseStorageDownloadTokens: token } });
  return { path: frozen.name, url: brandAssetUrl(frozen.name, token) };
}

// Best-effort cleanup; a leftover file costs a little storage, never correctness.
async function deleteBrandAssetFiles(paths) {
  await Promise.all(paths.map((path) => brandAssetsBucket.file(path).delete({ ignoreNotFound: true })
    .catch((error) => console.error(`Failed to delete brand asset ${path}:`, error))));
}

// Owner says "my images are uploaded". There's no body to validate: the
// server only ever looks in the caller's own folder.
app.post('/api/brand-onboarding/assets', verifyAuth, async (req, res) => {
  const uid = req.token.uid;
  const applicationRef = db.collection('upcomingBrands').doc(uid);

  try {
    // Early check so a wrong-status request gets a 409, not "upload your card image"
    const snap = await applicationRef.get();
    if (!snap.exists || snap.data().status !== 'approved_awaiting_assets') {
      return res.status(409).json({ success: false, message: 'Your application isn\'t waiting for images right now.' });
    }

    // Unique per request, not just per millisecond: a request that loses the
    // transaction below deletes its own copies, which must never be the
    // winner's files.
    const version = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
    const frozen = await Promise.allSettled(BRAND_ASSET_KINDS.map((kind) => freezeBrandAsset(uid, kind, version)));
    const newPaths = frozen.filter((r) => r.status === 'fulfilled' && r.value.path).map((r) => r.value.path);
    const failed = frozen.find((r) => r.status === 'rejected');
    const problem = frozen.find((r) => r.status === 'fulfilled' && r.value.error);
    if (failed || problem) {
      // All three or none: drop the copies that did succeed
      await deleteBrandAssetFiles(newPaths);
      if (failed) throw failed.reason;
      return res.status(400).json({ success: false, message: problem.value.error });
    }

    const assets = Object.fromEntries(BRAND_ASSET_KINDS.map((kind, i) => [kind, frozen[i].value]));

    // Re-checked in a transaction: all three images are saved together with
    // the status change, or none are.
    const result = await db.runTransaction(async (tx) => {
      const current = await tx.get(applicationRef);
      if (current.data()?.status !== 'approved_awaiting_assets') return { conflict: true };

      tx.update(applicationRef, {
        assets,
        status: 'assets_submitted',
        assetsSubmittedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      return { application: current.data() };
    });

    if (result.conflict) {
      await deleteBrandAssetFiles(newPaths);
      return res.status(409).json({ success: false, message: 'Your application isn\'t waiting for images right now.' });
    }

    // A resubmit (after an admin asks for changes) replaces the earlier frozen
    // copies, so remove them. Not awaited: the response doesn't depend on it.
    const previousPaths = Object.values(result.application.assets || {})
      .map((asset) => asset?.path)
      .filter((path) => path?.startsWith(BRAND_FROZEN_PREFIX) && !newPaths.includes(path));
    if (previousPaths.length) deleteBrandAssetFiles(previousPaths);

    sendAdminNotification('BRAND_ASSETS_SUBMITTED', {
      brandName: result.application.brandName,
      founderHandle: result.application.founderHandle,
    });

    return res.json({ success: true, status: 'assets_submitted' });
  } catch (error) {
    console.error('Error submitting brand images:', error);
    return res.status(500).json({ success: false, message: 'Could not submit your images. Please try again.' });
  }
});

// ---- Brand onboarding: admin review ----
const BRAND_STATUSES = ['pending_review', 'rejected', 'approved_awaiting_assets', 'assets_submitted', 'published', 'unpublished'];

// Reapply dates in emails are shown in Hexxo's own timezone (Texas), since
// the server may run in UTC and would otherwise show the wrong day near midnight.
function formatBrandEmailDate(date) {
  return date.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'America/Chicago' });
}

// Applications in one status, newest first. The full EIN isn't in these
// docs (it's in brandApplicationsPrivate), so whole docs are safe to return.
app.get('/api/admin/brand-applications', verifyAuth, async (req, res) => {
  if (req.token.admin !== true) {
    return res.status(403).json({ success: false, message: 'Admin only' });
  }

  const status = req.query.status || 'pending_review';
  if (!BRAND_STATUSES.includes(status)) {
    return res.status(400).json({ success: false, message: `status must be one of: ${BRAND_STATUSES.join(', ')}` });
  }

  try {
    const snap = await db.collection('upcomingBrands').where('status', '==', status).get();

    // shortcut: sorted in memory to avoid a composite index; fine at
    // dozens of applications, switch to orderBy + index if it reaches thousands.
    const items = snap.docs
      .map((doc) => {
        const data = doc.data();
        return {
          uid: doc.id,
          brandName: data.brandName,
          category: data.category,
          description: data.description,
          instagram: data.instagram,
          website: data.website,
          founderHandle: data.founderHandle,
          contactEmail: data.contactEmail,
          einLast4: data.einLast4,
          applicationCount: data.applicationCount,
          status: data.status,
          reviewerNotes: data.reviewerNotes,
          submittedAt: data.submittedAt?.toDate?.().getTime() || null,
          publishedAt: data.publishedAt?.toDate?.().getTime() || null,
          assets: data.assets
            ? Object.fromEntries(Object.entries(data.assets).map(([kind, asset]) => [kind, asset.url]))
            : null,
        };
      })
      .sort((a, b) => (b.submittedAt || 0) - (a.submittedAt || 0));

    return res.json({ success: true, items });
  } catch (error) {
    console.error('Error listing brand applications:', error);
    return res.status(500).json({ success: false, message: 'Could not load applications.' });
  }
});

// The full EIN, only when an admin explicitly asks for one application's.
// Kept out of the list route so it's never sent just by opening the page.
app.get('/api/admin/brand-applications/:uid/ein', verifyAuth, async (req, res) => {
  if (req.token.admin !== true) {
    return res.status(403).json({ success: false, message: 'Admin only' });
  }

  try {
    const snap = await db.collection('brandApplicationsPrivate').doc(req.params.uid).get();
    if (!snap.exists || !snap.data().ein) {
      return res.status(404).json({ success: false, message: 'No EIN on file for this application.' });
    }

    // Audit trail: who looked at whose tax ID, without logging the number itself
    console.info(`EIN viewed for brand application ${req.params.uid} by admin ${req.token.uid}`);
    return res.json({ success: true, ein: snap.data().ein });
  } catch (error) {
    console.error('Error loading EIN:', error);
    return res.status(500).json({ success: false, message: 'Could not load the EIN.' });
  }
});

// Approve or reject a pending application. The transaction re-checks the
// status, so two admins (or a double-click) can't both decide the same one.
app.post('/api/admin/brand-applications/:uid/decision', verifyAuth, async (req, res) => {
  if (req.token.admin !== true) {
    return res.status(403).json({ success: false, message: 'Admin only' });
  }

  const { decision } = req.body || {};
  const reviewerNotes = typeof req.body?.reviewerNotes === 'string' ? req.body.reviewerNotes.trim() : '';

  const action = getBrandAction(decision);
  if (!action) {
    return res.status(400).json({ success: false, message: 'Unknown decision.' });
  }
  // The owner sees these notes; a rejection or change request with no
  // reason gives them nothing to fix
  if (action.notesRequired && !reviewerNotes) {
    return res.status(400).json({ success: false, message: action.notesRequired });
  }
  if (reviewerNotes.length > 1000) {
    return res.status(400).json({ success: false, message: 'Notes must be 1000 characters or fewer.' });
  }

  const applicationRef = db.collection('upcomingBrands').doc(req.params.uid);

  try {
    // One timestamp for the doc and the email, so the reapply date the
    // owner is told matches the one GET /me computes from rejectedAt.
    const decidedAt = admin.firestore.Timestamp.now();

    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(applicationRef);
      if (!snap.exists) return { notFound: true };

      const application = snap.data();
      const plan = planBrandAction(application, decision, { reviewerNotes, decidedAt, adminUid: req.token.uid });
      if (plan.conflict) return { conflict: plan.conflict };

      tx.update(applicationRef, plan.update);
      return { application };
    });

    if (result.notFound) return res.status(404).json({ success: false, message: 'Application not found.' });
    if (result.conflict) return res.status(409).json({ success: false, message: result.conflict });

    refreshUpcomingBrands();

    // After the commit: an email failure can't undo the decision, but the
    // admin is told so they can follow up with the owner.
    // emailSent stays null for actions that don't email anyone (the toggles)
    const { application } = result;
    // The link opens whatever step the owner is on. createNotification never throws.
    if (action.notify) {
      await createNotification(req.params.uid, 'brand', action.notify.title, action.notify.message(application.brandName), '/brand-onboarding');
    }
    let emailSent = null;
    if (action.email) {
      emailSent = await sendUserEmail(application.contactEmail, action.email, {
        brandName: application.brandName,
        founderHandle: application.founderHandle,
        reviewerNotes,
        ...(decision === 'rejected' && {
          reapplyDate: formatBrandEmailDate(addBusinessDays(decidedAt.toDate(), BRAND_REAPPLY_COOLDOWN_BUSINESS_DAYS)),
        }),
      });
    }

    return res.json({ success: true, status: action.to, emailSent });
  } catch (error) {
    console.error('Error deciding brand application:', error);
    return res.status(500).json({ success: false, message: 'Could not save the decision. Please try again.' });
  }
});

app.get('/carriers', async (req, res) => {
  try {
    const request =  await fetch('https://ssapi.shipstation.com/carriers', {
      headers: {
        'Authorization': `Basic ${Buffer.from(`${shipStationKey}:${shipStationSecretKey}`).toString('base64')}`
      }
    })

   const data = await request.json();

   return res.json(data);

  } catch (error) {
    return res.status(500).json({success: false, message: error})
  }
})

app.post('/rates/compare', async (req, res) => {
  try {
   return res.json(await quoteRates(req.body));

  } catch (error) {
    console.error('Could not load shipping rates:', error.message);
    return res.status(500).json({success: false, message: 'Could not load shipping rates'})
  }
})

// Models (or, for brands with a curated list, a name -> photo table) for one
// brand, from the Firestore cache the seed script fills -- see
// services/catalogModels.js. Never calls KicksDB: its free plan is a hard cap of
// 1,000 requests a month, so browsing must not spend any. Returns
// { data: [{ name, image }] }; an empty array just means nothing is cached for
// that brand yet. Behind verifyAuth like the other authenticated-flow routes.
const brandModelsRoute = (label, kind) => async (req, res) => {
  const { brand } = req.query;

  if (typeof brand !== 'string' || !brand.trim() || brand.length > 60) {
    return res.status(400).json({ success: false, message: "Missing or invalid brand" });
  }

  try {
    const data = await readCachedModels(kind, brand.trim());
    return res.json({ success: true, data });
  } catch (error) {
    console.error(`${label} model lookup failed:`, error.message);
    return res.status(500).json({ success: false, message: `${label} model lookup failed` });
  }
};

app.get('/api/bag-models', verifyAuth, brandModelsRoute('Bag', 'bags'));
app.get('/api/sneaker-models', verifyAuth, brandModelsRoute('Sneaker', 'sneakers'));
app.get('/api/luxury-shoe-models', verifyAuth, brandModelsRoute('Luxury shoe', 'luxury-shoes'));
app.get('/api/apparel-models', verifyAuth, brandModelsRoute('Apparel', 'apparel'));

// routes
// home route
app.get("/", (req, res) => {
  res.sendFile(path.join(staticPth, "index.html"));
});
// Shop pages are sent with their first listings already in the HTML. Each query
// matches the one the page's own script runs, so the grid doesn't change when
// that script redraws it.
const SHOP_PAGE_LISTINGS = {
  shop: (listings) => listings.orderBy("createdAt", "desc"),
  mens: (listings) => listings.where("categoryMeta", "==", "men"),
  women: (listings) => listings.where("categoryMeta", "==", "women"),
  accessories: (listings) => listings.where("category", "==", "accessories"),
  collectibles: (listings) => listings.where("category", "==", "collectibles"),
};
const SHOP_PAGE_FILTERS = ["category", "brand", "maxPrice", "onSale", "sort"];
const SHOP_PAGE_TTL_MS = 5 * 60 * 1000;
const shopPages = {};

const listingData = (doc) => ({ ...doc.data(), id: doc.id, authenticationEligible: isAuthenticationEligible(doc.data()) });
const shopCardData = (snapshot) => snapshot.docs
  .map(listingData)
  .filter((listing) => canPurchase(listing));

async function loadShopPage(page, templatePath) {
  const active = db.collection("listings").where("status", "==", "active");
  const file = fs.promises.readFile(templatePath, "utf8");
  if (page === "brands") {
    const [template, snapshot, published] = await Promise.all([
      file, active.select("brand").get(), loadUpcomingBrands(),
    ]);
    return renderBrands(template, snapshot.docs.map(doc => doc.get("brand")), published);
  }
  if (page === "releases") {
    // Same two reads as releases.js: the drops, and the first page of new arrivals.
    const [template, releases, newest] = await Promise.all([
      file,
      active.where("listingType", "==", "release").limit(48).get(),
      SHOP_PAGE_LISTINGS.shop(active).limit(48).get(),
    ]);
    return renderReleases(template, releases.docs.map(listingData), shopCardData(newest), newest.size === 48);
  }
  const [template, snapshot] = await Promise.all([
    file,
    SHOP_PAGE_LISTINGS[page](active).limit(48).get(),
  ]);
  return renderShopPage(template, shopCardData(snapshot));
}

function shopPage(page) {
  const templatePath = path.join(staticPth, `shop/${page}.html`);
  const catalog = page === "brands" || page === "releases";
  shopPages[page] = { html: null, expiresAt: 0, pending: null };

  return async (req, res) => {
    // Without this, Cloudflare keeps the page for up to 2 hours
    if (page === "brands") res.set("Cache-Control", "no-cache");
    // Looked up per request: refreshUpcomingBrands() replaces the brands entry
    const cached = shopPages[page];
    // Filtered links show other listings, which the page's script loads.
    if (!catalog && SHOP_PAGE_FILTERS.some((name) => name in req.query)) return res.sendFile(templatePath);

    if (Date.now() >= cached.expiresAt) {
      // Fall back to the client instead of showing expired drops or unpublished labels.
      if (catalog) cached.html = null;
      cached.pending ??= loadShopPage(page, templatePath)
        .then((html) => {
          cached.html = html;
          cached.expiresAt = Date.now() + (page === "brands" ? UPCOMING_BRANDS_TTL_MS : SHOP_PAGE_TTL_MS);
        })
        .catch((error) => {
          console.error(`Shop page ${page} failed:`, error.message);
          cached.expiresAt = Date.now() + 60 * 1000;
        })
        .finally(() => { cached.pending = null; });
      // A slow database shouldn't hold up the page: it can load its own listings.
      await withTimeout(cached.pending, 1500, "Shop page").catch(() => {});
    }
    if (!cached.html) return res.sendFile(templatePath);
    res.type("html").send(cached.html);
  };
}

// mens page route
app.get("/mens", shopPage("mens"));

// women page route
app.get("/women", shopPage("women"));

// accessories page route
app.get("/accessories", shopPage("accessories"));

// collectibles page route
app.get("/collectibles", shopPage("collectibles"));

app.get("/help", (req, res) => {
  res.redirect(301, "/contact");
});

app.get("/contact", (req, res) => {
  res.sendFile(path.join(staticPth, "static/contact.html"));
});

// terms of service route
app.get("/terms", (req, res) => {
  res.sendFile(path.join(staticPth, "static/terms.html"));
});

// privacy policy route
app.get("/privacy", (req, res) => {
  res.sendFile(path.join(staticPth, "static/privacy.html"));
});

//login route
app.get("/login", (req, res) => {
  res.sendFile(path.join(staticPth, 'auth/login.html'));
});

// forgot password route
app.get("/forgot-password", (req, res) => {
  res.sendFile(path.join(staticPth, "auth/forgot.html"));
});

//profile route
app.get("/profile", (req, res) => {
  res.sendFile(path.join(staticPth, "account/profile.html"));
});
//signup route
app.get("/signup", (req, res) => {
  res.sendFile(path.join(staticPth, "auth/signup.html"));
});
//qr code interstitial route
app.get("/qrInit", (req, res) => {
  res.sendFile(path.join(staticPth, "auth/qrInit.html"));
});
//list product route
app.get("/list-product", (req, res) => {
  res.sendFile(path.join(staticPth, "list-product.html"));
});
// trade request route
app.get("/trade-request", (req, res) => {
  res.sendFile(path.join(staticPth, "trade/trade-request.html"));
});
// view trade request route
app.get("/view-trade-request", (req, res) => {
  res.sendFile(path.join(staticPth, "viewTradeRequest.html"));
});

app.get("/trade", (req, res) => {
  res.sendFile(path.join(staticPth, "trade/trade.html"))
})
// sell to us route
app.get("/sell-to-us", (req, res) => {
  res.sendFile(path.join(staticPth, "sell-to-us/sell-to-us.html"));
});
// releases route
app.get("/releases", shopPage("releases"));
// shop landing route
app.get("/shop", shopPage("shop"));
// brands route
app.get("/brands", shopPage("brands"));
// how it works route
app.get("/how-it-works", (req, res) => {
  res.sendFile(path.join(staticPth, "static/howItWorks.html"));
});
// about route
app.get("/about", (req, res) => {
  res.sendFile(path.join(staticPth, "static/about.html"));
});

app.get("/brand-onboarding", (req, res) => {
  res.sendFile(path.join(staticPth, "brandOnboarding/apply.html"));
});

// Public aggregate counts for the About page KPI band. Cached in memory so
// page views don't each cost Firestore reads; the in-flight promise is shared
// so a burst of requests after expiry triggers one refresh, not many.
// shortcut: select() reads every user/active-listing doc on each refresh
// (firestore 5.x has no count()); upgrade firebase-admin to >=11.4 for
// count() aggregations, or keep a counters doc, once these collections grow.
const ABOUT_STATS_TTL_MS = 60 * 60 * 1000;
// The SDK lets a RunQuery hang up to 300s (600s with retries); cap it so a
// stalled Firestore fails fast instead of holding every About-page request.
const ABOUT_STATS_TIMEOUT_MS = 10 * 1000;
// After a failure, wait before re-reading both collections again so an
// outage doesn't turn every page view into fresh full-collection reads.
const ABOUT_STATS_RETRY_MS = 60 * 1000;
let aboutStatsCache = { data: null, expiresAt: 0, pending: null };

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function loadAboutStats() {
  const [users, listings] = await Promise.all([
    db.collection("userProfiles").select().get(),
    db.collection("listings").where("status", "==", "active").select("brand").get(),
  ]);
  const brands = new Set(
    listings.docs
      .map((doc) => String(doc.get("brand") || "").trim().toLowerCase())
      .filter(Boolean)
  );
  return { users: users.size, listings: listings.size, brands: brands.size };
}

const sendAboutStats = (res) =>
  aboutStatsCache.data
    ? res.json(aboutStatsCache.data)
    : res.status(503).json({ success: false, message: "Stats unavailable" });

app.get("/api/about-stats", async (req, res) => {
  // Fresh data, or a recent failure still inside its retry window.
  if (Date.now() < aboutStatsCache.expiresAt) return sendAboutStats(res);

  try {
    if (!aboutStatsCache.pending) {
      aboutStatsCache.pending = withTimeout(loadAboutStats(), ABOUT_STATS_TIMEOUT_MS);
    }
    const data = await aboutStatsCache.pending;
    aboutStatsCache = { data, expiresAt: Date.now() + ABOUT_STATS_TTL_MS, pending: null };
  } catch (error) {
    // Every request awaiting this refresh lands here; only log/back off once.
    if (aboutStatsCache.pending) {
      console.error("About stats failed:", error.message);
      aboutStatsCache = {
        data: aboutStatsCache.data, // serve the last good numbers meanwhile
        expiresAt: Date.now() + ABOUT_STATS_RETRY_MS,
        pending: null,
      };
    }
  }
  sendAboutStats(res);
});

// authentication route
app.get("/authenticate", (req, res) => {
  res.sendFile(path.join(staticPth, "authenticator/authenticate.html"));
});
// authentication results route
app.get("/authenticate/results", (req, res) => {
  res.sendFile(path.join(staticPth, "authenticator/authenticate-results.html"));
});
// authentication reviewer route -- first admin surface in the app; access
// is gated client-side by checking the admin custom claim (UX only, see
// authentication-review.js) and server-side by the PUT route's isAdmin check
app.get("/admin/authentication-review", (req, res) => {
  res.sendFile(path.join(staticPth, "admin/authentication-review.html"));
});

// Same UX-only client-side gate pattern as authentication-review above.
// Real enforcement is GET /api/admin/delivery-confirmations' and
// POST /api/orders/:id/delivery-confirmation/approve's isAdmin checks.
app.get("/admin/delivery-confirmation-review", (req, res) => {
  res.sendFile(path.join(staticPth, "admin/delivery-confirmation-review.html"));
});

// Same UX-only client-side gate pattern as authentication-review above.
// Real enforcement is GET /api/admin/order-authentications' and
// POST /api/admin/order-authentications/:orderId/decision's isAdmin checks.
app.get("/admin/order-authentication-review", (req, res) => {
  res.sendFile(path.join(staticPth, "admin/order-authentication-review.html"));
});

// Same UX-only client-side gate pattern as authentication-review above.
// Real enforcement is the admin check on every /api/admin/brand-applications route.
app.get("/admin/brand-review", (req, res) => {
  res.sendFile(path.join(staticPth, "admin/brand-review.html"));
});

// login route
app.get("/login", (req, res) => {
  res.sendFile(path.join(staticPth, "login.html"));
});

// seller route
app.get("/seller", (req, res) => {
  if (zeroFeeSnapshot.scheduledFor) res.set("X-Seller-Promo-Start", zeroFeeSnapshot.scheduledFor);
  res.sendFile(path.join(staticPth, "seller/seller.html"));
});


// get the upload link
app.get("/s3url", (req, res) => {
  generateUrl().then((url) => res.json(url));
});


app.post("/delete-product", (req, res) => {
  let { id } = req.body;

  db.collection("products")
    .doc(id)
    .delete()
    .then((data) => {
      res.json("success");
    })
    .catch((err) => {
      res.json("err");
    });
});

app.post("/orders", verifyAuth, async (req, res) => {
  const data = req.body;

  try {
    if(data.items.length > 0) {

      const orderData = {
        buyerId: req.token.uid,
        status: "captured",
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        paymentMethod: data.paymentMethod,
        paymentIntentId: data.paymentIntentId,
        shippingAddress: {
          firstName: data.firstName,
          lastName: data.lastName,
          address1: data.address1,
          address2: data.address2,
          city: data.city,
          state: data.state,
          postalCode: data.postalCode,
          country: data.country,
          phone: data.phone
        },
        items: data.items,
        orderSource: data.orderSource
      };

      const docRef = await db.collection("orders").add(orderData);
      return res.status(200).json({success: true, message: `Document written with ID: , ${docRef.id}` })
    } else {
      return res.status(400).json({success: false, message: "Order is empty!"});
    }
  
  } catch (error) {
    return res.status(500).json({success: false, message: error.message})
  }

})

// The PaymentIntent (and its shipping_from metadata) is created on checkout
// page load, before the buyer has a chance to use the "Edit" link on their
// shipping address -- buildOrderDataFromPaymentIntent later reads
// shippingAddress straight off that metadata, so an edit that only lives in
// the page's local state would never actually reach the order. This patches
// just that one metadata key on the same PaymentIntent (order-only change,
// nothing written back to the buyer's saved profile).
app.post("/orders/update-shipping", verifyAuth, async (req, res) => {
  const { paymentIntentId, shippingFrom } = req.body;

  if (!paymentIntentId || !shippingFrom) {
    return res.status(400).json({ success: false, message: "Missing paymentIntentId or shippingFrom" });
  }

  try {
    const paymentData = await stripe.paymentIntents.retrieve(paymentIntentId);

    if (paymentData.metadata.buyer_id !== req.token.uid) {
      return res.status(403).json({ success: false, message: "Not authorized for this payment intent" });
    }

    await stripe.paymentIntents.update(paymentIntentId, {
      metadata: { shipping_from: shippingFrom }
    });

    return res.status(200).json({ success: true });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Writes the order doc as fulfillmentStatus:"pending" at the moment the buyer
// clicks "Pay now" (checkout.js's handleSubmit), not when the checkout page
// merely loads -- the PaymentIntent itself is created on page load, so tying
// order creation to that would leave a pending order behind for every
// abandoned/reloaded checkout. The webhook below then flips this same doc to
// "processing" once payment actually captures, instead of creating a new one.
app.post("/orders/init", verifyAuth, async (req, res) => {
  const { paymentIntentId } = req.body;

  try {
    const paymentData = await stripe.paymentIntents.retrieve(paymentIntentId);

    // Authentication payments never create an `orders` doc -- see the
    // item_type branch in handlePaymentIntentSucceeded for why.
    if (paymentData.metadata.item_type === 'authentication') {
      return res.status(200).json({ success: true, skipped: true });
    }

    if (paymentData.metadata.buyer_id !== req.token.uid) {
      return res.status(403).json({ success: false, message: "Not authorized for this payment intent" });
    }

    const existingOrder = await db.collection('orders').where('id', '==', paymentIntentId).limit(1).get();
    if (!existingOrder.empty) {
      return res.status(200).json({ success: true, message: "Order already initialized" });
    }

    const data = buildOrderDataFromPaymentIntent(paymentData);

    await db.collection('orders').add({
      ...data,
      status: paymentData.status,
      fulfillmentStatus: 'pending'
    });

    await createNotification(
      data.buyerId,
      "purchase",
      "Order Confirmed",
      `Your order for ${data.item?.name || "an item"} has been placed.`,
      "/profile?tab=purchases"
    );

    return res.status(200).json({ success: true });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Product pages live at /shop/product.html?id=, which is where their script
// looks for the id.
app.get("/products/:id", (req, res) => {
  res.redirect(301, `/shop/product.html?id=${encodeURIComponent(req.params.id)}`);
});

// Every live listing, for search engines: shop cards aren't links they can
// follow. Cached like /api/about-stats, for the same reasons.
// shortcut: one file holds 50,000 URLs; split it before listings reach that.
const PRODUCT_SITEMAP_TTL_MS = 60 * 60 * 1000;
const productSitemap = { xml: null, expiresAt: 0, pending: null };

async function loadProductSitemap() {
  const listings = await db.collection("listings")
    .where("status", "==", "active")
    .select("createdAt", "lastUpdated", "status", "quantity", "reservedQuantity", "totalSales", "listingType", "releaseDate")
    .get();
  return renderProductSitemap(listings.docs.filter(doc => canPurchase(doc.data())).map((doc) => ({
    id: doc.id,
    updatedAt: (doc.get("lastUpdated") || doc.get("createdAt"))?.toDate?.()
  })));
}

function refreshProductSitemap() {
  if (!productSitemap.pending) {
    productSitemap.pending = withTimeout(loadProductSitemap(), 10 * 1000, "Product sitemap")
      .then((xml) => {
        productSitemap.xml = xml;
        productSitemap.expiresAt = Date.now() + PRODUCT_SITEMAP_TTL_MS;
      })
      .catch((error) => {
        console.error("Product sitemap failed:", error.message);
        productSitemap.expiresAt = Date.now() + 60 * 1000;
      })
      .finally(() => { productSitemap.pending = null; });
  }
  return productSitemap.pending;
}

for (const channel of ["hexxo", "marketplace"]) {
  app.get(`/feeds/google/${channel}.xml`, merchantFeed(db, channel, MARKETPLACE_FEE_RATE, withTimeout));
}

app.get("/sitemap-products.xml", async (req, res) => {
  if (Date.now() >= productSitemap.expiresAt) await refreshProductSitemap();
  if (!productSitemap.xml) return res.status(503).send("Sitemap unavailable");
  res.type("application/xml").send(productSitemap.xml);
});

app.get("/search/:key", (req, res) => {
  res.sendFile(path.join(staticPth, "search.html"));
});

app.get("/cart", (req, res) => {
  res.sendFile(path.join(staticPth, "cart.html"));
});

app.get("/api/cart", verifyAuth, async (req, res) => {
  const uid = req.token.uid;
  console.log("uid:", uid)

  try {
    const snapshot = await db.collection('carts').doc(uid).collection('items').get();

    if (snapshot.empty) {
      console.log("No matching documents");
      return res.json([]);
    }

    const cartItems = snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    }))

    return res.json(cartItems);

  } catch (err) {
    return res.status(500).json({status:"Interal server error", error: err.message })
  }



})


app.get("/api/profile/reviews", verifyAuth, async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  try {
    const result = await getProfileReviews(db, req.token.uid, () => res.destroyed);
    if (res.destroyed) return;
    return res.json(result);
  } catch (error) {
    if (res.destroyed) return;
    console.error("Failed to load buyer reviews", error);
    return res.status(500).json({ message: "Unable to load buyer reviews" });
  }
});

// The same list for the public seller page: name, photo, stars, comment and
// date only. Never the buyer's id, order or delivery photos.
app.get("/api/sellers/:id/reviews", async (req, res) => {
  if (!/^[\w-]{1,128}$/.test(req.params.id)) return res.status(404).json({ message: "Seller not found" });
  try {
    return res.json(await getPublicReviews(db, req.params.id));
  } catch (error) {
    console.error("Failed to load public reviews", error.message);
    return res.status(500).json({ message: "Unable to load reviews" });
  }
});

// Public seller-profile data for product pages/seller profile pages. Same
// reasoning as sales-history below: userProfiles docs carry stripeCustomerId
// and shipping (home address/phone), and Security Rules can only grant/deny
// the whole document, not individual fields. A Firestore rule permissive
// enough for an anonymous shopper to read username/profileImage/isVerifiedSeller
// would also expose those private fields to them. Routing through the admin
// SDK here hands back only the fields a storefront view actually needs.
app.get("/api/sellers/:id/public-profile", async (req, res) => {
  try {
    const docSnap = await db.collection("userProfiles").doc(req.params.id).get();

    if (!docSnap.exists) {
      return res.status(404).json({});
    }

    const profile = docSnap.data();

    return res.json({
      username: profile.username || "",
      profileImage: profile.profileImage || "",
      // The banner the seller set on their account page, shown on their public
      // profile. Seller-writable, and the page calls .replace() on it, so only
      // a string gets through -- anything else would break the whole page.
      backgroundImage: typeof profile.backgroundImage === "string" ? profile.backgroundImage : "",
      bio: typeof profile.bio === "string" ? profile.bio.trim() : "",
      // Two distinct badges: Verified Seller (badge-verified-solid-shield.svg)
      // reflects identity verification at signup; Trusted Seller (shield-logo.svg)
      // is earned via a track record and is derived from cleanSalesCount, which
      // only advances through approveDeliveryAndReleasePayout -- never for a
      // refunded or upheld-dispute order.
      isVerifiedSeller: !!(profile.emailVerified && profile.phoneVerified),
      isTrustedSeller: (profile.cleanSalesCount || 0) >= 5,
      ratings: profile.ratings || {},
      stats: profile.stats || {},
      websiteLinks: profile.websiteLinks || [],
      salesCount: profile.salesCount || 0,
    });
  } catch (error) {
    return res.status(500).json({ error: "Internal server error" });
  }
});

// Public price-history data for the product page chart. No verifyAuth — this is
// storefront data any shopper can see. Kept out of Firestore rules on purpose:
// `orders` docs carry buyerId/buyerEmail/shippingAddress, and Security Rules can
// only grant/deny a whole document, not individual fields. Routing through the
// admin SDK here lets us hand back just { createdAt, price } per sale.
app.get("/api/products/:id/sales-history", async (req, res) => {
  try {
    const listingSnap = await db.collection("listings").doc(req.params.id).get();

    if (!listingSnap.exists) {
      return res.status(404).json({ error: "Product not found" });
    }

    const { productName, brand } = listingSnap.data();

    // Firestore returns only this product's orders instead of every order.
    // Two equality filters run on Firestore's automatic indexes, no setup needed.
    const snapshot = await db.collection("orders")
      .where("item.name", "==", productName)
      .where("item.brand", "==", brand)
      .get();

    // shortcut: the date range is applied here, not in the query, so it still reads all of this product's sales; move it into the query (needs a composite index on item.name, item.brand, createdAt) if one product ever has thousands of sales.
    const { startDate, endDate } = req.query;
    const hasRange = startDate && endDate;

    // Market price: the item's normal price (no tax, fees or promo) on finished live sales,
    // oldest first. Older orders lack originalPrice, so it's backed out of the total.
    const sales = snapshot.docs
      .map((doc) => doc.data())
      .filter((data) => CAPTURED.has(data.fulfillmentStatus) && data.livemode !== false)
      .filter((data) => !hasRange || (data.createdAt >= Number(startDate) && data.createdAt <= Number(endDate)))
      .map((data) => ({ createdAt: data.createdAt, price: Number(data.item?.originalPrice) || itemValueCents(data) / 100 }))
      .sort((a, b) => a.createdAt - b.createdAt);

    return res.json(sales);
  } catch (err) {
    return res.status(500).json({ error: "Internal server error" });
  }
});

// Same reasoning as /sales-history above: rather than open a public Firestore
// rule on `offers` (whose current fields look harmless but aren't guaranteed
// to stay that way), compute the summary server-side and hand back just two
// numbers.
//
// Note: offerAmount is whatever's currently on the table for a still-"active"
// thread, so a seller's counter-down shows up here as if it were a buyer ask.
// That was true of this route's original design; flagging it now that offer
// creation actually populates it, in case the highest/lowest semantics need
// to change (e.g. only count amounts whose last history entry was `by: "buyer"`).
app.get("/api/products/:id/offer-summary", async (req, res) => {
  try {
    // Filtering on productId alone (no status filter in the query itself)
    // avoids needing a composite index -- status is checked in memory instead,
    // same trick as the date-range filtering above.
    const offersSnap = await db.collection("offers").where("productId", "==", req.params.id).get();

    const activeAmounts = offersSnap.docs
      .map((doc) => doc.data())
      .filter((data) => data.status === "active")
      .map((data) => data.offerAmount);

    return res.json({
      highest: activeAmounts.length ? Math.max(...activeAmounts) : 0,
      lowest: activeAmounts.length ? Math.min(...activeAmounts) : 0,
    });
  } catch (err) {
    return res.status(500).json({ error: "Internal server error" });
  }
});

// Buyer submits an offer on a listing. Counters/accepts/rejects below all
// update this same doc (status stays "active" through a whole negotiation,
// only offerAmount/turn change) instead of creating new offer docs -- that
// keeps a single thread per buyer per listing and keeps offer-summary above
// showing the live number, not a stale first-ask.
app.post("/api/products/:id/offer", verifyAuth, async (req, res) => {
  try {
    const amount = Number(req.body.offerAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ success: false, message: "Enter a valid offer amount" });
    }

    const listingSnap = await db.collection("listings").doc(req.params.id).get();
    if (!listingSnap.exists) {
      return res.status(404).json({ success: false, message: "Listing not found" });
    }

    const listing = listingSnap.data();
    const sellerId = listing.userId;

    if (sellerId === req.token.uid) {
      return res.status(400).json({ success: false, message: "You can't make an offer on your own listing" });
    }
    if (!isReleaseLive(listing)) return res.status(403).json({ success: false, message: NOT_RELEASED_MESSAGE });
    if (!canPurchase(listing)) return res.status(409).json({message: 'Item unavailable'});

    // One offer doc per (listing, buyer) pair, at a deterministic ID, rather
    // than a fresh auto-id per submission. That lets a resolved negotiation
    // be restarted in place (see history below) instead of accumulating
    // orphaned docs, and lets the transaction below check-and-set atomically
    // -- a plain read-then-.add() would let two rapid submits both pass the
    // "no active offer yet" check before either write lands.
    const offerRef = db.collection("offers").doc(`${req.params.id}_${req.token.uid}`);

    try {
      await db.runTransaction(async (tx) => {
        const existing = await tx.get(offerRef);
        if (existing.exists && existing.data().status === "active") {
          throw new Error("DUPLICATE_ACTIVE_OFFER");
        }

        tx.set(offerRef, {
          productId: req.params.id,
          buyerId: req.token.uid,
          sellerId,
          offerAmount: amount,
          status: "active",
          turn: "seller",
          history: [{ by: "buyer", action: "offer", amount, at: Date.now() }],
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      });
    } catch (error) {
      if (error.message === "DUPLICATE_ACTIVE_OFFER") {
        return res.status(409).json({ success: false, message: "You already have an active offer on this item" });
      }
      throw error;
    }

    await createNotification(
      sellerId,
      "offer",
      "New offer received",
      `You received a $${amount} offer on ${listing.productName || "your listing"}.`,
      `/sellerProfile/offers?id=${sellerId}`
    );

    return res.status(200).json({ success: true, offerId: offerRef.id });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// The logged-in buyer's own offer thread on this listing (if any) -- not
// filtered to "active" so an accepted/rejected outcome still shows up here;
// otherwise the buyer's status panel would go blank the instant the seller
// responds instead of showing the outcome.
app.get("/api/products/:id/offers/mine", verifyAuth, async (req, res) => {
  try {
    const docSnap = await db.collection("offers").doc(`${req.params.id}_${req.token.uid}`).get();
    if (!docSnap.exists) return res.json({ offer: null });

    return res.json({ offer: { id: docSnap.id, ...docSnap.data() } });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Seller-only: every active offer on their own listing.
app.get("/api/products/:id/offers", verifyAuth, async (req, res) => {
  try {
    const listingSnap = await db.collection("listings").doc(req.params.id).get();
    if (!listingSnap.exists) {
      return res.status(404).json({ success: false, message: "Listing not found" });
    }

    if (listingSnap.data().userId !== req.token.uid) {
      return res.status(403).json({ success: false, message: "Not authorized" });
    }

    const snap = await db.collection("offers").where("productId", "==", req.params.id).get();

    const offers = snap.docs
      .map((doc) => ({ id: doc.id, ...doc.data() }))
      .filter((data) => data.status === "active");

    return res.json({ offers });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Accept/reject/counter an offer. Whichever side's `turn` it is may act;
// counter-offers update the same doc (offerAmount + flipped turn) so the
// negotiation stays a single back-and-forth thread rather than branching
// into new docs.
app.post("/api/offers/:offerId/respond", verifyAuth, async (req, res) => {
  try {
    const { action, counterAmount } = req.body;
    if (!["accept", "reject", "counter"].includes(action)) {
      return res.status(400).json({ success: false, message: "Invalid action" });
    }

    const offerRef = db.collection("offers").doc(req.params.offerId);
    const offerSnap = await offerRef.get();
    if (!offerSnap.exists) {
      return res.status(404).json({ success: false, message: "Offer not found" });
    }

    const offer = offerSnap.data();
    const uid = req.token.uid;
    const role = uid === offer.buyerId ? "buyer" : uid === offer.sellerId ? "seller" : null;

    if (!role) {
      return res.status(403).json({ success: false, message: "Not authorized" });
    }
    if (offer.status !== "active") {
      return res.status(400).json({ success: false, message: "This offer is no longer active" });
    }
    if (offer.turn !== role) {
      return res.status(403).json({ success: false, message: "It's not your turn to respond to this offer" });
    }

    const otherRole = role === "buyer" ? "seller" : "buyer";
    const otherUid = otherRole === "buyer" ? offer.buyerId : offer.sellerId;

    let update;
    let notifArgs;

    if (action === "accept") {
      update = {
        status: "accepted",
        respondedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        history: [...offer.history, { by: role, action: "accept", amount: offer.offerAmount, at: Date.now() }],
      };
      notifArgs = ["Offer accepted", `Your offer of $${offer.offerAmount} was accepted.`];
    } else if (action === "reject") {
      update = {
        status: "rejected",
        respondedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        history: [...offer.history, { by: role, action: "reject", amount: offer.offerAmount, at: Date.now() }],
      };
      notifArgs = ["Offer declined", `Your offer of $${offer.offerAmount} was declined.`];
    } else {
      const amount = Number(counterAmount);
      if (!Number.isFinite(amount) || amount <= 0) {
        return res.status(400).json({ success: false, message: "Enter a valid counter amount" });
      }

      update = {
        offerAmount: amount,
        turn: otherRole,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        history: [...offer.history, { by: role, action: "counter", amount, at: Date.now() }],
      };
      notifArgs = ["Counter offer received", `Countered with $${amount} on your offer.`];
    }

    await offerRef.update(update);
    await createNotification(otherUid, "offer", notifArgs[0], notifArgs[1], `/sellerProfile/offers?id=${offer.sellerId}`);

    return res.status(200).json({ success: true });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Favoriting/unfavoriting used to be two direct client-side Firestore writes
// (favorites/{uid}/items/{listingId} + an increment on listings/{id}) batched
// together for atomicity. Firestore rules correctly only let a listing's
// owner write to that listing doc, so as soon as the counter update was
// added to the batch, favoriting someone else's listing (the normal case)
// got rejected wholesale -- including the favorite record itself, since a
// batch is all-or-nothing. Moved server-side so it runs with admin
// privileges instead of needing a client-writable counter field.
app.post("/favorites/:listingId", verifyAuth, async (req, res) => {
  try {
    const userId = req.token.uid;
    const listingId = req.params.listingId;

    const listingRef = db.collection("listings").doc(listingId);
    const favoriteRef = db.collection("favorites").doc(userId).collection("items").doc(listingId);

    await db.runTransaction(async (tx) => {
      const [listingSnap, favoriteSnap] = await Promise.all([tx.get(listingRef), tx.get(favoriteRef)]);

      if (!listingSnap.exists) {
        throw new Error("LISTING_NOT_FOUND");
      }
      if (favoriteSnap.exists) {
        // Already favorited -- nothing to do, not an error (e.g. a retried request).
        return;
      }

      const listing = listingSnap.data();
      tx.set(favoriteRef, {
        listingId,
        productName: listing.productName || "",
        listingPrice: listing.listingPrice || 0,
        brand: listing.brand || "",
        category: listing.category || "",
        images: listing.images || [],
        addedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      tx.update(listingRef, { favoritesCount: admin.firestore.FieldValue.increment(1) });
    });

    return res.status(200).json({ success: true });
  } catch (error) {
    if (error.message === "LISTING_NOT_FOUND") {
      return res.status(404).json({ success: false, message: "Listing not found" });
    }
    return res.status(500).json({ success: false, message: error.message });
  }
});

app.delete("/favorites/:listingId", verifyAuth, async (req, res) => {
  try {
    const userId = req.token.uid;
    const listingId = req.params.listingId;

    const listingRef = db.collection("listings").doc(listingId);
    const favoriteRef = db.collection("favorites").doc(userId).collection("items").doc(listingId);

    await db.runTransaction(async (tx) => {
      // Firestore transactions require every read to happen before any write
      // -- both tx.get() calls have to run first, even though the listing
      // read is only needed by the write branch further down.
      const [favoriteSnap, listingSnap] = await Promise.all([tx.get(favoriteRef), tx.get(listingRef)]);
      if (!favoriteSnap.exists) {
        // Already unfavorited -- nothing to do, not an error (e.g. a retried request).
        return;
      }

      tx.delete(favoriteRef);
      // The listing itself may since have been deleted -- only decrement a
      // counter that still exists rather than throwing on a dangling favorite.
      if (listingSnap.exists) {
        tx.update(listingRef, { favoritesCount: admin.firestore.FieldValue.increment(-1) });
      }
    });

    return res.status(200).json({ success: true });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Backs the "conversation" page tied to a seller's profile (linked from the
// buyer's "View offers" confirmation after sending an offer). One query
// covers both roles: the seller viewing this route on their own profile sees
// every offer on any of their listings; a buyer viewing another seller's
// profile only sees their own thread(s) with that seller.
app.get("/api/sellers/:sellerId/offers", verifyAuth, async (req, res) => {
  try {
    const isOwner = req.token.uid === req.params.sellerId;

    const snap = await db.collection("offers").where("sellerId", "==", req.params.sellerId).get();

    const offers = snap.docs
      .map((doc) => ({ id: doc.id, ...doc.data() }))
      .filter((data) => isOwner || data.buyerId === req.token.uid);

    const listingIds = [...new Set(offers.map((offer) => offer.productId))];
    const listingSnaps = await Promise.all(
      listingIds.map((id) => db.collection("listings").doc(id).get())
    );
    const listingsById = {};
    listingSnaps.forEach((snap, i) => {
      listingsById[listingIds[i]] = snap.exists ? snap.data() : null;
    });

    const enriched = offers.map((offer) => {
      const listing = listingsById[offer.productId];
      return {
        ...offer,
        listingExists: Boolean(listing),
        productName: listing?.productName || "Listing removed",
        productImage: listing?.images?.find((img) => img.isPrimary)?.url || listing?.images?.[0]?.url || "",
      };
    });

    return res.json({ offers: enriched, viewerRole: isOwner ? "seller" : "buyer" });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

app.get("/sellerProfile/offers", (req, res) => {
  res.sendFile(path.join(staticPth, "sellerProfile/offers.html"));
});

app.get("/checkout", (req, res) => {
  res.sendFile(path.join(staticPth, "checkout.html"));
});

app.get("/track-order", (req, res) => {
  res.sendFile(path.join(staticPth, "track-order.html"));
});

app.get("/orders/:id", verifyAuth, async (req, res) => {
  try {
    const docId = req.params.id;

    const docRef = await db.collection("orders").doc(docId).get();
    if (!docRef.exists) return res.status(404).json({success: false, message: "Order not found"});

    const order = docRef.data();

    if (req.token.uid === order.buyerId || req.token.uid === order.sellerId) {
      return res.status(200).json({ success: true, data: order });
    } else {
      return res.status(403).json({success: false, message: "Unauthorized"})
    }
  } catch (error) {
    return res.status(500).json({success: false, message: error.message})
  }
})

app.get("/api/orders/by-payment-intent/:paymentIntentId", verifyAuth, async (req, res) => {
  try {
    const snapshot = await db.collection("orders")
      .where("id", "==", req.params.paymentIntentId)
      .limit(1)
      .get();

    if (snapshot.empty) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    const order = snapshot.docs[0].data();

    if (req.token.uid !== order.buyerId && req.token.uid !== order.sellerId) {
      return res.status(403).json({ success: false, message: "Unauthorized" });
    }

    return res.status(200).json({ success: true, data: order });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Server-mediated for the same PII/ownership reasoning as the route above --
// joins orders + orderAuthenticationPhotos (for the reviewed timestamp)
// rather than exposing either collection directly to the client. Only ever
// returns data for an order that actually passed; a cancelled/still-pending
// order has nothing to certify.
app.get("/api/orders/:id/authentication-certificate", verifyAuth, async (req, res) => {
  try {
    const orderId = req.params.id;
    const orderSnap = await db.collection("orders").doc(orderId).get();

    if (!orderSnap.exists) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    const order = orderSnap.data();

    if (req.token.uid !== order.buyerId && req.token.uid !== order.sellerId) {
      return res.status(403).json({ success: false, message: "Unauthorized" });
    }

    if (order.authenticationStatus !== "passed") {
      return res.status(409).json({ success: false, message: "This order does not have a passed authentication certificate" });
    }

    const photosSnap = await db.collection("orderAuthenticationPhotos").doc(orderId).get();
    const photos = photosSnap.data() || {};

    return res.status(200).json({
      success: true,
      data: {
        orderId,
        itemName: order.item?.name || "Item",
        itemBrand: order.item?.brand || null,
        subtotal: order.subtotal,
        authenticatedAt: order.authenticationDecidedAt?.toDate?.().getTime()
          || photos.reviewedAt?.toDate?.().getTime()
          || null
      }
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// 404 route
app.get("/404", (req, res) => sendNotFound(res));

// update and modify product information
app.put("/products/:id", verifyAuth, async (req, res) => {
    const data = req.body;
    const docId = req.params.id;

    try {
      const docRef = await db.collection("listings").doc(docId).get();
      if (!docRef.exists) return res.status(404).json({ result: `Not listing found for ${docId}`});

      if(req.token.uid === docRef.data().userId) {
        if (docRef.get('reservedQuantity') > 0) return res.status(409).json({message: 'Checkout in progress'});
        const updateData = {
          ...(data.images !== undefined && { images: data.images }),
          ...(data.description !== undefined && { description: data.description }),
          ...(data.category !== undefined && { category: data.category }),
          ...(data.brand !== undefined && { brand: data.brand }),
          ...(data.condition !== undefined && { condition: data.condition }),
          ...(data.size !== undefined && { size: data.size }),
          ...(data.shipping !== undefined && { shipping: data.shipping }),
          ...(data.listingPrice !== undefined && { listingPrice: data.listingPrice }),
        };

        if (Object.keys(updateData).length === 0) return res.status(400).json({update: false, message: "No changes made"});

        await db.collection("listings").doc(docId).update({
          ...updateData,
          lastUpdated: admin.firestore.FieldValue.serverTimestamp()
        }, {lastUpdateTime: docRef.updateTime});

        res.status(200).json({update: true, message: "Update successful"});

      } else {
        return res.status(403).json({result: "No match"})
      }
    } catch (error) {
      res.status(500).json({ verified: false, message: error.message})
    }
    
});

// update and modify user profile information
app.put("/users/:id", verifyAuth, async (req, res) => {
  const userId = req.params.id;
  const data = req.body;

  try {
    if (req.token.uid === userId) {
      const docRef = db.collection("users").doc(userId);
      const doc = await docRef.get();

      if (doc.exists) {    
        const updateData = {
          ...(data.number !== undefined && { number: data.number}),
          ...(data.notification !== undefined && { notification: data.notification })
        }

        if (Object.keys(updateData).length === 0) return res.status(400).json({update: false, message: "No changes made"});

        await docRef.update({
          ...updateData,
          lastUpdated: admin.firestore.FieldValue.serverTimestamp()
        });

        res.status(200).json({ update: true, message: "Update successful" });
      }
      
    } else {
      return res.status(403);
    }

  } catch (error) {
    return res.status(500).json({success: false, message: error.message})
  }
 
  
});

// Which fulfillmentStatus values a seller is allowed to move *from* for
// each target status -- e.g. you can only mark "shipped" from pending or
// processing. Keeps the state machine in one place instead of scattered
// if/else checks.
//
// Sellers can never self-declare "delivered" -- that used to let a seller
// start the buyer's 3-day delivery-confirmation window (deliveredAt) with a
// single click, regardless of whether the item had actually arrived.
// "delivered" is only set from ground truth: the buyer confirming receipt
// themselves via BUYER_FULFILLMENT_TRANSITIONS (and, once the ShipStation
// V2 tracking webhook is live, the carrier's own delivery scan for
// prepaid-label orders).
const SELLER_FULFILLMENT_TRANSITIONS = {
  shipped: ["pending", "processing"]
};

const BUYER_FULFILLMENT_TRANSITIONS = {
  delivered: ["shipped"]
};

// The only two places an order moves to shipped/delivered. Callers (seller
// PUT, buyer PUT, carrier webhooks) can race each other -- e.g. a seller on
// a stale page clicking Mark Shipped seconds after the carrier's first scan
// already did -- so the status check and the write happen inside one
// transaction: whichever lands second sees the first's write and no-ops
// instead of double-writing.
//
// Notifications are sent *after* the transaction, never inside it --
// Firestore re-runs a transaction's callback when it hits contention, so
// anything inside can execute more than once. Only the call whose result is
// "shipped"/"delivered" (the one that actually made the transition) notifies.
//
// Both return { result, order }, result being one of:
//   "shipped" | "delivered"                   -- this call made the transition
//   "already_shipped" | "already_delivered"   -- someone else got there first
//   "not_allowed"                             -- can't move there from current status
//   "not_found"
async function markOrderShipped(orderRef, { trackingNumber, shippingCarrier, source }) {
  const outcome = await db.runTransaction(async (tx) => {
    const snap = await tx.get(orderRef);
    if (!snap.exists) return { result: "not_found", order: null };

    const order = snap.data();
    if (order.fulfillmentStatus === "shipped") return { result: "already_shipped", order };
    if (!SELLER_FULFILLMENT_TRANSITIONS.shipped.includes(order.fulfillmentStatus)) {
      return { result: "not_allowed", order };
    }

    tx.update(orderRef, {
      fulfillmentStatus: "shipped",
      // A carrier scan doesn't carry new tracking info for prepaid orders --
      // it's already on the order from label purchase -- so only overwrite
      // when the caller actually supplied it (the self-ship seller path).
      ...(trackingNumber !== undefined ? { trackingNumber } : {}),
      ...(shippingCarrier !== undefined ? { shippingCarrier } : {}),
      shippedAt: admin.firestore.FieldValue.serverTimestamp(),
      shippedSource: source,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return { result: "shipped", order };
  });

  if (outcome.result === "shipped") {
    const { order } = outcome;
    await createNotification(
      order.buyerId,
      "order_status",
      "Order Shipped",
      `Your order for ${order.item?.name || "your item"} has shipped (tracking #${trackingNumber ?? order.trackingNumber}).`,
      "/profile?tab=purchases"
    );
  }

  return outcome;
}

async function markOrderDelivered(orderRef, { source }) {
  const outcome = await db.runTransaction(async (tx) => {
    const snap = await tx.get(orderRef);
    if (!snap.exists) return { result: "not_found", order: null };

    const order = snap.data();
    if (order.fulfillmentStatus === "delivered") return { result: "already_delivered", order };
    if (!BUYER_FULFILLMENT_TRANSITIONS.delivered.includes(order.fulfillmentStatus)) {
      return { result: "not_allowed", order };
    }

    // Plain Dates, not FieldValue.serverTimestamp() -- the deadline has to
    // be computed from deliveredAt in the same write, and a serverTimestamp
    // sentinel can't be used for arithmetic.
    const deliveredAt = new Date();
    tx.update(orderRef, {
      fulfillmentStatus: "delivered",
      deliveredAt,
      deliveryConfirmationDeadlineAt: new Date(deliveredAt.getTime() + DELIVERY_CONFIRMATION_WINDOW_MS),
      deliveryConfirmationStatus: "required",
      deliverySource: source,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return { result: "delivered", order };
  });

  if (outcome.result === "delivered") {
    const { order } = outcome;
    await createNotification(
      order.buyerId,
      "order_status",
      "Order Delivered",
      `Your order for ${order.item?.name || "your item"} has been delivered.`,
      "/profile?tab=purchases"
    );

    // Seller only hears about carrier-confirmed deliveries -- a buyer's own
    // "Mark as Received" already implies the buyer is engaged, while a
    // carrier scan is the seller's first signal the 3-day confirmation
    // window (and so their payout clock) has started.
    if (source === "carrier") {
      await createNotification(
        order.sellerId,
        "order_status",
        "Order Delivered",
        `Your sale of ${order.item?.name || "your item"} was delivered. The buyer now has 3 days to confirm receipt.`,
        "/profile?tab=selling"
      );
    }
  }

  return outcome;
}

app.put("/orders/:id", verifyAuth, async (req, res) => {
  const data = req.body;

  try {
    const docId = req.params.id;

    const docRef =  await db.collection("orders").doc(docId).get();
    if(!docRef.exists) return res.status(404).json({success: false, message: "Document not found!"});

    const order = docRef.data();

    const isBuyer = req.token.uid === order.buyerId;
    const isSeller = req.token.uid === order.sellerId;
    const isAdmin = req.token.admin === true;

    if (!isBuyer && !isSeller && !isAdmin) {
      return res.status(403).json({ success:false, message: "Role type not found!" })
    }

    // Once delivered, cancelled, or refunded, the order is a closed record
    // -- nothing below should be able to touch it further. "refunded" is
    // set by /api/orders/:id/dispute/uphold, a separate dedicated route
    // that bypasses this lock the same way the delivery-confirmation
    // endpoints already do -- this array just has to know the state exists
    // so a later PUT on the same order can't un-refund it.
    const locked = ['delivered', 'cancelled', 'refunded'];
    const isLocked = locked.includes(order.fulfillmentStatus);

    if (isLocked) {
      return res.status(409).json({ success: false, message: "Order is locked!" })
    }

    // Seller marking shipped. Both prepaid-label and self-ship orders
    // converge here (a prepaid label being generated deliberately doesn't
    // set fulfillmentStatus itself -- see purchaseShippingLabel's call
    // site). Role-specific input checks stay here; the status check itself
    // lives in markOrderShipped's transaction, since order above is a
    // pre-transaction read that a carrier webhook may have already outrun.
    if (isSeller && data.fulfillmentStatus !== undefined) {
      if (!SELLER_FULFILLMENT_TRANSITIONS[data.fulfillmentStatus]) {
        return res.status(400).json({ success: false, message: `Sellers cannot set fulfillmentStatus to "${data.fulfillmentStatus}"` });
      }
      if (typeof data.trackingNumber !== "string" || !data.trackingNumber.trim()) {
        return res.status(400).json({ success: false, message: "Tracking number is required to mark an order shipped" });
      }

      // Prepaid-label orders keep the label's own tracking: /webhooks/shipstation
      // drops any event whose tracking_number doesn't match the order's, so a
      // seller-supplied number would orphan every carrier update.
      const isPrepaidLabel = Boolean(order.shipstationLabelId);
      const { result, order: current } = await markOrderShipped(docRef.ref, {
        trackingNumber: isPrepaidLabel ? undefined : data.trackingNumber,
        shippingCarrier: isPrepaidLabel ? undefined : data.shippingCarrier,
        source: "seller"
      });

      if (result === "shipped") {
        return res.status(200).json({ update: true, message: "Update successful" });
      }
      if (result === "already_shipped") {
        // Already shipped with a *different* tracking number means the
        // seller is trying to change it, not just double-clicking -- a
        // silent 200 would make them think the new number was saved.
        if (current.trackingNumber && current.trackingNumber !== data.trackingNumber) {
          return res.status(409).json({ success: false, message: "This order was already marked shipped with a different tracking number." });
        }
        // Same intent already satisfied (most often: the carrier's first
        // scan beat a stale page's click) -- succeed without re-writing or
        // re-notifying the buyer.
        return res.status(200).json({
          update: false,
          alreadyShipped: true,
          shippedSource: current.shippedSource || null,
          message: current.shippedSource === "carrier"
            ? "Already marked shipped by the carrier's scan."
            : "Order was already marked shipped."
        });
      }
      if (result === "not_found") {
        return res.status(404).json({ success: false, message: "Document not found!" });
      }
      return res.status(409).json({ success: false, message: `Cannot mark "shipped" from "${current.fulfillmentStatus}"` });
    }

    // Buyer-confirmed delivery -- self-ship orders only. Prepaid-label orders
    // (shipstationLabelId set, i.e. findable by /webhooks/shipstation) are
    // marked delivered by the carrier's own scan instead, with an admin
    // fallback (/api/admin/orders/:id/mark-delivered) for missed events --
    // a buyer click would start the seller's payout clock on their say-so.
    if (isBuyer && data.fulfillmentStatus !== undefined) {
      if (!BUYER_FULFILLMENT_TRANSITIONS[data.fulfillmentStatus]) {
        return res.status(400).json({ success: false, message: `Buyers cannot set fulfillmentStatus to "${data.fulfillmentStatus}"` });
      }
      if (order.shipstationLabelId) {
        return res.status(409).json({ success: false, message: "This order's delivery is confirmed automatically by the carrier." });
      }

      const { result, order: current } = await markOrderDelivered(docRef.ref, { source: "buyer" });

      if (result === "delivered") {
        return res.status(200).json({ update: true, message: "Update successful" });
      }
      if (result === "already_delivered") {
        return res.status(200).json({ update: false, alreadyDelivered: true, message: "Order was already marked delivered." });
      }
      if (result === "not_found") {
        return res.status(404).json({ success: false, message: "Document not found!" });
      }
      return res.status(409).json({ success: false, message: `Cannot mark "delivered" from "${current.fulfillmentStatus}"` });
    }

    const updatedData = {};

    if(isAdmin) {
      if (data.status !== undefined) {
        updatedData.status = data.status
      }
    }

    if (Object.keys(updatedData).length === 0) {
      return res.status(400).json({update: false, message: "No changes made"})
    }

    await docRef.ref.update({
      ...updatedData,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    res.status(200).json({ update: true, message: "Update successful"});

  } catch (err) {
    return res.status(500).json({ success: false, message: err.message })
  }
})

// Shared by both delivery-confirmation routes below -- loads the order,
// confirms the caller is its buyer, and confirms it's actually waiting on
// them (delivered, and nobody's submitted a confirmation or dispute yet).
// Returns { order, docRef } on success, or null after already sending an
// error response.
async function loadOrderForBuyerConfirmation(req, res) {
  const docRef = db.collection("orders").doc(req.params.id);
  const docSnap = await docRef.get();

  if (!docSnap.exists) {
    res.status(404).json({ success: false, message: "Order not found" });
    return null;
  }

  const order = docSnap.data();

  if (req.token.uid !== order.buyerId) {
    res.status(403).json({ success: false, message: "Only the buyer can do this" });
    return null;
  }

  if (order.fulfillmentStatus !== "delivered") {
    res.status(409).json({ success: false, message: "Order must be marked delivered first" });
    return null;
  }

  if (order.deliveryConfirmationStatus !== "required") {
    res.status(409).json({ success: false, message: `A response has already been submitted for this order (status: ${order.deliveryConfirmationStatus})` });
    return null;
  }

  return { order, docRef };
}

// Buyer confirms the order matches what they received -- rating + at least
// one photo, comment optional. Photos are uploaded client-side straight to
// Firebase Storage first (same pattern as authenticationRequests' proof
// photos); this route only ever receives the resulting URLs, never raw
// file bytes.
app.post("/api/orders/:id/delivery-confirmation", verifyAuth, async (req, res) => {
  try {
    const { rating, comment, photoUrls, publicNoticeShown } = req.body;

    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      return res.status(400).json({ success: false, message: "Rating must be an integer between 1 and 5" });
    }
    if (!Array.isArray(photoUrls) || photoUrls.length === 0) {
      return res.status(400).json({ success: false, message: "Upload at least one photo to continue" });
    }

    const loaded = await loadOrderForBuyerConfirmation(req, res);
    if (!loaded) return;
    const { order, docRef } = loaded;

    const orderId = req.params.id;

    // doc id = orderId, same idempotency reasoning as everywhere else in
    // this feature -- a retry after a partial failure overwrites the same
    // doc instead of risking a second one.
    await db.collection("deliveryConfirmations").doc(orderId).set({
      buyerId: order.buyerId,
      rating,
      comment: comment || null,
      publicNoticeShown: publicNoticeShown === true,
      photoUrls,
      status: "submitted",
      reviewedByUserId: null,
      reviewedAt: null,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    await docRef.update({
      deliveryConfirmationStatus: "submitted",
      deliveryConfirmedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    const itemName = order.item?.name || "your order";
    await createNotification(
      order.sellerId,
      "order_status",
      "Delivery Confirmed",
      `The buyer confirmed delivery for ${itemName}. Payout is pending review.`,
      "/profile?tab=selling"
    );

    return res.status(200).json({ success: true, message: "Thank you for your review!" });

  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Seller confirms an order at pending_authentication is ready for review by
// uploading photos -- at least one, same minimal bar as
// /delivery-confirmation above rather than the per-angle checklist the
// seller-listing authentication wizard uses, since this is a single
// already-known item, not a fresh listing certification (revisit if this
// turns out not to be enough evidence for admin to review against). Photos
// are uploaded client-side straight to Storage first, same pattern as
// everywhere else in this codebase -- this route only ever receives the
// resulting URLs. No admin notification yet -- that's step 6 of this
// feature's build order; step 4's review page queries submitted photos
// directly, same as the existing authentication-review.js does today.
const AUTHENTICATION_MIN_PHOTOS = 8;

app.post("/api/orders/:id/authentication-photos", verifyAuth, async (req, res) => {
  try {
    const { photoUrls } = req.body;

    if (!Array.isArray(photoUrls) || photoUrls.length < AUTHENTICATION_MIN_PHOTOS) {
      return res.status(400).json({ success: false, message: `Upload at least ${AUTHENTICATION_MIN_PHOTOS} photos to continue` });
    }

    const orderId = req.params.id;
    const docRef = db.collection("orders").doc(orderId);
    const docSnap = await docRef.get();

    if (!docSnap.exists) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    const order = docSnap.data();

    if (req.token.uid !== order.sellerId) {
      return res.status(403).json({ success: false, message: "Only the seller can do this" });
    }

    if (order.fulfillmentStatus !== "pending_authentication") {
      return res.status(409).json({ success: false, message: `Order is not awaiting authentication (status: ${order.fulfillmentStatus})` });
    }

    // doc id = orderId, same idempotent-upsert reasoning as
    // deliveryConfirmations above -- a retry after a partial failure
    // overwrites the same doc instead of risking a second one.
    await db.collection("orderAuthenticationPhotos").doc(orderId).set({
      sellerId: order.sellerId,
      photoUrls,
      status: "submitted",
      reviewedByUserId: null,
      reviewedAt: null,
      reviewerNotes: null,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    invalidateAdminStats();
    return res.status(200).json({ success: true, message: "Photos submitted for authentication review." });

  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// order.subtotal is the buyer's FULL total (listing price + tax + marketplace
// fee combined -- see buildOrderDataFromPaymentIntent), not the seller's cut.
// order.shippingCost is always 0 going forward (the buyer is never charged
// for shipping -- a Hexxo prepaid label's cost is deducted from the seller's
// payout via a sellerDebts entry instead, see purchaseShippingLabel's caller).
// It's still backed out here for orders placed before that change, where
// shipping genuinely was part of the buyer's subtotal. There's no
// listingPrice field stored directly, so it has to be derived: subtract
// shipping/tax/fee back out to recover the listing price, then subtract the
// fee once more for the platform's cut. Computed in cents throughout to
// avoid float drift on currency math.
function calculateSellerPayoutCents(order) {
  const toCents = (v) => Math.round(parseFloat(v || 0) * 100);

  const subtotalCents = toCents(order.subtotal);
  const shippingCents = toCents(order.shippingCost);
  const salesTaxCents = toCents(order.item?.salesTax);
  const marketplaceFeeCents = toCents(order.item?.marketplaceFee);
  // Orders from before the buyer/seller fee split have no sellerFee -- the
  // seller paid the same fee as the buyer.
  const sellerFeeCents = toCents(order.item?.sellerFee ?? order.item?.marketplaceFee);

  const listingPriceCents = subtotalCents - shippingCents - salesTaxCents - marketplaceFeeCents;
  // Hexxo funds the welcome credit, so it never reduces the seller's proceeds.
  return listingPriceCents + (order.item?.welcomeCents || 0) - sellerFeeCents;
}

// Reads a seller's outstanding debts (e.g. return-shipping costs charged
// from an upheld dispute -- see /api/orders/:id/dispute/uphold) without
// writing anything yet. No orderBy in the query -- would need a composite
// index alongside the status equality filter, and at the volume a single
// seller could realistically have outstanding, sorting client-side is fine
// (same reasoning already used elsewhere in this codebase for order lists).
async function getOutstandingSellerDebts(sellerId) {
  const debtsSnap = await db.collection("sellerDebts")
    .where("sellerId", "==", sellerId)
    .where("status", "==", "outstanding")
    .get();

  const debts = debtsSnap.docs
    .map((d) => ({ ref: d.ref, ...d.data() }))
    .sort((a, b) => (a.createdAt?.toMillis?.() || 0) - (b.createdAt?.toMillis?.() || 0));

  const totalCents = debts.reduce((sum, d) => sum + Math.round(parseFloat(d.remainingAmount) * 100), 0);
  return { debts, totalCents };
}

// Applies `amountCents` across the given debts, oldest first, partially
// settling one if it doesn't divide evenly. Only ever called once the
// corresponding money movement (or debt-absorption) is confirmed -- never
// speculatively, so a failed transfer never settles debt for money that
// didn't actually move.
async function settleSellerDebts(debts, amountCents) {
  let remaining = amountCents;
  const batch = db.batch();

  for (const debt of debts) {
    if (remaining <= 0) break;

    const debtRemainingCents = Math.round(parseFloat(debt.remainingAmount) * 100);
    const applyCents = Math.min(remaining, debtRemainingCents);
    remaining -= applyCents;

    const newRemainingCents = debtRemainingCents - applyCents;
    batch.update(debt.ref, {
      remainingAmount: (newRemainingCents / 100).toFixed(2),
      status: newRemainingCents === 0 ? "settled" : "outstanding",
      settledAt: newRemainingCents === 0 ? admin.firestore.FieldValue.serverTimestamp() : null
    });
  }

  await batch.commit();
}


async function releasePayoutToSeller(order, orderId) {
  try {
    await creditShopCommission(orderId);
  } catch (err) {
    console.error(`Failed to credit shop commission for order ${orderId}:`, err.message);
  }

  const payoutRef = db.collection("payouts").doc(orderId);
  const grossAmountCents = calculateSellerPayoutCents(order);

  const { debts, totalCents: outstandingDebtCents } = await getOutstandingSellerDebts(order.sellerId);
  const debtAppliedCents = Math.min(grossAmountCents, outstandingDebtCents);
  const afterDebtCents = grossAmountCents - debtAppliedCents;
  const debtApplied = (debtAppliedCents / 100).toFixed(2);

  // Debt has first claim on the gross payout -- it existed before this
  // order -- and only what's left after that goes toward Stripe's cut on
  // waived orders (see handlePaymentIntentSucceeded, which is the only
  // place stripeFeeCents gets set). Clamped at 0: if debt already used up
  // nearly the whole payout, Hexxo eats whatever fee doesn't fit rather
  // than clawing back more than the seller was ever owed.
  const stripeFeeCents = order.promoFeeWaived ? (order.stripeFeeCents || 0) : 0;
  const netAmountCents = Math.max(0, afterDebtCents - stripeFeeCents);
  const stripeFeeApplied = (Math.min(stripeFeeCents, afterDebtCents) / 100).toFixed(2);

  // Outstanding debt (and/or, on a waived order, Stripe's fee) covers the
  // whole payout -- nothing left to actually send, so there's no Stripe
  // transfer to make and no failure mode to retry. Safe to settle debt
  // immediately since that doesn't depend on an external system succeeding.
  if (netAmountCents === 0) {
    try {
      await settleSellerDebts(debts, debtAppliedCents);
      const absorbed = {
        orderId,
        sellerId: order.sellerId,
        amount: "0.00",
        debtApplied,
        stripeFeeApplied,
        status: afterDebtCents === 0 ? "absorbed_by_debt" : "absorbed_by_fee",
        stripeTransferId: null,
        payoutHoldReason: null,
        lastError: null,
        availableAt: null,
        attemptedAt: admin.firestore.FieldValue.serverTimestamp(),
        transferredAt: admin.firestore.FieldValue.serverTimestamp()
      };
      await payoutRef.set(absorbed);
      return absorbed;
    } catch (debtSettlementError) {
      const failure = {
        orderId,
        sellerId: order.sellerId,
        amount: "0.00",
        debtApplied,
        stripeFeeApplied,
        status: "failed",
        stripeTransferId: null,
        payoutHoldReason: "debt_settlement_error",
        lastError: debtSettlementError.message,
        availableAt: null,
        attemptedAt: admin.firestore.FieldValue.serverTimestamp(),
        transferredAt: null
      };
      await payoutRef.set(failure);
      return failure;
    }
  }

  const sellerSnap = await db.collection("userProfiles").doc(order.sellerId).get();
  const seller = sellerSnap.data() || {};

  if (!seller.stripeConnectAccountId || !seller.connectPayoutsEnabled) {
    const failure = {
      orderId,
      sellerId: order.sellerId,
      amount: (netAmountCents / 100).toFixed(2),
      debtApplied,
      stripeFeeApplied,
      status: "failed",
      stripeTransferId: null,
      payoutHoldReason: "connect_account_not_ready",
      lastError: null,
      availableAt: null,
      attemptedAt: admin.firestore.FieldValue.serverTimestamp(),
      transferredAt: null
    };
    await payoutRef.set(failure);
    return failure;
  }

  // Stripe holds a charge's funds in a pending balance for a period before
  // they roll into available -- transfers can only draw from available.
  // availableAt was captured once at checkout time (handlePaymentIntentSucceeded),
  // so this is a plain field comparison, not a live Stripe call: skip the
  // doomed transfer attempt entirely instead of eating a guaranteed
  // balance_insufficient error every time this runs before that date.
  if (order.availableAt && order.availableAt.toMillis() > Date.now()) {
    const failure = {
      orderId,
      sellerId: order.sellerId,
      amount: (netAmountCents / 100).toFixed(2),
      debtApplied,
      stripeFeeApplied,
      status: "failed",
      stripeTransferId: null,
      payoutHoldReason: "funds_pending",
      lastError: null,
      availableAt: order.availableAt,
      attemptedAt: admin.firestore.FieldValue.serverTimestamp(),
      transferredAt: null
    };
    await payoutRef.set(failure);
    return failure;
  }

  try {
    const transfer = await stripe.transfers.create({
      amount: netAmountCents,
      currency: "usd",
      destination: seller.stripeConnectAccountId
    });

    // Only settle once the transfer is confirmed -- if this had thrown
    // instead, the debt has to stay outstanding for the next attempt.
    await settleSellerDebts(debts, debtAppliedCents);

    const success = {
      orderId,
      sellerId: order.sellerId,
      amount: (netAmountCents / 100).toFixed(2),
      debtApplied,
      stripeFeeApplied,
      status: "transferred",
      stripeTransferId: transfer.id,
      payoutHoldReason: null,
      lastError: null,
      availableAt: null,
      attemptedAt: admin.firestore.FieldValue.serverTimestamp(),
      transferredAt: admin.firestore.FieldValue.serverTimestamp()
    };
    await payoutRef.set(success);
    return success;

  } catch (stripeError) {
    // balance_insufficient here (despite the funds_pending check above
    // already having passed) means the platform's pooled balance is short
    // for reasons beyond this specific charge -- other pending payouts
    // likely consumed what it contributed. Distinct from other Stripe
    // errors since there's no reliable availableAt to attach to it.
    const failure = {
      orderId,
      sellerId: order.sellerId,
      amount: (netAmountCents / 100).toFixed(2),
      debtApplied,
      stripeFeeApplied,
      status: "failed",
      stripeTransferId: null,
      payoutHoldReason: stripeError.code === "balance_insufficient" ? "insufficient_balance" : "stripe_error",
      lastError: stripeError.message,
      availableAt: null,
      attemptedAt: admin.firestore.FieldValue.serverTimestamp(),
      transferredAt: null
    };
    await payoutRef.set(failure);
    return failure;
  }
}

// Net-30 sweep for shop affiliate commissions -- pays out every
// shopCommissionBuckets doc whose accrual month closed at least 30 days ago
// (dueAt already encodes that, see creditShopCommission) and hasn't been
// paid yet. There's no cron/scheduled-job mechanism anywhere else in this
// codebase, so this is meant to be triggered manually for now, or by an
// external scheduler once hosting is decided -- hence a plain admin-gated
// endpoint instead of a background job.
//
// Safe to call repeatedly, including two overlapping calls: each bucket is
// claimed via a transaction (status -> "processing") before the Stripe call,
// so a second run that reaches the same bucket while the first is still
// mid-transfer skips it instead of double-transferring. A bucket that fails
// goes back to "failed" (not "processing") with its amountCents untouched,
// so the next run retries it -- that's why the query below includes both
// "open" and "failed", not just "open".
app.post('/api/admin/affiliate-payouts/run', verifyAuth, async (req, res) => {
  if (req.token.admin !== true) {
    return res.status(403).json({ success: false, message: "Admin only" });
  }

  try {
    const now = admin.firestore.Timestamp.now();

    // Composite index on (status in, dueAt <=) required -- Firestore will
    // log a console link to create it the first time this runs.
    const dueSnap = await db.collection('shopCommissionBuckets')
      .where('status', 'in', ['open', 'failed'])
      .where('dueAt', '<=', now)
      .get();

    const results = { paid: [], failed: [], skipped: [] };

    for (const bucketDoc of dueSnap.docs) {
      const bucketRef = bucketDoc.ref;
      const { shopCode, amountCents } = bucketDoc.data();

      const claimed = await db.runTransaction(async (tx) => {
        const freshSnap = await tx.get(bucketRef);
        const fresh = freshSnap.data();
        if (!fresh || fresh.status === 'paid' || fresh.status === 'processing') return false;
        tx.update(bucketRef, { status: 'processing' });
        return true;
      });

      if (!claimed) {
        results.skipped.push({ shopCode, reason: 'claimed_by_concurrent_run' });
        continue;
      }

      try {
        const codesSnap = await db.collection('codes').where('code', '==', shopCode).limit(1).get();
        const ownerId = codesSnap.empty ? null : codesSnap.docs[0].data().ownerId;

        if (!ownerId) {
          await bucketRef.update({ status: 'failed', payoutHoldReason: 'no_owner_linked', lastError: null });
          results.failed.push({ shopCode, reason: 'no_owner_linked' });
          continue;
        }

        const ownerSnap = await db.collection('userProfiles').doc(ownerId).get();
        const owner = ownerSnap.data() || {};

        if (!owner.stripeConnectAccountId || !owner.connectPayoutsEnabled) {
          await bucketRef.update({ status: 'failed', payoutHoldReason: 'connect_account_not_ready', lastError: null });
          results.failed.push({ shopCode, reason: 'connect_account_not_ready' });
          continue;
        }

        const transfer = await stripe.transfers.create({
          amount: amountCents,
          currency: 'usd',
          destination: owner.stripeConnectAccountId
        });

        await bucketRef.update({
          status: 'paid',
          payoutTransferId: transfer.id,
          payoutHoldReason: null,
          lastError: null,
          paidAt: admin.firestore.FieldValue.serverTimestamp()
        });
        results.paid.push({ shopCode, amountCents, transferId: transfer.id });

      } catch (bucketError) {
        await bucketRef.update({ status: 'failed', payoutHoldReason: 'stripe_error', lastError: bucketError.message });
        results.failed.push({ shopCode, reason: 'stripe_error', message: bucketError.message });
      }
    }

    res.json({ success: true, ...results });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Profile "Admin" tab. One recompute is shared by every admin request.
const ADMIN_STATS_TTL_MS = 10 * 60 * 1000;
// After a failed recompute, wait this long before trying again so an outage
// doesn't turn every admin page load into a full (and failing) scan.
const ADMIN_STATS_RETRY_MS = 30 * 1000;
// Every admin request awaits the same recompute, and the SDKs' own limits are
// long (Firestore queries up to 300s with retries, Auth 25s x 4 retries per
// page). Capping it means a stalled backend yields the stale/error fallback
// within a minute instead of leaving every dashboard loading for ~5 minutes.
const ADMIN_STATS_TIMEOUT_MS = 60 * 1000;
// shortcut: cache and invalidation are per-process; with 2+ server instances,
// a resolved item can stay stale up to 10 min on the others. Move the result
// to a Firestore stats doc if you scale out.
let adminStatsCache = { data: null, expiresAt: 0, pending: null, pendingGeneration: 0, retryAt: 0 };
// Bumped by invalidateAdminStats(). A recompute that was already running when
// an admin action landed holds pre-action numbers, so it isn't cached.
let adminStatsGeneration = 0;

// Called whenever a Needs-action queue changes (work resolved by an admin, or
// new work from a buyer or seller), so the dashboard isn't up to 10 minutes
// behind. Costs no reads: the recompute waits for the next admin visit.
function invalidateAdminStats() {
  adminStatsGeneration++;
  adminStatsCache.expiresAt = 0;
  adminStatsCache.retryAt = 0;
  adminStatsCache.pending = null;
}

// Rejects if `promise` hasn't settled within `ms`. The underlying work keeps
// running, but race() attaches a handler, so its late failure isn't unhandled.
function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// shortcut: pages through every Auth user on each recompute (cached 10 min);
// move to a scheduled job writing a stats doc past ~50k users.
async function loadAuthUserStats(nowMs) {
  const tally = emptyUserTally(nowMs);
  let pageToken;
  do {
    const page = await admin.auth().listUsers(1000, pageToken);
    page.users.forEach((user) => tallyUser(tally, user.metadata, nowMs));
    pageToken = page.pageToken;
  } while (pageToken);
  return tally;
}

// shortcut: reads every order (selected fields only) on each recompute,
// cached 10 min; move to a scheduled stats doc in the tens of thousands.
async function loadOrderStats(nowMs) {
  const [ordersSnap, photosSnap, disputesSnap, debtsSnap, failedPayoutsSnap] = await Promise.all([
    db.collection("orders")
      .select("buyerId", "buyerEmail", "fulfillmentStatus", "createdAt", "subtotal", "shippingCost", "shipstationLabelId",
        "item.brand", "item.marketplaceFee", "item.salesTax", "authenticationStatus", "authenticationDecidedAt", "livemode")
      .get(),
    db.collection("orderAuthenticationPhotos")
      .where("status", "in", ["submitted", "passed", "failed"])
      .select("status", "createdAt", "reviewedAt")
      .get(),
    db.collection("disputes").select("sellerId", "status").get(),
    db.collection("sellerDebts").where("status", "==", "outstanding").select("sellerId", "remainingAmount").get(),
    db.collection("payouts").where("status", "==", "failed").select().get()
  ]);
  const orders = summarizeOrders(ordersSnap.docs.map((doc) => doc.data()), nowMs);
  const withId = (snap) => snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));

  // Needs-action counts mirror the review pages, test orders included.
  const queues = countQueues({
    orders: withId(ordersSnap),
    photos: withId(photosSnap),
    disputes: withId(disputesSnap),
    failedPayouts: failedPayoutsSnap.size
  });

  // Metrics, though, only count live orders: these collections are keyed by
  // order doc id and outlive hand-deleted test orders.
  const liveOrderIds = new Set(ordersSnap.docs.filter((doc) => doc.get("livemode") !== false).map((doc) => doc.id));
  const live = (snap) => snap.docs.filter((doc) => liveOrderIds.has(doc.id)).map((doc) => doc.data());

  orders.tier1.avgReviewMs = averageReviewMs(live(photosSnap).filter((photo) => photo.status !== "submitted"));
  const disputes = summarizeDisputes(live(disputesSnap));

  // One batched read for the ranked sellers' display names.
  if (disputes.topSellers.length) {
    const profiles = await db.getAll(...disputes.topSellers.map((s) => db.collection("userProfiles").doc(s.sellerId)));
    profiles.forEach((profile, i) => { disputes.topSellers[i].username = profile.get("username") || null; });
  }

  return {
    orders,
    disputes,
    sellerDebt: summarizeSellerDebt(live(debtsSnap)),
    queues
  };
}

async function loadAdminStats() {
  const nowMs = Date.now();
  const [users, { orders, disputes, sellerDebt, queues }] = await Promise.all([
    loadAuthUserStats(nowMs),
    loadOrderStats(nowMs)
  ]);
  return {
    computedAt: nowMs,
    // stuck has no review page to mirror, so it keeps the live-orders rule.
    needsAction: { ...queues, stuck: orders.stuck },
    users,
    orders,
    disputes,
    sellerDebt
  };
}

app.get("/api/admin/stats", verifyAuth, async (req, res) => {
  if (req.token.admin !== true) {
    return res.status(403).json({ success: false, message: "Admin only" });
  }
  // Response carries buyer emails -- keep it out of browser/proxy caches.
  res.set("Cache-Control", "no-store");

  // Last good numbers (flagged stale) beat an empty dashboard.
  const sendFallback = () => (adminStatsCache.data
    ? res.json({ success: true, stale: true, ...adminStatsCache.data })
    : res.status(500).json({ success: false, message: "Stats unavailable" }));

  if (adminStatsCache.data && Date.now() < adminStatsCache.expiresAt) {
    return res.json({ success: true, ...adminStatsCache.data });
  }
  if (Date.now() < adminStatsCache.retryAt) return sendFallback();

  if (!adminStatsCache.pending) {
    adminStatsCache.pending = withTimeout(loadAdminStats(), ADMIN_STATS_TIMEOUT_MS, "Admin stats");
    adminStatsCache.pendingGeneration = adminStatsGeneration;
  }
  const { pending, pendingGeneration } = adminStatsCache;
  try {
    const data = await pending;
    if (adminStatsCache.pending === pending) adminStatsCache.pending = null;
    // Only cache as fresh if no admin action landed while this was computing.
    if (pendingGeneration === adminStatsGeneration) {
      Object.assign(adminStatsCache, { data, expiresAt: Date.now() + ADMIN_STATS_TTL_MS, retryAt: 0 });
    }
    res.json({ success: true, ...data });
  } catch (error) {
    if (adminStatsCache.pending === pending) adminStatsCache.pending = null;
    adminStatsCache.retryAt = Date.now() + ADMIN_STATS_RETRY_MS;
    console.error("Admin stats failed:", error);
    sendFallback();
  }
});

// Server-mediated on purpose, not a direct client Firestore query like
// authentication-review.js uses for its own list -- `orders` deliberately
// has no Firestore rule at all (default-deny) because it carries buyer PII
// (email, shipping address), the same reasoning behind every
// /api/*-history, *-summary, and by-payment-intent endpoint elsewhere in
// this file. Joins the matching deliveryConfirmations doc per order (same
// doc id, so it's a direct get() rather than a second query) to attach
// rating/comment/photoUrls without exposing the rest of the order.
app.get("/api/admin/delivery-confirmations", verifyAuth, async (req, res) => {
  try {
    if (req.token.admin !== true) {
      return res.status(403).json({ success: false, message: "Admin only" });
    }

    const ordersSnap = await db.collection("orders")
      .where("deliveryConfirmationStatus", "==", "submitted")
      .get();

    const items = await Promise.all(ordersSnap.docs.map(async (orderDoc) => {
      const order = orderDoc.data();
      const confirmationSnap = await db.collection("deliveryConfirmations").doc(orderDoc.id).get();
      const confirmation = confirmationSnap.data() || {};

      return {
        orderId: orderDoc.id,
        itemName: order.item?.name || "Item",
        buyerId: order.buyerId,
        buyerEmail: order.buyerEmail || null,
        rating: confirmation.rating,
        comment: confirmation.comment,
        photoUrls: confirmation.photoUrls || [],
        // Self-ship orders have no carrier-confirmed delivery -- surfacing
        // these lets admin check the carrier's own tracking page before
        // approving payout.
        trackingNumber: order.trackingNumber || null,
        shippingCarrier: order.shippingCarrier || null,
        // Plain millis, not the raw Firestore Timestamp -- res.json() doesn't
        // serialize that back into something toDate()-able on the other end.
        submittedAt: confirmation.updatedAt?.toDate?.().getTime() || null
      };
    }));

    return res.status(200).json({ success: true, items });

  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Same server-mediated reasoning as the confirmations list above -- joins
// orders + disputes (same doc id) instead of a direct client Firestore
// query, since orders carries PII.
app.get("/api/admin/disputes", verifyAuth, async (req, res) => {
  try {
    if (req.token.admin !== true) {
      return res.status(403).json({ success: false, message: "Admin only" });
    }

    const ordersSnap = await db.collection("orders")
      .where("deliveryConfirmationStatus", "==", "disputed")
      .get();

    const items = await Promise.all(ordersSnap.docs.map(async (orderDoc) => {
      const order = orderDoc.data();
      const disputeSnap = await db.collection("disputes").doc(orderDoc.id).get();
      const dispute = disputeSnap.data() || {};

      // Only surface disputes still actually waiting on a decision -- an
      // order can sit at deliveryConfirmationStatus "disputed" forever
      // (it's not advanced by resolution, unlike the confirmation path),
      // so the dispute doc's own status is what tells submitted apart from
      // already-resolved.
      if (dispute.status !== "submitted") return null;

      return {
        orderId: orderDoc.id,
        itemName: order.item?.name || "Item",
        buyerId: order.buyerId,
        buyerEmail: order.buyerEmail || null,
        saleAmount: dispute.saleAmount,
        comment: dispute.comment,
        photoUrls: dispute.photoUrls || [],
        trackingNumber: order.trackingNumber || null,
        shippingCarrier: order.shippingCarrier || null,
        submittedAt: dispute.createdAt?.toDate?.().getTime() || null
      };
    }));

    return res.status(200).json({ success: true, items: items.filter(Boolean) });

  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Same server-mediated reasoning as the two lists above -- orders carries
// PII, so this joins orders + orderAuthenticationPhotos server-side instead
// of a direct client query. Primary source is orders at
// pending_authentication; an order that hasn't had photos submitted yet is
// correctly excluded by filtering out anything whose joined doc isn't
// "submitted" (same pattern as the disputes list above).
app.get("/api/admin/order-authentications", verifyAuth, async (req, res) => {
  try {
    if (req.token.admin !== true) {
      return res.status(403).json({ success: false, message: "Admin only" });
    }

    const ordersSnap = await db.collection("orders")
      .where("fulfillmentStatus", "==", "pending_authentication")
      .get();

    const items = (await Promise.all(ordersSnap.docs.map(async (orderDoc) => {
      const order = orderDoc.data();
      const photosSnap = await db.collection("orderAuthenticationPhotos").doc(orderDoc.id).get();
      const photos = photosSnap.data();

      if (!photos || photos.status !== "submitted") return null;

      return {
        orderId: orderDoc.id,
        itemName: order.item?.name || "Item",
        itemBrand: order.item?.brand || null,
        buyerId: order.buyerId,
        sellerId: order.sellerId,
        subtotal: order.subtotal,
        photoUrls: photos.photoUrls || [],
        submittedAt: photos.updatedAt?.toDate?.().getTime() || null
      };
    }))).filter(Boolean);

    return res.status(200).json({ success: true, items });

  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

const ORDER_AUTHENTICATION_DECISIONS = ["passed", "failed"];

// orderId here is the orders collection's Firestore doc id (matches every
// other /api/orders/:id/... route's convention) -- NOT the same as
// order.id, which is the Stripe PaymentIntent id and is what the capture/
// cancel calls below actually need (same distinction dispute/uphold's
// stripe.refunds.create({ payment_intent: order.id }) already relies on).
app.post("/api/admin/order-authentications/:orderId/decision", verifyAuth, async (req, res) => {
  const orderId = req.params.orderId;
  const { decision, reviewerNotes } = req.body;

  if (!ORDER_AUTHENTICATION_DECISIONS.includes(decision)) {
    return res.status(400).json({ success: false, message: `decision must be one of: ${ORDER_AUTHENTICATION_DECISIONS.join(", ")}` });
  }

  try {
    if (req.token.admin !== true) {
      return res.status(403).json({ success: false, message: "Admin only" });
    }

    const orderRef = db.collection("orders").doc(orderId);
    const orderSnap = await orderRef.get();

    if (!orderSnap.exists) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    const order = orderSnap.data();

    if (order.fulfillmentStatus !== "pending_authentication") {
      return res.status(409).json({ success: false, message: `Order is not awaiting an authentication decision (status: ${order.fulfillmentStatus})` });
    }

    const photosRef = db.collection("orderAuthenticationPhotos").doc(orderId);
    const photosSnap = await photosRef.get();

    if (!photosSnap.exists || photosSnap.data().status !== "submitted") {
      return res.status(409).json({ success: false, message: "No submitted photos to review for this order" });
    }

    const itemName = order.item?.name || "your item";

    if (decision === "passed") {
      // Triggers the existing payment_intent.succeeded webhook unchanged --
      // that's what actually flips fulfillmentStatus to "processing",
      // records the tax transaction, bumps listing sale stats, AND already
      // purchases a real ShipStation label unconditionally for prepaid-shipping
      // listings (purchaseShippingLabel, called from inside that same
      // webhook) -- none of that is duplicated here. authenticationStatus is
      // set directly here (not left to the webhook) so the seller's
      // certificate link can appear immediately without racing it.
      await stripe.paymentIntents.capture(order.id);

      await orderRef.update({
        authenticationStatus: "passed",
        authenticationDecidedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });

      await createNotification(
        order.buyerId,
        "order_status",
        "Authentication Passed",
        `Good news -- ${itemName} passed authentication and is being prepared for shipment.`,
        "/profile?tab=purchases"
      );
    } else {
      // Zero-tolerance: void the authorization hold outright, no refund
      // object needed since nothing was ever captured. Nothing listens for
      // payment_intent.canceled, so fulfillmentStatus is set directly here
      // -- same reasoning as dispute/uphold setting "refunded" directly
      // rather than waiting on a webhook.
      await stripe.paymentIntents.cancel(order.id);

      await orderRef.update({
        fulfillmentStatus: "cancelled",
        authenticationStatus: "failed",
        authenticationDecidedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });

      await createNotification(
        order.buyerId,
        "order_status",
        "Authentication Failed",
        `${itemName} did not pass authentication. Your order has been cancelled and the authorization on your card has been released -- you were never charged.`,
        "/profile?tab=purchases"
      );
    }

    await photosRef.update({
      status: decision,
      reviewerNotes: reviewerNotes || null,
      reviewedByUserId: req.token.uid,
      reviewedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    invalidateAdminStats();
    return res.status(200).json({ success: true });

  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Shared by every successful-payout-outcome call site (initial release,
// dispute-reject, and the retry endpoint) -- "succeeded" covers both an
// actual transfer and a payout fully absorbed by outstanding debt, since
// neither needs the retriable-failure handling each caller does
// differently for its own "first attempt" vs "retry" framing.
async function notifySellerPayoutSucceeded(order, payout) {
  const itemName = order.item?.name || "your order";

  if (payout.status === "absorbed_by_debt") {
    await createNotification(
      order.sellerId,
      "order_status",
      "Payout Applied to Balance Owed",
      `Your $${payout.debtApplied} payout for ${itemName} was fully applied to an outstanding return-shipping charge. No funds were transferred this time.`,
      "/profile?tab=selling"
    );
    return;
  }

  const debtNote = Number(payout.debtApplied) > 0 ? ` ($${payout.debtApplied} was deducted for a prior return-shipping charge)` : "";
  await createNotification(
    order.sellerId,
    "order_status",
    "Payout Released",
    `Your payout of $${payout.amount} for ${itemName} has been sent.${debtNote}`,
    "/profile?tab=selling"
  );
}

// Rolls a delivery confirmation's rating into the seller's public-profile
// stats (running average + count + per-star breakdown) once that
// confirmation is fully admin-reviewed and confirmed good -- direct
// approval, or a dispute resolved in the seller's favor (both call this via
// approveDeliveryAndReleasePayout below). Deliberately never called from
// dispute/uphold: whether a refunded, upheld-dispute order's original
// rating should still count against the seller is a separate, more
// contestable call than "aggregate ratings exist at all," left for a later
// decision instead of assumed here.
async function applyDeliveryRatingToSellerProfile(sellerId, orderId) {
  const confirmationSnap = await db.collection("deliveryConfirmations").doc(orderId).get();
  const rating = confirmationSnap.data()?.rating;

  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return;

  const profileRef = db.collection("userProfiles").doc(sellerId);

  await db.runTransaction(async (tx) => {
    const profileSnap = await tx.get(profileRef);
    if (!profileSnap.exists) return;

    const profile = profileSnap.data();
    const metrics = profile.ratings?.metrics || { averageRating: 0, totalRatings: 0 };
    const ratingCount = profile.ratings?.ratingCount || {};

    const newTotal = metrics.totalRatings + 1;
    // Rounded here (the one place this is computed) rather than left as a
    // raw repeating-decimal float -- product.js/sellerProfile.js/reviews.js
    // all just display stats.rating directly, no formatting of their own.
    const newAverage = parseFloat(
      (((metrics.averageRating * metrics.totalRatings) + rating) / newTotal).toFixed(1)
    );

    tx.update(profileRef, {
      "ratings.metrics.totalRatings": newTotal,
      "ratings.metrics.averageRating": newAverage,
      [`ratings.ratingCount.${rating}`]: (ratingCount[rating] || 0) + 1,
      "stats.rating": newAverage,
    });
  });
}

// Shared by the approve endpoint below and the dispute-reject endpoint --
// both end the same way: deliveryConfirmationStatus -> "approved", attempt
// the payout, notify the seller either way. Advances regardless of whether
// the payout itself succeeds; a stalled transfer is a retriable ops
// problem (see the retry endpoints), not a reason to leave the record
// stuck mid-review.
async function approveDeliveryAndReleasePayout(order, orderId, docRef) {
  await docRef.update({
    deliveryConfirmationStatus: "approved",
    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  });

  // Best-effort, same reasoning as the tax-transaction record and admin
  // notifications elsewhere in this file -- a rating-aggregation failure
  // shouldn't block the actual payout, which is the critical path here.
  await applyDeliveryRatingToSellerProfile(order.sellerId, orderId).catch((error) => {
    console.error(`Failed to apply delivery rating to seller profile for order ${orderId}:`, error);
  });

  // Trusted Seller badge threshold (see /api/sellers/:id/public-profile).
  // This function is the only path that reaches a clean "approved" close --
  // direct approve or a dispute resolved in the seller's favor -- so a
  // refunded or upheld-dispute order (handled by dispute/uphold instead)
  // never increments this. Fire-and-forget, same pattern as salesCount below.
  db.collection("userProfiles").doc(order.sellerId)
    .update({ cleanSalesCount: admin.firestore.FieldValue.increment(1) })
    .catch((error) => console.error(`Failed to increment cleanSalesCount for seller ${order.sellerId}:`, error));

  const payout = await releasePayoutToSeller(order, orderId);
  const itemName = order.item?.name || "your order";

  if (payout.status === "transferred" || payout.status === "absorbed_by_debt") {
    await notifySellerPayoutSucceeded(order, payout);
  } else {
    console.error(`payout for order ${orderId} failed to release: ${payout.payoutHoldReason}${payout.lastError ? ` (${payout.lastError})` : ""}`);

    // connect_account_not_ready is actionable by the seller (finish
    // onboarding and it'll resolve itself on retry); stripe_error is not
    // -- an insufficient-balance or API failure is an ops problem, not
    // something telling the seller to "fix their account" would help.
    const notification = payout.payoutHoldReason === "connect_account_not_ready"
      ? {
          title: "Payout Setup Needed",
          message: `Complete your seller payout setup to receive your $${payout.amount} payment for ${itemName}.`
        }
      : {
          title: "Payout Delayed",
          message: `Your $${payout.amount} payout for ${itemName} is delayed. Our team has been notified and is looking into it.`
        };

    await createNotification(
      order.sellerId,
      "order_status",
      notification.title,
      notification.message,
      "/profile?tab=selling"
    );
  }

  return payout;
}

// Admin/support approves a buyer's submitted delivery confirmation. This is
// deliberately separate from resolving a dispute (disputed -> upheld/
// rejected below) -- that's a different review queue with a refund path
// as one of its two outcomes, not just a payout.
app.post("/api/orders/:id/delivery-confirmation/approve", verifyAuth, async (req, res) => {
  try {
    if (req.token.admin !== true) {
      return res.status(403).json({ success: false, message: "Admin only" });
    }

    const orderId = req.params.id;
    const docRef = db.collection("orders").doc(orderId);
    const docSnap = await docRef.get();

    if (!docSnap.exists) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    const order = docSnap.data();

    if (order.deliveryConfirmationStatus !== "submitted") {
      return res.status(409).json({ success: false, message: `Cannot approve from status "${order.deliveryConfirmationStatus}"` });
    }

    await db.collection("deliveryConfirmations").doc(orderId).update({
      status: "approved",
      reviewedByUserId: req.token.uid,
      reviewedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    const payout = await approveDeliveryAndReleasePayout(order, orderId, docRef);

    invalidateAdminStats();
    return res.status(200).json({ success: true, payout });

  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Once deliveryConfirmationStatus reaches "approved" it's terminal for the
// approve endpoint above -- it can't be called again to try the transfer a
// second time. This is the only way a failed payout (e.g. seller finished
// Connect onboarding after the first attempt) gets moving again. Server-
// mediated for the same PII reason as the list endpoint below.
app.get("/api/admin/failed-payouts", verifyAuth, async (req, res) => {
  try {
    if (req.token.admin !== true) {
      return res.status(403).json({ success: false, message: "Admin only" });
    }

    const payoutsSnap = await db.collection("payouts")
      .where("status", "==", "failed")
      .get();

    const items = await Promise.all(payoutsSnap.docs.map(async (payoutDoc) => {
      const payout = payoutDoc.data();
      const orderSnap = await db.collection("orders").doc(payoutDoc.id).get();
      const order = orderSnap.data() || {};

      return {
        orderId: payoutDoc.id,
        itemName: order.item?.name || "Item",
        buyerId: order.buyerId,
        sellerId: payout.sellerId,
        amount: payout.amount,
        payoutHoldReason: payout.payoutHoldReason,
        lastError: payout.lastError,
        attemptedAt: payout.attemptedAt?.toDate?.().getTime() || null
      };
    }));

    return res.status(200).json({ success: true, items });

  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Prepaid-label orders still in transit -- the admin fallback for a carrier
// "delivered" event that never reached /webhooks/shipstation (ShipStation
// drops an event after 3 failed attempts). Server-mediated for the same PII
// reasoning as the lists above.
app.get("/api/admin/in-transit-orders", verifyAuth, async (req, res) => {
  try {
    if (req.token.admin !== true) {
      return res.status(403).json({ success: false, message: "Admin only" });
    }

    // Only the fields used below -- keeps every shipped order's address and
    // tracking history out of memory. Same read count; no index needed.
    const ordersSnap = await db.collection("orders")
      .where("fulfillmentStatus", "==", "shipped")
      .select("shipstationLabelId", "item.name", "buyerId", "buyerEmail", "trackingNumber", "shippingCarrier",
        "trackingStatusCode", "trackingStatusDescription", "shippedAt", "trackingUpdatedAt")
      .get();

    const items = ordersSnap.docs
      .filter((orderDoc) => orderDoc.data().shipstationLabelId)
      .map((orderDoc) => {
        const order = orderDoc.data();
        return {
          orderId: orderDoc.id,
          itemName: order.item?.name || "Item",
          buyerId: order.buyerId,
          buyerEmail: order.buyerEmail || null,
          trackingNumber: order.trackingNumber || null,
          shippingCarrier: order.shippingCarrier || null,
          trackingStatusCode: order.trackingStatusCode || null,
          trackingStatusDescription: order.trackingStatusDescription || null,
          shippedAt: order.shippedAt?.toDate?.().getTime() || null,
          trackingUpdatedAt: order.trackingUpdatedAt?.toDate?.().getTime() || null
        };
      });

    return res.status(200).json({ success: true, items });

  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

app.post("/api/admin/orders/:id/mark-delivered", verifyAuth, async (req, res) => {
  try {
    if (req.token.admin !== true) {
      return res.status(403).json({ success: false, message: "Admin only" });
    }

    const { result, order } = await markOrderDelivered(db.collection("orders").doc(req.params.id), { source: "admin" });

    if (result === "delivered") {
      invalidateAdminStats();
      return res.status(200).json({ success: true, message: "Order marked delivered" });
    }
    if (result === "already_delivered") {
      return res.status(200).json({ success: true, alreadyDelivered: true, message: "Order was already delivered" });
    }
    if (result === "not_found") {
      return res.status(404).json({ success: false, message: "Order not found" });
    }
    return res.status(409).json({ success: false, message: `Cannot mark "delivered" from "${order.fulfillmentStatus}"` });

  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Re-runs releasePayoutToSeller for an order whose payout previously failed
// -- same function the approve endpoint calls, just callable again without
// needing deliveryConfirmationStatus to still be "submitted".
app.post("/api/orders/:id/payout/retry", verifyAuth, async (req, res) => {
  try {
    if (req.token.admin !== true) {
      return res.status(403).json({ success: false, message: "Admin only" });
    }

    const orderId = req.params.id;
    const [orderSnap, payoutSnap] = await Promise.all([
      db.collection("orders").doc(orderId).get(),
      db.collection("payouts").doc(orderId).get()
    ]);

    if (!orderSnap.exists) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }
    if (!payoutSnap.exists || payoutSnap.data().status !== "failed") {
      return res.status(409).json({ success: false, message: "No failed payout to retry for this order" });
    }

    const order = orderSnap.data();
    const payout = await releasePayoutToSeller(order, orderId);

    if (payout.status === "transferred" || payout.status === "absorbed_by_debt") {
      await notifySellerPayoutSucceeded(order, payout);
    } else {
      // Already notified once on the original failure -- avoid re-notifying
      // the seller on every retry attempt that still fails, just log it.
      console.error(`payout retry for order ${orderId} failed again: ${payout.payoutHoldReason}${payout.lastError ? ` (${payout.lastError})` : ""}`);
    }

    invalidateAdminStats();
    return res.status(200).json({ success: true, payout });

  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Buyer reports a problem instead of confirming -- separate from the review
// path above (no rating; the comment carries the signal since there isn't
// one), goes to admin review with the payout still on hold rather than a
// star rating being auto-approved.
app.post("/api/orders/:id/dispute", verifyAuth, async (req, res) => {
  try {
    const { comment, photoUrls } = req.body;

    if (!comment || typeof comment !== "string" || !comment.trim()) {
      return res.status(400).json({ success: false, message: "Describe the problem to continue" });
    }
    if (!Array.isArray(photoUrls) || photoUrls.length === 0) {
      return res.status(400).json({ success: false, message: "Upload at least one photo to continue" });
    }

    const loaded = await loadOrderForBuyerConfirmation(req, res);
    if (!loaded) return;
    const { order, docRef } = loaded;

    const orderId = req.params.id;

    // Snapshotted at report time -- this is meant to stand on its own as a
    // support/audit record even if the order itself changes state later.
    await db.collection("disputes").doc(orderId).set({
      orderId,
      buyerId: order.buyerId,
      sellerId: order.sellerId,
      listingId: order.listingId || null,
      saleAmount: order.subtotal || null,
      comment: comment.trim(),
      photoUrls,
      status: "submitted",
      reviewedByUserId: null,
      reviewedAt: null,
      refundId: null,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    await docRef.update({
      deliveryConfirmationStatus: "disputed",
      deliveryConfirmedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    const itemName = order.item?.name || "your order";
    await createNotification(
      order.sellerId,
      "order_status",
      "Problem Reported",
      `The buyer reported a problem with ${itemName}. Our team will review it.`,
      "/profile?tab=selling"
    );

    invalidateAdminStats();
    return res.status(200).json({ success: true, message: "Thank you! Our support team will review the problem and email you on the next step." });

  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Shared by both dispute-resolution endpoints below -- loads the order and
// its dispute doc, confirms the caller is admin, and confirms there's
// actually a submitted dispute waiting on a decision.
async function loadDisputeForResolution(req, res) {
  const orderId = req.params.id;

  if (req.token.admin !== true) {
    res.status(403).json({ success: false, message: "Admin only" });
    return null;
  }

  const docRef = db.collection("orders").doc(orderId);
  const docSnap = await docRef.get();

  if (!docSnap.exists) {
    res.status(404).json({ success: false, message: "Order not found" });
    return null;
  }

  const order = docSnap.data();

  if (order.deliveryConfirmationStatus !== "disputed") {
    res.status(409).json({ success: false, message: `Cannot resolve a dispute from status "${order.deliveryConfirmationStatus}"` });
    return null;
  }

  const disputeRef = db.collection("disputes").doc(orderId);
  const disputeSnap = await disputeRef.get();

  if (!disputeSnap.exists || disputeSnap.data().status !== "submitted") {
    res.status(409).json({ success: false, message: "No submitted dispute to resolve for this order" });
    return null;
  }

  return { order, orderId, docRef, disputeRef };
}

// Admin sides with the buyer -- refunds the full original charge and closes
// the order out with no payout. Safe to refund the whole PaymentIntent:
// separate charges & transfers means nothing has been sent to the seller
// for a disputed order yet, the full amount is still sitting in Hexxo's own
// Stripe balance.
app.post("/api/orders/:id/dispute/uphold", verifyAuth, async (req, res) => {
  try {
    const { returnShippingCost } = req.body;

    if (typeof returnShippingCost !== "number" || !Number.isFinite(returnShippingCost) || returnShippingCost < 0) {
      return res.status(400).json({ success: false, message: "returnShippingCost must be a non-negative number" });
    }

    const loaded = await loadDisputeForResolution(req, res);
    if (!loaded) return;
    const { order, orderId, docRef, disputeRef } = loaded;

    const refund = await stripe.refunds.create({ payment_intent: order.id });

    await disputeRef.update({
      status: "upheld",
      reviewedByUserId: req.token.uid,
      reviewedAt: admin.firestore.FieldValue.serverTimestamp(),
      refundId: refund.id,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    // A refunded sale shouldn't leave the shop owed commission on it -- this
    // is the only stripe.refunds.create call site in the app right now, so
    // this is the one place that needs to flag it.
    try {
      const redemptionsSnap = await db.collection("redemptions").where("orderId", "==", orderId).get();
      await Promise.all(redemptionsSnap.docs.map((doc) => doc.ref.update({ refunded: true })));
    } catch (err) {
      console.error(`Failed to flag redemptions as refunded for order ${orderId}:`, err.message);
    }

    // deliveryConfirmationStatus stays "disputed" -- it marks which path
    // this order took, not the money outcome. fulfillmentStatus carries the
    // outcome instead, so the two concerns don't get overloaded onto one
    // field (same reasoning as keeping payoutHoldReason off Orders entirely
    // back when the data model was designed).
    await docRef.update({
      fulfillmentStatus: "refunded",
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    // No real courier-rate integration for return shipping yet (would need
    // parcel dimensions this app doesn't capture anywhere at listing
    // creation) -- admin enters the cost manually here instead. Only
    // recorded as debt if actually > 0, so a dispute upheld with no return
    // shipment involved doesn't leave a pointless $0 ledger entry.
    if (returnShippingCost > 0) {
      await db.collection("sellerDebts").doc(orderId).set({
        sellerId: order.sellerId,
        orderId,
        reason: "return_shipping",
        amount: returnShippingCost.toFixed(2),
        remainingAmount: returnShippingCost.toFixed(2),
        status: "outstanding",
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        settledAt: null
      });
    }

    const itemName = order.item?.name || "your order";

    await createNotification(
      order.buyerId,
      "order_status",
      "Refund Processed",
      `Your refund for ${itemName} is being processed and should appear in 5-10 business days.`,
      "/profile?tab=purchases"
    );

    const sellerMessage = returnShippingCost > 0
      ? `${itemName} was found not as described. The item will be shipped back to you at your cost -- $${returnShippingCost.toFixed(2)} for return shipping will be deducted from your next payout.`
      : `A reported problem with ${itemName} was upheld. The buyer has been refunded and no payout will be issued for this order.`;

    await createNotification(
      order.sellerId,
      "order_status",
      "Dispute Upheld",
      sellerMessage,
      "/profile?tab=selling"
    );

    invalidateAdminStats();
    return res.status(200).json({ success: true, refund: { id: refund.id, status: refund.status } });

  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Admin sides with the seller -- releases the payout exactly as if the
// buyer had approved a normal delivery confirmation, via the same shared
// helper the approve endpoint uses.
app.post("/api/orders/:id/dispute/reject", verifyAuth, async (req, res) => {
  try {
    const loaded = await loadDisputeForResolution(req, res);
    if (!loaded) return;
    const { order, orderId, docRef, disputeRef } = loaded;

    await disputeRef.update({
      status: "rejected",
      reviewedByUserId: req.token.uid,
      reviewedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    const payout = await approveDeliveryAndReleasePayout(order, orderId, docRef);

    const itemName = order.item?.name || "your order";
    await createNotification(
      order.buyerId,
      "order_status",
      "Dispute Reviewed",
      `Your reported issue for ${itemName} was reviewed. The seller's payout has been released.`,
      "/profile?tab=purchases"
    );

    invalidateAdminStats();
    return res.status(200).json({ success: true, payout });

  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// delete entire product
app.delete("/products/:id", verifyAuth, async (req, res) => {
    const docId = req.params.id;

    try {
      const docRef = await db.collection("listings").doc(docId).get();
      if (!docRef.exists) return res.status(404).json({ success: false, message: "No document found!"});

      if (req.token.uid === docRef.data().userId) {
        if (docRef.get('reservedQuantity') > 0) return res.status(409).json({message: 'Checkout in progress'});
        // A reservation created after the read must prevent deletion.
        await docRef.ref.delete({ lastUpdateTime: docRef.updateTime });
        const images = docRef.data().images || [];
        await Promise.all(images.map(image =>
          admin.storage().bucket().file(image.path).delete()
            .catch(error => console.error('Listing image cleanup failed', error.message))
        ));

        return res.status(200).json({success: true, message: "Document successfully deleted"})
      } else {
        return res.status(403).json({ success: false, message: "Not authorize"})
      }
    } catch (error) {
      return res.status(500).json({success: false, message: error.message })
    }
});

app.delete("/orders/:id", verifyAuth, async (req, res) => {
  try {
    const docId = req.params.id;
    const { reason } = req.body || {};

    const docRef = await db.collection("orders").doc(docId).get();
    if (!docRef.exists) {
      return res.status(404).json({ success: false, message: "Document not found!" });
    }

    const order = docRef.data();

    const isBuyer = req.token.uid === order.buyerId;
    const isSeller = req.token.uid === order.sellerId;
    const isAdmin = req.token.admin === true;

    if (isBuyer || isSeller || isAdmin) {
      // Cancellation is only meaningful before the item has actually shipped
      // -- once it's shipped/delivered/already cancelled, "cancel" no longer
      // makes sense as an action.
      //
      // Checked inside a transaction, not against `order` above: a carrier
      // webhook can move the order to "shipped" between that read and this
      // write, and cancelling a package that's already with the carrier
      // would refund an item that's on its way to the buyer.
      const cancellable = ['pending', 'processing'];
      const cancelledBy = isAdmin ? "admin" : isSeller ? "seller" : "buyer";

      const { cancelled, currentStatus } = await db.runTransaction(async (tx) => {
        const fresh = (await tx.get(docRef.ref)).data();
        if (!cancellable.includes(fresh.fulfillmentStatus)) {
          return { cancelled: false, currentStatus: fresh.fulfillmentStatus };
        }

        tx.update(docRef.ref, {
          fulfillmentStatus: "cancelled",
          cancelledBy,
          ...(isAdmin && reason ? { cancellationReason: reason } : {}),
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
        return { cancelled: true, currentStatus: "cancelled" };
      });

      if (!cancelled && currentStatus === "shipped") {
        return res.status(409).json({ success: false, message: "This order has already shipped and can't be cancelled." });
      }

      if (cancelled) {

        const itemName = order.item?.name || "your item";
        const message = isAdmin && reason
          ? `Your order for ${itemName} was cancelled by support: ${reason}`
          : `Your order for ${itemName} was cancelled.`;

        await createNotification(
          order.buyerId,
          "order_status",
          "Order Cancelled",
          message,
          "/profile?tab=purchases"
        );

        return res.status(200).json({ success: true, message: "Order has been cancelled!" })
      }

       return res.status(409).json({ success: false, message: "Order is locked!" })

    } else {
      return res.status(403).json({success: false, message: "Role type not found!" })
    }

  } catch (err) {
    res.status(500).json({success: false, message: `Internal server error: ${err.message}`})
  }
})

app.get('/countries', async (req, res) => {
    try {
      const response = await fetch('https://countriesnow.space/api/v0.1/countries');
      const data = await response.json();
      return res.json(data)
    } catch (error) {
      res.status(500).json({request: false, errMsg: error.message})
    }
})

app.get('/states', async (req, res) => {
  try {
    const response = await fetch('https://countriesnow.space/api/v0.1/countries/states');
      
      const states = await response.json();
      return res.json(states)
  } catch (error) {
    res.status(500).json({request: fail, errMsg: error.message})
  }
  
})



// checkout
app.post("/create-checkout-session", verifyAuth, async (req, res) => {
  const { priceData } = req.body;
  try {
    const key = process.env.STRIPE_PUBLISHABLE_KEY;
    // Never serialize a secret, even if deployment variables were mixed up.
    const prefix = stripeLive ? "pk_live_" : "pk_test_";
    if ((key && !key.startsWith(prefix)) || (!stripeLive && !key)) {
      return res.status(503).json({ error: "Stripe checkout mode is not configured" });
    }

    const item = priceData[0];
    const isAuthPayment = item.itemType === 'authentication';
    // Test Stripe accounts share production Firestore unless the emulator is active.
    const holdStock = !isAuthPayment && (stripeLive || Boolean(process.env.FIRESTORE_EMULATOR_HOST));

    // Mandatory, not a buyer choice -- authentication triggers purely off
    // server-recomputed eligibility. item.authenticationRequested (or any
    // other client-sent flag) is never consulted here: a buyer sending a
    // manipulated request to skip mandatory authentication on a genuinely
    // eligible item must not be able to, so this can't depend on anything
    // the client provides, not even as one half of an AND.
    let authenticationRequested = false;
    let listing, pricing;
    if (!isAuthPayment) {
      if (typeof item.listingId !== 'string' || !/^[\w-]{1,128}$/.test(item.listingId)) {
        return res.status(400).json({ error: "Listing required" });
      }
      await inventory.releaseOwn(db, stripe, item.listingId, req.token.uid, stripeLive);
      listing = (await db.collection("listings").doc(item.listingId).get()).data();
      if (!listing) return res.status(404).json({ error: "Listing not found" });
      if (listing.userId === req.token.uid) return res.status(400).json({ error: "Cannot buy your own listing" });
      // The check that counts: every item payment starts here.
      if (!isReleaseLive(listing)) return res.status(403).json({ error: NOT_RELEASED_MESSAGE });
      if (!canPurchase(listing)) return res.status(409).json({message: 'Item unavailable'});
      authenticationRequested = isAuthenticationEligible(listing);
      pricing = await computePromoPricing(listing, req.token.uid);
    }

    // Authentication payments carry no seller/listing/shipping -- tagging
    // item_type here is what lets the webhook branch to the
    // authenticationRequests update instead of creating an `orders` doc.
    const metadata = isAuthPayment
      ? {
          item_type: 'authentication',
          buyer_id: req.token.uid,
          buyer_email: item.buyerEmail,
          auth_request_id: item.authRequestId,
          item: JSON.stringify({
            name: item.productName,
            category: item.category,
            tier: item.tier?.name,
            cost: item.cost
          })
        }
      : {
          buyer_id: req.token.uid,
          buyer_email: item.buyerEmail,
          seller_id: listing.userId,
          listing_id: item.listingId,
          ...(holdStock ? { inventory_hold: "1" } : {}),
          // Always 0 -- the buyer is never charged for shipping (see
          // /order-summary and /tax/calculate). A Hexxo prepaid label's cost
          // is deducted from the seller's payout instead, via the
          // sellerDebts entry purchaseShippingLabel creates.
          shipping_cost: 0,
          shipping_from: item.shippingFrom,
          authentication_requested: String(authenticationRequested),
          // Name, size and brand come from the listing: sales history matches on them.
          ...listingPaymentMetadata({
            name: listing.productName,
            size: listing.size,
            brand: listing.brand,
            image: item.image
          }, pricing, 0)
        };

    const amount = isAuthPayment ? item.price : (pricing.listingPrice + pricing.marketplaceFee).toFixed(2);
    const paymentIntent = await stripe.paymentIntents.create({
      amount: Math.round(amount * 100),
      currency: 'usd',
      payment_method_types: ['card'],
      // Authentication-opted orders authorize the card without capturing --
      // money only actually moves once admin passes the item (capture) or
      // never at all if it fails (cancel/void). Normal purchases keep
      // capturing immediately, unchanged.
      ...(authenticationRequested ? { capture_method: 'manual' } : {}),
      metadata,
    });

    // Never give the browser a confirmable payment until it owns a unit.
    if (paymentIntent.livemode !== stripeLive) {
      await stripe.paymentIntents.cancel(paymentIntent.id);
      throw new Error('Unexpected payment mode');
    }
    if (holdStock && !await inventory.reserve(db, paymentIntent, listing.listingPrice)) {
      await stripe.paymentIntents.cancel(paymentIntent.id);
      return res.status(409).json({message: 'Item unavailable'});
    }
    res.json({ clientSecret: paymentIntent.client_secret, livemode: paymentIntent.livemode, publishableKey: key });
  } catch (error) {
        console.error(error);
        res.status(500).json({ error: error.message });
    }
})

// Sent as the buyer leaves checkout, so the item goes straight back on sale.
// If it never arrives, the 15-minute hold runs out as before.
app.post('/checkout/release', verifyAuth, async (req, res) => {
  const { paymentIntentId } = req.body;
  if (typeof paymentIntentId !== 'string' || !/^pi_\w{1,128}$/.test(paymentIntentId)) return res.sendStatus(400);
  try {
    await inventory.releaseCheckout(db, stripe, paymentIntentId, req.token.uid, stripeLive);
    res.sendStatus(204);
  } catch (error) {
    console.error('Checkout hold not released', paymentIntentId, error.message);
    res.sendStatus(500);
  }
});

app.get('/checkout/session', async (req, res) => {
    const { sessionId } = req.query;
    console.log('session id:', sessionId);

    let isPaid = false;

    try{
      const session = await stripe.checkout.sessions.retrieve(sessionId);

      isPaid = session.payment_status === 'paid';

      if(!isPaid) {
        return res.status(400).json( {status: "unpaid"} )
      }

      return res.json({
        id: session.id,
        orderDate: session.created,
        email: session.customer_email,
        shippingAddress: session.shipping_details,
        shippingCost: session.shipping_cost,
        subtotalAmount: session.amount_subtotal,
      })

    } catch (error)  {
      res.status(500).json({error: "Interval server error" })
    }
    
})

// Listing estimates and checkout both read the seller's current allowance.
// Only successful payment consumes it, in the order transaction below.
async function getSellerPromotion(sellerId) {
  const now = Date.now();
  const in2027 = now >= ZERO_FEE_2027_START_MS && now < ZERO_FEE_2027_END_MS;
  const [profile, promo] = await Promise.all([
    db.collection('userProfiles').doc(sellerId).get(),
    in2027 ? zeroFeeSnapshot.getPromo(sellerId) : null
  ]);
  const seller = profile.data();
  const codeWaiver = !!(seller?.promoCodeValid && seller.sellerFeeWaiversRemaining > 0);
  let remainingCents = 0;
  if (!codeWaiver && promo?.exists) {
    const { capCents, waivedSalesCents } = promo.data();
    if (!Number.isSafeInteger(capCents) || capCents < 0 ||
        !Number.isSafeInteger(waivedSalesCents) || waivedSalesCents < 0) {
      throw new Error('Invalid promo allowance');
    }
    remainingCents = Math.max(0, capCents - waivedSalesCents);
  }
  return { codeWaiver, remainingCents, enrollmentOpen: now < ZERO_FEE_2027_START_MS };
}

app.get('/seller/promotion', verifyAuth, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    res.json(await getSellerPromotion(req.token.uid));
  } catch (error) {
    console.error('Seller promotion lookup failed:', error.message);
    res.status(503).json({ error: 'Could not check seller promotion' });
  }
});

// Use the same quote when opening checkout and when the address finalizes tax.
function listingPaymentMetadata(item, pricing, salesTax) {
  return {
    item: JSON.stringify({
      ...item, salesTax,
      marketplaceFee: Number(pricing.marketplaceFee.toFixed(2)),
      sellerFee: Number(pricing.sellerFee.toFixed(2)),
      listingPrice: Number(pricing.listingPrice.toFixed(2)),
      ...(pricing.welcomeCents ? { welcomeCents: pricing.welcomeCents } : {}),
      originalPrice: pricing.originalPrice,
      promoDiscountApplied: pricing.promoDiscountApplied
    }),
    promo_fee_waived: String(pricing.promoFeeWaived),
    promo_discount_applied: String(pricing.promoDiscountApplied),
    zero_fee_2027_waived_cents: String(pricing.zeroFee2027WaivedCents)
  };
}

async function computePromoPricing(listing, buyerId, welcome = false) {
  const [{ codeWaiver: promoFeeWaived, remainingCents }, buyerProfileSnap] = await Promise.all([
    getSellerPromotion(listing.userId),
    db.collection('userProfiles').doc(buyerId).get()
  ]);
  const buyerProfile = buyerProfileSnap.exists ? buyerProfileSnap.data() : null;
  const promoDiscountApplied = !welcome && !!(buyerProfile?.promoCodeValid && buyerProfile.buyerDiscountRemaining > 0);

  const listingPrice = promoDiscountApplied
    ? listing.listingPrice * (1 - PROMO_BUYER_DISCOUNT_RATE)
    : listing.listingPrice;

  const welcomeCents = welcome ? Math.round(Math.round(listingPrice * 100) * 0.05) : 0;
  const buyerPrice = welcome ? (Math.round(listingPrice * 100) - welcomeCents) / 100 : listingPrice;
  const marketplaceFee = promoFeeWaived ? 0 : welcome
    ? Math.round(buyerPrice * 100 * MARKETPLACE_FEE_RATE) / 100
    : MARKETPLACE_FEE_RATE * listingPrice;
  // Legacy codes waive both sides. The 2027 allowance only covers seller fees.
  // The webhook allocates against the two-decimal price stored in metadata.
  const priceCents = Math.round(Number(listingPrice.toFixed(2)) * 100);
  const zeroFee2027WaivedCents = Math.min(priceCents, remainingCents);
  // Match the payment transaction's cent rounding on partial waivers.
  const sellerFee = zeroFee2027WaivedCents > 0
    ? Math.round((priceCents - zeroFee2027WaivedCents) * MARKETPLACE_FEE_RATE) / 100
    : welcome && !promoFeeWaived ? Math.round(priceCents * MARKETPLACE_FEE_RATE) / 100 : marketplaceFee;

  return { listingPrice: buyerPrice, welcomeCents, originalPrice: listing.listingPrice, marketplaceFee, sellerFee,
    zeroFee2027WaivedCents, promoFeeWaived, promoDiscountApplied };
}

app.post("/order-summary", verifyAuth, async(req, res) => {
    const { listingId, authRequestId } = req.body;
    // console.log('id', listingId)

    try {
      // Authentication requests are a flat tier-cost service fee -- no
      // seller, no shipping, no marketplace fee, so this is its own branch
      // rather than shoehorning it into the listing-priced math below.
      if (authRequestId) {
        const requestRef = await db.collection("authenticationRequests").doc(authRequestId).get();

        if (!requestRef.exists) {
          return res.status(404).json({ success: false, message: "Authentication request not found" });
        }

        const request = requestRef.data();

        if (request.userId !== req.token.uid) {
          return res.status(403).json({ success: false, message: "Not authorized for this request" });
        }

        const cost = request.tierSelection?.cost ?? request.price ?? 0;

        return res.status(200).json({
          marketplaceFee: 0,
          price: cost,
          tax: 0,
          delivery: 0,
          total: parseFloat(cost.toFixed(2))
        });
      }

      // Checkout loads this first, so a refresh must free the buyer's own hold here too.
      await inventory.releaseOwn(db, stripe, listingId, req.token.uid, stripeLive);
      const docRef = await db.collection("listings").doc(listingId).get();
      const listing = docRef.data();
      if (!listing) return res.status(404).json({message: 'Listing not found'});

      // Same guard as /listings/:id/offers -- a buyer can't purchase their
      // own listing.
      if (listing.userId === req.token.uid) {
        return res.status(400).json({ success: false, message: "You can't purchase your own listing" });
      }
      if (!isReleaseLive(listing)) return res.status(403).json({ success: false, message: NOT_RELEASED_MESSAGE });
      if (!canPurchase(listing)) return res.status(409).json({message: 'Item unavailable'});

      const { listingPrice, marketplaceFee, promoDiscountApplied } = await computePromoPricing(listing, req.token.uid);

      // A Hexxo prepaid label's courier rate is a seller cost, not a buyer
      // one -- it's deducted from the seller's payout (see the sellerDebts
      // entry purchaseShippingLabel creates), never added to what the buyer
      // pays. Self-ship listings were already free to the buyer, so this
      // just makes both paths consistent: delivery is always 0 here.
      const delivery = 0;

      // Real tax depends on the buyer's destination address, which isn't
      // known yet at this point in the flow -- /tax/calculate fills it in
      // once the buyer enters a shipping address on the checkout page.
      return res.status(200).json({
        marketplaceFee: marketplaceFee.toFixed(2),
        price: listingPrice,
        originalPrice: listing.listingPrice,
        promoDiscountApplied: promoDiscountApplied,
        tax: "0.00",
        taxPending: true,
        delivery: delivery,
        total: parseFloat((marketplaceFee + delivery + listingPrice).toFixed(2)),
        authenticationEligible: isAuthenticationEligible(listing),
        authenticated: !!listing.authenticated
      })

    } catch (error) {
      res.status(500).json({success: false, message: `Internal server error: ${error.message}`})
    }
})

// Called once the buyer completes the shipping AddressElement on checkout.
// Recomputes tax off the item price only (never shipping/marketplace fee,
// per policy) and pushes the corrected amount onto the PaymentIntent that
// /create-checkout-session already made, so the mounted Payment Element can
// pick it up via elements.fetchUpdates() before the buyer submits payment.
app.post("/tax/calculate", verifyAuth, async (req, res) => {
  const { paymentIntentId, listingId, address, firstName, lastName, phone } = req.body;
  if (![firstName, lastName, phone].every(value => typeof value === "string" && value.trim())) {
    return res.status(400).json({ success: false, message: "Enter a first name, last name and phone number for delivery." });
  }
  const name = [firstName.trim(), lastName.trim()].join(" ");

  if (!paymentIntentId || !listingId || !address) {
    return res.status(400).json({ success: false, message: "paymentIntentId, listingId, and address are required" });
  }

  try {
    const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId);

    if (paymentIntent.metadata.buyer_id !== req.token.uid) {
      return res.status(403).json({ success: false, message: "Not authorized for this payment" });
    }

    // Recomputed server-side from the listing doc -- never trust a
    // client-supplied price for the tax base.
    const docRef = await db.collection("listings").doc(listingId).get();
    const listing = docRef.data();

    if (!listing) {
      return res.status(404).json({ success: false, message: "Listing not found" });
    }

    // Same guard as /order-summary -- belt-and-suspenders in case this ever
    // gets reached without going through the summary step first.
    if (listing.userId === req.token.uid) {
      return res.status(400).json({ success: false, message: "You can't purchase your own listing" });
    }

    if (paymentIntent.metadata.listing_id !== listingId || paymentIntent.metadata.seller_id !== listing.userId) {
      return res.status(400).json({ success: false, message: "Payment does not match listing" });
    }
    const currentItem = JSON.parse(paymentIntent.metadata.item);
    const code = req.body.welcomeCode;
    if (code && !currentItem.welcomeCents) {
      const reserved = await reserveWelcome(db, stripe, req.token, code, paymentIntent.id, paymentIntent.livemode);
      if (!reserved) return res.status(400).json({
        message: "Check the welcome code and account email. Only first orders qualify."
      });
    }
    // Only a server-written Stripe quote or a successful reservation can grant this.
    const pricing = await computePromoPricing(listing, req.token.uid, !!(currentItem.welcomeCents || code));
    const { listingPrice, marketplaceFee } = pricing;

    // Same reasoning as /order-summary -- the buyer never pays the courier
    // rate, so this stays 0 regardless of shipping method.
    const delivery = 0;

    const calculation = await stripe.tax.calculations.create({
      currency: 'usd',
      line_items: [{
        // Taxed on what the buyer is actually being charged for the item,
        // so a promo discount lowers the tax base along with the price.
        amount: Math.round(listingPrice * 100),
        reference: listingId,
        tax_behavior: 'exclusive',
        tax_code: 'txcd_99999999'
      }],
      customer_details: {
        address: {
          line1: address.line1,
          line2: address.line2 || undefined,
          city: address.city,
          state: address.state,
          postal_code: address.postal_code,
          country: address.country
        },
        address_source: 'shipping'
      }
    });

    const tax = calculation.tax_amount_exclusive / 100;
    const total = parseFloat((marketplaceFee + delivery + tax + listingPrice).toFixed(2));

    // name/phone are carried alongside the address fields here (rather than
    // as separate metadata keys) since buildOrderDataFromPaymentIntent just
    // JSON.parses this whole blob into buyerShippingAddress -- that's what
    // purchaseShippingLabel reads the ship-to name/phone off of later.
    await stripe.paymentIntents.update(paymentIntentId, {
      amount: Math.round(total * 100),
      metadata: {
        tax_calculation_id: calculation.id,
        shipping_to: JSON.stringify({ ...address, name, phone }),
        ...listingPaymentMetadata(currentItem, pricing, tax)
      }
    });

    return res.status(200).json({
      success: true,
      tax: tax.toFixed(2),
      total: total.toFixed(2),
      welcomeCents: pricing.welcomeCents,
      originalPrice: pricing.originalPrice,
      marketplaceFee: marketplaceFee.toFixed(2),
      calculationId: calculation.id
    });

  } catch (error) {
    console.error("Tax calculation failed:", error.message);
    return res.status(502).json({ success: false, message: "We couldn't calculate tax for that address right now. Please try again shortly." });
  }
});

// payment
app.get('/payment/card-details', async (req, res) => {
  const { id } = req.query;
  console.log("lastest charge id:", id);

  try {
    const paymentIntent = await stripe.paymentIntents.retrieve(id, {
      expand: ['latest_charge.payment_method_details']
    });

    const charge = paymentIntent.latest_charge;
    console.log("charge data:",charge)

    return res.json({
      cardType: charge.payment_method_details.card.brand,
      last4: charge.payment_method_details.card.last4
    });

  } catch (err) {
    res.status(500).json({ error:"Interal Server Error", err})
  }
  
});

app.get('/api/payment-methods', verifyAuth, async (req, res) => {
  const uid = req.token.uid;
  console.log("user:", uid);

  try {
    let docRef = await db.collection('userProfiles').doc(uid).get();
    const user = docRef.data();

    if (user.stripeCustomerId) {
      try {
        const paymentMethod = await stripe.paymentMethods.list({
          type: 'card',
          customer: user.stripeCustomerId,
        })

        const pm = {
          paymentMethods: paymentMethod.data.map(m => ({
            id: m.id,
            brand: m.card.brand,
            last4: m.card.last4,
            expMonth:m.card.exp_month,
            expYear: m.card.exp_year
          }))
        }

        return res.json(pm)
      } catch (stripeError) {
        // stripeCustomerId points at a customer from a different Stripe mode
        // (e.g. leftover from test mode after switching to live keys) --
        // treat it the same as "no customer yet" instead of erroring out.
        if (stripeError.code === 'resource_missing') {
          await db.collection('userProfiles').doc(uid).update({ stripeCustomerId: null });
          return res.json({ paymentMethods: [] });
        }
        throw stripeError;
      }
    } else {
      return res.json({paymentMethods: []})
    }
  } catch (error) {
    return res.status(400).json({ error: error.message})
  }
})

app.post('/api/payment-methods/setup-intent', verifyAuth, async (req, res) => {
  const uid = req.token.uid;
  console.log("user:", uid);
  try {
    let docRef = await db.collection('userProfiles').doc(uid).get();
    const user = docRef.data();

    if (user.stripeCustomerId) {
      try {
        const setupIntent = await stripe.setupIntents.create({
          customer: user.stripeCustomerId,
          automatic_payment_methods: { enabled: true }
        })

        return res.json({clientSecret: setupIntent.client_secret})
      } catch (stripeError) {
        // Same stale-customer-id case as GET /api/payment-methods above --
        // fall through to create a fresh customer instead of erroring out.
        if (stripeError.code !== 'resource_missing') throw stripeError;
      }
    }

    const customer = await stripe.customers.create({
      name: user.firstName,
      email: user.email
    });

    docRef = db.collection('userProfiles').doc(uid);
    await docRef.update({
      stripeCustomerId: customer.id
    })

    const s = await stripe.setupIntents.create({
      customer: customer.id,
      automatic_payment_methods: { enabled: true }
    })

    return res.json({clientSecret: s.client_secret})

  } catch (error) {
    return res.status(400).json({ error: error.message})
  }
})

// Maps a v2 Core Account's recipient-transfer capability status onto our
// four-value connectOnboardingStatus enum. Verified against a real sandbox
// account: a brand-new, untouched account already reports status:
// "restricted" with status_details.code "requirements_past_due" -- Stripe
// uses "restricted" for both "never started" and "actively blocked," so
// status alone can't tell those apart. status_details[].resolution can:
// "provide_info" means it's on the seller to finish onboarding (harmless),
// "contact_stripe" means something's actually wrong.
function deriveConnectStatus(account) {
  const transfers = account.configuration?.recipient?.capabilities?.stripe_balance?.stripe_transfers;
  const status = transfers?.status;

  if (status === 'active') {
    return { connectOnboardingStatus: 'complete', connectPayoutsEnabled: true };
  }

  const needsStripe = transfers?.status_details?.some(d => d.resolution === 'contact_stripe');
  if (needsStripe) {
    return { connectOnboardingStatus: 'restricted', connectPayoutsEnabled: false };
  }
  if (status === 'restricted' || status === 'pending') {
    return { connectOnboardingStatus: 'pending', connectPayoutsEnabled: false };
  }
  return { connectOnboardingStatus: 'not_started', connectPayoutsEnabled: false };
}

// Kicks off (or resumes) Stripe Express-style onboarding for a seller via the
// Accounts v2 API -- v1 accounts.create is blocked for new Connect
// integrations on this account. Returns a one-time Account Link URL for the
// frontend to redirect to. No webhook pushes status updates here: v2
// accounts fire "thin events" that need a separate Event Destination setup
// we're deferring, so GET /api/connect/status below polls for status instead.
app.post('/api/connect/onboard', verifyAuth, async (req, res) => {
  const uid = req.token.uid;

  try {
    const docRef = db.collection('userProfiles').doc(uid);
    const docSnap = await docRef.get();
    const user = docSnap.data();

    let accountId = user.stripeConnectAccountId;

    if (accountId) {
      try {
        await stripe.v2.core.accounts.retrieve(accountId);
      } catch (stripeError) {
        // Same stale-id pattern as stripeCustomerId in /api/payment-methods
        // above -- a leftover account id from a different Stripe mode/key
        // should be treated as "no account yet" instead of erroring out.
        if (stripeError.code === 'resource_missing') {
          accountId = null;
        } else {
          throw stripeError;
        }
      }
    }

    if (!accountId) {
      const account = await stripe.v2.core.accounts.create({
        contact_email: user.email,
        dashboard: 'express',
        // Hardcoded to match the rest of the codebase's US-only assumptions
        // (tax calc and pricing are both hardcoded to 'usd' elsewhere) --
        // Stripe's hosted onboarding link collects the seller's actual
        // address/identity details directly, this is just the required hint.
        identity: {
          country: 'us'
        },
        configuration: {
          recipient: {
            capabilities: {
              stripe_balance: {
                stripe_transfers: { requested: true }
              }
            }
          }
        },
        defaults: {
          currency: 'usd',
          // Matches the "Marketplace" business model chosen in the Connect
          // dashboard: Hexxo collects payment and only transfers out once
          // approved, so Hexxo (the platform) is the one on the hook for
          // Stripe fees and any refund/dispute losses, not the seller.
          responsibilities: {
            fees_collector: 'application',
            losses_collector: 'application'
          }
        },
        // For support/debugging lookups in the Stripe dashboard -- actual
        // status comes from polling below, not from this metadata.
        metadata: { firebaseUid: uid }
      });

      accountId = account.id;

      await docRef.update({
        stripeConnectAccountId: accountId,
        connectOnboardingStatus: 'pending',
        connectPayoutsEnabled: false
      });
    }

    const origin = `${req.protocol}://${req.get('host')}`;

    const accountLink = await stripe.accountLinks.create({
      account: accountId,
      // Stripe sends the seller back here if the link expires before they
      // finish -- same destination as return_url since either way the next
      // step is "reload the seller profile and let it re-check status."
      // connect_return=1 lets the client tell "just came back from Stripe"
      // apart from a normal page visit, so it only pays the extra status-
      // recheck delay when it's actually likely to be needed.
      refresh_url: `${origin}/profile?tab=selling&connect_return=1`,
      return_url: `${origin}/profile?tab=selling&connect_return=1`,
      type: 'account_onboarding'
    });

    return res.json({ url: accountLink.url });

  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
});

// Stands in for the account.updated webhook we're not wiring up yet (see
// the onboarding endpoint above) -- polls Stripe directly for this seller's
// current Connect status and syncs it onto userProfiles. Call this whenever
// the seller profile page needs a fresh read, e.g. right after they return
// from onboarding.
app.get('/api/connect/status', verifyAuth, async (req, res) => {
  const uid = req.token.uid;

  try {
    const docRef = db.collection('userProfiles').doc(uid);
    const docSnap = await docRef.get();
    const user = docSnap.data();

    if (!user.stripeConnectAccountId) {
      return res.json({ connectOnboardingStatus: 'not_started', connectPayoutsEnabled: false });
    }

    const account = await stripe.v2.core.accounts.retrieve(user.stripeConnectAccountId, {
      include: ['configuration.recipient']
    });

    const status = deriveConnectStatus(account);

    await docRef.update(status);

    return res.json(status);

  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
});

app.delete('/api/payment-methods/:id', verifyAuth, async (req, res) => {
  const paymentMethodId  = req.params.id;
  const uid  = req.token.uid;
  console.log("card id to delete:", paymentMethodId );
  console.log("payment method:", uid)

  try {
    const docRef = await db.collection('userProfiles').doc(uid).get();
    const firebaseStripeCustomerId = docRef.data().stripeCustomerId;

    try {
      const paymentMethod = await stripe.customers.retrievePaymentMethod(
      firebaseStripeCustomerId,
      paymentMethodId
      );

      console.log("payment user:", paymentMethod)

      const stripeCustomerId = paymentMethod.customer;
      const match = stripeCustomerId === firebaseStripeCustomerId;

      if (match) {
        const deletePaymentMethod = await stripe.paymentMethods.detach(
          paymentMethodId
        )
  
        return res.status(200).json({ message: `stripe payment_methods detach ${deletePaymentMethod.id}`});
      }
    } catch (error) {
      return res.status(403).json({error: error.message})
    }
    
  } catch (error) {
    return res.status(500).json({ error: error.message})
  }
})

// Mirrors ANGLE_REQUIREMENTS in public/js/services/authenticate.js -- just
// the required-angle *count* per category, not the full label list, since
// this only needs to check "enough photos for this category," not render
// anything. Luxury Shoes has no angle table of its own (see that file's
// comment) and reuses Sneakers' count for the same reason.
const REQUIRED_ANGLE_COUNTS = {
  "Trading Cards": 8,
  "Apparel": 5,
  "Sneakers": 8,
  "Bags & Leather Goods": 6,
  "Luxury Shoes": 8,
};

// Authentication requests used to be created with a direct client-side
// addDoc() call (authenticate.js's old submitToFirebase()) -- meaning the
// "upload N required angle photos" rule (ANGLE_REQUIREMENTS/validateStep(3)
// in that file) was purely a client-side check, trivially skippable by
// editing the running JS or calling Firestore directly. This recomputes the
// required count for the declared category server-side and rejects a
// request that doesn't actually meet it, instead of trusting the client's
// own image array length.
app.post("/authentication-requests", verifyAuth, async (req, res) => {
  try {
    const { images, price, productDetails, additionalComments, tierSelection } = req.body;

    const category = productDetails?.category;
    const requiredCount = REQUIRED_ANGLE_COUNTS[category];

    if (!requiredCount) {
      return res.status(400).json({ success: false, message: "Unknown or missing category" });
    }

    if (!Array.isArray(images) || images.length < requiredCount) {
      return res.status(400).json({
        success: false,
        message: `${category} requires at least ${requiredCount} photos (received ${Array.isArray(images) ? images.length : 0})`,
      });
    }

    const authRequestData = {
      images,
      price,
      productDetails,
      additionalComments: additionalComments || "",
      tierSelection,

      // Transitional status -- the AI matching step (not yet built) is
      // responsible for advancing this to "pending_review" (confident
      // match found) or "needs_manual_review" (no match cleared the
      // threshold), per the planning doc's status table. "submitted" is
      // the honest interim state between form submission and that
      // pipeline actually running.
      // Full enum: submitted | pending_review | needs_manual_review |
      // needs_info | approved | rejected
      status: "submitted",
      userId: req.token.uid,

      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updateAt: admin.firestore.FieldValue.serverTimestamp(),
    };

    const docRef = await db.collection("authenticationRequests").add(authRequestData);

    return res.status(200).json({ success: true, requestId: docRef.id });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Redeems a new account's one-time free Tier 1 (QuickCheck) authentication
// (see grantFreeAuthCheckIfEligible above /send/update). Skips Stripe
// entirely -- a $0 PaymentIntent isn't possible -- and goes straight to the
// same "mark paid, kick off matching, notify" sequence
// handleAuthPaymentSucceeded runs after a real Stripe payment. Every check
// (ownership, tier, unused credit) is re-verified here from Firestore, never
// trusted from the client -- same rigor /create-checkout-session's
// isAuthPayment branch already uses for its own eligibility check.
app.post("/authentication-requests/:id/redeem-free-check", verifyAuth, async (req, res) => {
  const requestId = req.params.id;
  const requestRef = db.collection("authenticationRequests").doc(requestId);
  const profileRef = db.collection("userProfiles").doc(req.token.uid);

  try {
    let request;

    const redeemed = await db.runTransaction(async (tx) => {
      const [requestSnap, profileSnap] = await Promise.all([tx.get(requestRef), tx.get(profileRef)]);

      if (!requestSnap.exists) {
        throw Object.assign(new Error("Authentication request not found"), { status: 404 });
      }

      request = requestSnap.data();

      if (request.userId !== req.token.uid) {
        throw Object.assign(new Error("Not authorized for this request"), { status: 403 });
      }

      if (request.paid) {
        return false; // already paid (e.g. a retried call) -- no-op, not an error
      }

      if (request.tierSelection?.type !== "QuickCheck") {
        throw Object.assign(new Error("The free check only applies to Tier 1 (QuickCheck)"), { status: 400 });
      }

      const profile = profileSnap.exists ? profileSnap.data() : {};

      if (!profile.freeAuthCheckAvailable || profile.freeAuthCheckUsed) {
        throw Object.assign(new Error("No free authentication check available"), { status: 403 });
      }

      tx.update(requestRef, { paid: true, paidVia: "free_credit" });
      tx.set(profileRef, { freeAuthCheckUsed: true }, { merge: true });
      return true;
    });

    if (redeemed) {
      await matchAuthenticationRequest(requestId);

      const item = { name: authRequestItemLabel(request.productDetails) };

      await createNotification(
        req.token.uid,
        "authentication",
        "Payment Confirmed",
        `Your ${item.name} is now queued for authentication review.`,
        "/profile?tab=selling&subtab=authentication"
      );

      await notifyAdminsOfReviewableRequest(item);
    }

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error(`Error redeeming free auth check for request ${requestId}:`, error);
    return res.status(error.status || 500).json({ success: false, message: error.message });
  }
});

// Triggers the AI matching step for a submitted authentication request:
// generates an embedding for its primary image, compares against every
// listing's referenceEmbedding, and writes matches + status. Called
// fire-and-forget from the client right after the request doc is created
// (see authenticate.js's handleFormSubmission()) -- see the reviewer
// screen's "Run AI Match" button for the manual retry path if that call
// never fires.
app.post("/api/authentication-requests/:id/analyze", verifyAuth, async (req, res) => {
  const requestId = req.params.id;

  try {
    const docRef = await db.collection("authenticationRequests").doc(requestId).get();

    if (!docRef.exists) {
      return res.status(404).json({ success: false, message: "Request not found" });
    }

    const isOwner = req.token.uid === docRef.data().userId;
    const isAdmin = req.token.admin === true;

    if (!isOwner && !isAdmin) {
      return res.status(403).json({ success: false, message: "Not authorized for this request" });
    }

    const result = await matchAuthenticationRequest(requestId);
    res.status(200).json({ success: true, ...result });
  } catch (error) {
    console.error("❌ Error matching authentication request:", error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// Mirrors itemLabel() in the seller-facing authentication.js -- kept as a
// separate copy here since that file is an ES module and this one is
// CommonJS, so it can't just be imported.
function authRequestItemLabel(productDetails) {
  const details = productDetails?.details || {};
  const descriptor = details.Brand || details.Model || details["Card Name"] || "";
  return [productDetails?.category, descriptor].filter(Boolean).join(" - ") || "your item";
}

const REVIEW_RESULT_NOTIFICATION = {
  approved: (label) => ({
    title: "Authentication Approved",
    message: `${label} passed authentication and is ready to list.`,
  }),
  rejected: (label) => ({
    title: "Authentication Rejected",
    message: `${label} did not pass authentication.`,
  }),
  needs_info: (label) => ({
    title: "More Information Needed",
    message: `We need more information about ${label} before authentication can continue.`,
  }),
};

// Reviewer action: approve / reject / request more info on an
// authentication request. isAdmin-gated the same way PUT /orders/:id
// gates its status field to admins only. NOTE: still inert until a
// reviewer account actually has the admin custom claim set.
app.put("/api/authentication-requests/:id", verifyAuth, async (req, res) => {
  const requestId = req.params.id;
  const { status, reviewerNotes } = req.body;

  const allowedStatuses = ["approved", "rejected", "needs_info"];

  if (!allowedStatuses.includes(status)) {
    return res.status(400).json({ success: false, message: `status must be one of: ${allowedStatuses.join(", ")}` });
  }

  try {
    const docRef = db.collection("authenticationRequests").doc(requestId);
    const docSnap = await docRef.get();

    if (!docSnap.exists) {
      return res.status(404).json({ success: false, message: "Request not found" });
    }

    const isAdmin = req.token.admin === true;

    if (!isAdmin) {
      return res.status(403).json({ success: false, message: "Reviewer access required" });
    }

    await docRef.update({
      status,
      reviewerNotes: reviewerNotes || null,
      reviewerId: req.token.uid,
      reviewedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    const requestData = docSnap.data();
    const label = authRequestItemLabel(requestData.productDetails);
    const { title, message } = REVIEW_RESULT_NOTIFICATION[status](label);

    await createNotification(
      requestData.userId,
      "authentication",
      title,
      message,
      `/authenticator/authenticate-results.html?authRequestId=${requestId}`
    );

    res.status(200).json({ success: true });
  } catch (error) {
    console.error("❌ Error updating authentication request:", error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// Seller action: respond to a "needs_info" request by adding photos (and an
// optional note) to the SAME ticket, then send it back into the review
// queue. Owner-gated (not admin-gated like the PUT above) since this is the
// seller acting on their own request -- mirrors the isOwner check in
// POST .../analyze. Images are uploaded to Storage client-side first (same
// division of labor as the initial submission in authenticate.js); this
// route only persists the resulting metadata.
const MAX_AUTH_REQUEST_IMAGES = 8;

app.post("/api/authentication-requests/:id/resubmit", verifyAuth, async (req, res) => {
  const requestId = req.params.id;
  const { images, note } = req.body;

  if (!Array.isArray(images) || images.length === 0) {
    return res.status(400).json({ success: false, message: "At least one new image is required" });
  }

  try {
    const docRef = db.collection("authenticationRequests").doc(requestId);
    const docSnap = await docRef.get();

    if (!docSnap.exists) {
      return res.status(404).json({ success: false, message: "Request not found" });
    }

    const requestData = docSnap.data();

    if (req.token.uid !== requestData.userId) {
      return res.status(403).json({ success: false, message: "Not authorized for this request" });
    }

    if (requestData.status !== "needs_info") {
      return res.status(400).json({ success: false, message: "Only requests marked needs_info can be resubmitted" });
    }

    const existingImages = requestData.images || [];

    if (existingImages.length + images.length > MAX_AUTH_REQUEST_IMAGES) {
      return res.status(400).json({
        success: false,
        message: `A request can have at most ${MAX_AUTH_REQUEST_IMAGES} photos (${existingImages.length} already submitted)`,
      });
    }

    await docRef.update({
      images: admin.firestore.FieldValue.arrayUnion(...images),
      statusHistory: admin.firestore.FieldValue.arrayUnion({
        status: requestData.status,
        reviewerNotes: requestData.reviewerNotes || null,
        reviewerId: requestData.reviewerId || null,
        reviewedAt: requestData.reviewedAt || null,
      }),
      status: "submitted",
      sellerNote: note || null,
      reviewerNotes: null,
      reviewerId: null,
      reviewedAt: null,
      resubmittedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    res.status(200).json({ success: true });
  } catch (error) {
    console.error("❌ Error resubmitting authentication request:", error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// Validates a signup promo code against the codes collection and, only on a
// real match, grants the referral perk (buyer discount uses) on the
// caller's own profile. Trusted step -- req.token.uid comes from
// verifyAuth, not anything the client sends, since userProfiles is otherwise
// client-writable and a forged payload there could self-grant these for free.
app.post('/promo-code/redeem', verifyAuth, async (req, res) => {
  const code = (req.body.code || '').trim().toUpperCase();

  if (!code) {
    return res.json({ success: true, valid: false });
  }

  try {
    const profileRef = db.collection('userProfiles').doc(req.token.uid);
    const profileSnap = await profileRef.get();

    // Already redeemed -- don't reset counters back up if some perks were
    // already spent, and don't let this be called repeatedly to keep refilling.
    if (profileSnap.exists && profileSnap.data().promoCodeValid) {
      return res.json({ success: true, valid: true, alreadyRedeemed: true });
    }

    const querySnapshot = await db.collection('codes').where('code', '==', code).get();

    if (querySnapshot.empty) {
      return res.json({ success: true, valid: false });
    }

    await profileRef.set({
      promoCode: code,
      promoCodeValid: true,
      buyerDiscountRemaining: PROMO_BUYER_DISCOUNT_COUNT
    }, { merge: true });

    // Best-effort -- the perk grant above already succeeded, a tracking
    // failure here shouldn't turn that into a false failure response.
    try {
      await recordRedemption({ actionType: 'signup', shopCode: code, userId: req.token.uid });
    } catch (err) {
      console.error(`Failed to record signup redemption for ${code}:`, err.message);
    }

    res.json({ success: true, valid: true });
  } catch (error) {
    console.error('Error redeeming promo code:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

app.get('/r/:code([A-Z0-9]+)', async (req, res) => {
  const code = req.params.code;
  try {
    // check if code is in the code collection
      const querySnapshot = await db.collection('codes').where('code', '==', code).get();
      console.log("code returned:", querySnapshot.docs.map(d => d.data()));
    
      if (querySnapshot.empty) {
        console.log("No documents found!")
        sendNotFound(res);
      } else {
        const brand = querySnapshot.docs[0].data().brand || '';

        const referralRef = db.collection('referralHits');

        const existingHits = await referralRef.where('code', '==', code).limit(1).get();
        let expireDate;
        if (existingHits.empty) {
          // first scan locks in the 30-day window; later scans just read it
          const futureDateMs = Date.now() + (30 * 24 * 60 * 60 * 1000);
          expireDate = admin.firestore.Timestamp.fromDate(new Date(futureDateMs));
          await referralRef.add({ code: code, expireDate: expireDate });
        } else {
          expireDate = existingHits.docs[0].data().expireDate;
        }

        const expired = expireDate.toDate() < new Date();

        res.redirect(`/qrInit?code=${code}&brand=${encodeURIComponent(brand)}&expired=${expired}`)
      }
  } catch (err) {
      res.status(500).json({success: false, message: err.message})
  }

})


/**
 * notifications/{userId}/items/{notificationId} -- same subcollection
 * shape already established for favorites/cart in this app.
 *
 * 'order_status' now has real triggers (fulfillmentStatus transitions in
 * PUT/DELETE /orders/:id and the webhook above). The remaining two types
 * are still wired up in name only, with no call site yet:
 *   - 'message': no DM/conversation system exists anywhere in this app
 *   - 'security': no account-security flow exists yet (no password
 *     change, no 2FA -- confirmed when Settings was built)
 * Whenever those features actually ship, calling createNotification()
 * from their own trigger points is the only change needed here.
 */
// Maps a notification type to the userProfiles.notificationPreferences
// field that gates it. Types with no entry here (none yet -- 'message',
// 'security' have no trigger) are always sent.
const TYPE_TO_PREFERENCE_FIELD = {
  purchase: "orderUpdates",
  sale: "orderUpdates",
  order_status: "orderUpdates",
  
};

// A user who has never saved preferences has no notificationPreferences
// field at all -- that's the state of every user today, since this is a
// new setting. Treating "never saved" as disabled would silently mute
// order confirmations for everyone until they individually discover and
// enable a toggle they don't know exists. So only an explicit `false`
// suppresses; undefined (or a missing profile/doc) defaults to sending.
async function isNotificationEnabled(userId, type) {
  const preferenceField = TYPE_TO_PREFERENCE_FIELD[type];
  if (!preferenceField) return true;

  const profileSnap = await db.collection("userProfiles").doc(userId).get();
  const preferences = profileSnap.exists ? profileSnap.data().notificationPreferences : undefined;

  return preferences?.[preferenceField] !== false;
}

async function createNotification(userId, type, title, message, link) {
  try {
    const enabled = await isNotificationEnabled(userId, type);
    if (!enabled) {
      console.log(`Skipped "${type}" notification for ${userId}: disabled in preferences`);
      return;
    }

    await db.collection("notifications").doc(userId).collection("items").add({
      type,
      title,
      message,
      link,
      read: false,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  } catch (error) {
    // A failed notification write should never take down the order flow
    // that triggered it -- the order itself already succeeded by the
    // time this runs.
    console.error(`Failed to create "${type}" notification for ${userId}:`, error);
  }
}

// Admin-ness is a Firebase Auth custom claim (grantAdminClaim.js), not
// natively queryable -- finding every admin via the Auth Admin SDK would mean
// paginating listUsers() over the whole user base. grantAdminClaim.js also
// stamps isAdmin: true on the same user's userProfiles doc so this can just
// be a normal Firestore query instead.
async function notifyAdminsOfReviewableRequest(item) {
  const adminsSnap = await db.collection("userProfiles").where("isAdmin", "==", true).get();

  await Promise.all(
    adminsSnap.docs.map((adminDoc) =>
      createNotification(
        adminDoc.id,
        "authentication_review",
        "New Authentication Request",
        `${item.name || "An item"} was submitted for authentication review.`,
        "/admin/authentication-review.html"
      )
    )
  );
}

// Authentication payments never go through the `orders` collection --
// they mark the authenticationRequests doc paid and kick off the AI
// matching step that used to fire immediately on form submission (see
// authenticate.js's createAuthenticationRequest()). Gating matching on
// payment is what actually makes terms2's checkbox copy on
// authenticate.html true: "the authentication process will begin once
// payment is confirmed."
async function handleAuthPaymentSucceeded(paymentData) {
  const authRequestId = paymentData.metadata.auth_request_id;

  try {
    const requestRef = db.collection('authenticationRequests').doc(authRequestId);
    const requestSnap = await requestRef.get();

    if (!requestSnap.exists) {
      console.error(`authenticationRequests/${authRequestId} not found, skipping payment update`);
      return;
    }

    if (requestSnap.data().paid) {
      console.log(`authentication request ${authRequestId} already marked paid, skipping duplicate webhook delivery`);
      return;
    }

    await requestRef.update({
      paid: true,
      paymentIntentId: paymentData.id,
    });

    await matchAuthenticationRequest(authRequestId);

    const item = JSON.parse(paymentData.metadata.item || '{}');

    await createNotification(
      paymentData.metadata.buyer_id,
      "authentication",
      "Payment Confirmed",
      `Your ${item.name || "item"} is now queued for authentication review.`,
      "/profile?tab=selling&subtab=authentication"
    );

    await notifyAdminsOfReviewableRequest(item);
  } catch (err) {
    console.error(`Error handling authentication payment for request ${authRequestId}:`, err);
  }
}

// Shared between /orders/init (writes the "pending" doc at checkout submit)
// and the webhook below (which either flips that doc to "processing" or,
// if init never ran, builds the doc from scratch off the PaymentIntent's own
// metadata rather than trusting anything the client sends at capture time).
function buildOrderDataFromPaymentIntent(paymentData) {
  return {
    id: paymentData.id,
    buyerId: paymentData.metadata.buyer_id,
    sellerId: paymentData.metadata.seller_id,
    buyerEmail: paymentData.metadata.buyer_email,
    listingId: paymentData.metadata.listing_id,
    createdAt: paymentData.created,
    subtotal: (paymentData.amount / 100).toFixed(2),
    shippingCost: paymentData.metadata.shipping_cost,
    shippingAddress: paymentData.metadata.shipping_from,
    item: JSON.parse(paymentData.metadata.item),
    taxCalculationId: paymentData.metadata.tax_calculation_id || null,
    buyerShippingAddress: paymentData.metadata.shipping_to ? JSON.parse(paymentData.metadata.shipping_to) : null,
    // Dev and prod share this Firestore; lets admin stats skip test-mode orders.
    livemode: paymentData.livemode
  };
}

// Authorization-time counterpart to handlePaymentIntentSucceeded below --
// deliberately thin. Does NOT record the tax transaction, bump the
// listing's sale stats, or notify the seller of a sale, since none of that
// is true yet: this fires when the card is merely authorized (capture_method
// 'manual'), before admin has passed the item. Those steps stay entirely in
// handlePaymentIntentSucceeded, which will still fire later, unchanged, once
// step 5's admin-pass actually captures the PaymentIntent.
async function handlePaymentIntentAuthorized(paymentData) {
  try {
    if (paymentData.metadata.authentication_requested !== 'true') return;

    const existingOrder = await db.collection('orders').where('id', '==', paymentData.id).limit(1).get();
    let data;

    if (!existingOrder.empty) {
      const orderDoc = existingOrder.docs[0];
      data = orderDoc.data();

      if (data.fulfillmentStatus !== 'pending') {
        console.log(`order for payment intent ${paymentData.id} already past pending, skipping duplicate authorization webhook`);
        return;
      }

      await orderDoc.ref.update({
        status: paymentData.status,
        fulfillmentStatus: 'pending_authentication',
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
    } else {
      // /orders/init either never fired or failed -- build the order now
      // off the PaymentIntent's own metadata, same fallback reasoning as
      // handlePaymentIntentSucceeded.
      data = buildOrderDataFromPaymentIntent(paymentData);

      await db.collection('orders').add({
        ...data,
        status: paymentData.status,
        fulfillmentStatus: 'pending_authentication'
      });
    }

    console.log(`order for payment intent ${paymentData.id} now pending authentication`);

    await createNotification(
      data.sellerId,
      "order_status",
      "Authentication Required",
      `Your sale of ${data.item?.name || "an item"} needs authentication photos before it can ship. Submit at least 8 photos from your Selling dashboard.`,
      "/profile?tab=selling"
    );
  } catch (err) {
    console.error(err);
  }
}

// Builds & purchases a ShipStation label for a prepaid-shipping sale, called
// right as the order moves to "processing" in handlePaymentIntentSucceeded
// below. Self-ship listings (no carrierCode/serviceCode saved on
// listing.shipping -- see seller.js's courierConfirmBtn handler) are skipped
// entirely; this only applies to the "Hexxo's prepaid label" path. Throws on
// any failure instead of swallowing it, so the caller can notify the seller
// rather than silently leaving an order with no label and no tracking number.
//
// Returns `shipstationShipmentId` -- V1's numeric shipment id. ShipStation
// API V2 addresses the same label as "se-{shipmentId}" (see toV2LabelId in
// services/shipstation.js), which is how V2 tracking finds these orders.
async function purchaseShippingLabel(order, listing) {
  const shipping = listing.shipping;
  if (!shipping || typeof shipping !== 'object' || !shipping.carrierCode || !shipping.serviceCode) {
    return null;
  }

  if (!order.buyerShippingAddress) {
    throw new Error('Order has no buyerShippingAddress -- cannot address a label');
  }

  const sellerSnap = await db.collection('userProfiles').doc(order.sellerId).get();
  const seller = sellerSnap.data();

  if (!seller?.shipping?.address) {
    throw new Error(`Seller ${order.sellerId} has no shipping address on file`);
  }

  const sellerName = `${seller.firstName || ''} ${seller.lastName || ''}`.trim() || 'Hexxo Seller';
  const buyerAddress = order.buyerShippingAddress;

  const label = await createLabel({
    carrierCode: shipping.carrierCode,
    serviceCode: shipping.serviceCode,
    packageCode: 'package',
    shipDate: new Date().toISOString().slice(0, 10),
    weight: {
      value: parseFloat(shipping.parcel.weight),
      units: 'pounds'
    },
    dimensions: {
      units: 'inches',
      length: parseFloat(shipping.parcel.length),
      width: parseFloat(shipping.parcel.width),
      height: parseFloat(shipping.parcel.height)
    },
    shipFrom: {
      name: sellerName,
      company: sellerName,
      street1: seller.shipping.address,
      street2: seller.shipping.address2 || undefined,
      city: seller.shipping.city,
      state: seller.shipping.state,
      postalCode: seller.shipping.zipCode,
      country: seller.shipping.country,
      phone: seller.shipping.phoneNumber
    },
    shipTo: {
      name: buyerAddress.name,
      street1: buyerAddress.line1,
      street2: buyerAddress.line2 || undefined,
      city: buyerAddress.city,
      state: buyerAddress.state,
      postalCode: buyerAddress.postal_code,
      country: buyerAddress.country,
      phone: buyerAddress.phone,
      residential: true
    }
  });

  if (!label?.trackingNumber || !label?.labelData) {
    throw new Error(`ShipStation returned no label/tracking for shipment ${label?.shipmentId}`);
  }

  // ShipStation returns the label as a base64 PDF directly in the response
  // (no hosted URL) -- upload it to our own Storage
  // bucket so the rest of the app can keep treating shippingLabelUrl as a
  // plain link, same as before.
  const labelBuffer = Buffer.from(label.labelData, 'base64');
  const labelFile = bucket.file(`shippingLabels/${order.id}.pdf`);
  await labelFile.save(labelBuffer, { contentType: 'application/pdf' });
  const [shippingLabelUrl] = await labelFile.getSignedUrl({
    action: 'read',
    expires: '01-01-2100'
  });

  return {
    trackingNumber: label.trackingNumber,
    shippingCarrier: shipping.carrierCode,
    shippingLabelUrl,
    shipstationShipmentId: label.shipmentId,
    // What /webhooks/shipstation looks orders up by. Normalized to V2's
    // "se-" form here so that once label purchase itself moves to V2 (which
    // returns label_id directly), the webhook side needs no change.
    shipstationLabelId: toV2LabelId(label.shipmentId)
  };
}

async function handlePaymentIntentSucceeded(paymentData){
  console.log(paymentData)
  try {
    if (paymentData.metadata.item_type === 'authentication') {
      return await handleAuthPaymentSucceeded(paymentData);
    }

    const salePrice = paymentData.amount / 100;

    // On promo orders Stripe's processing fee comes out of the seller's
    // payout instead of Hexxo's fee revenue (see releasePayoutToSeller) --
    // code-waived orders have no marketplaceFee to absorb it from, and the
    // 2027 promo terms say processing fees still apply. Captured once here, at the only point
    // this is knowable without a live Stripe call, rather than looked up
    // again on every payout attempt/retry.
    //
    // Also captures availableAt (when this charge's funds clear Stripe's
    // pending balance) for every order, waived or not -- releasePayoutToSeller
    // needs this to avoid attempting a transfer before the money has
    // actually cleared, and a plain field comparison there is cheaper than
    // a live Stripe lookup on every payout attempt/retry.
    const codeFeeWaived = paymentData.metadata.promo_fee_waived === 'true';
    const zeroFee2027WaivedCents = parseInt(paymentData.metadata.zero_fee_2027_waived_cents || '0', 10);
    // Either promo puts Stripe's processing fee on the seller ("payment
    // processing fees apply" in the 2027 terms).
    const feeWaived = codeFeeWaived || zeroFee2027WaivedCents > 0;
    let stripeFeeCents = null;
    let availableAt = null;

    try {
      const paymentIntent = await stripe.paymentIntents.retrieve(paymentData.id, {
        expand: ['latest_charge.balance_transaction']
      });
      const balanceTransaction = paymentIntent.latest_charge?.balance_transaction;
      if (feeWaived) {
        stripeFeeCents = balanceTransaction?.fee ?? null;
      }
      if (balanceTransaction?.available_on) {
        availableAt = admin.firestore.Timestamp.fromMillis(balanceTransaction.available_on * 1000);
      }
    } catch (err) {
      console.error(`Failed to retrieve balance transaction for payment intent ${paymentData.id}:`, err.message);
    }

    const buyerDiscount = paymentData.metadata.promo_discount_applied === 'true';
    const outcome = await db.runTransaction(async (tx) => {
      // Key by payment even when /orders/init hasn't created an order yet.
      const receipt = (codeFeeWaived || buyerDiscount)
        ? db.collection('promoDeductions').doc(paymentData.id) : null;
      if (receipt && (await tx.get(receipt)).exists) return null;

      const existingOrder = await tx.get(db.collection('orders').where('id', '==', paymentData.id).limit(1));
      const orderDoc = existingOrder.docs[0];
      const data = orderDoc ? orderDoc.data() : buildOrderDataFromPaymentIntent(paymentData);
      if (['processing', 'shipped', 'delivered', 'refunded', 'cancelled'].includes(data.fulfillmentStatus)) {
        return null;
      }

      // A declined payment can leave a pending order before the buyer adds a code.
      const paid = buildOrderDataFromPaymentIntent(paymentData);
      if (paid.item.welcomeCents) Object.assign(data, paid);
      let allocatedCents = 0;
      let promoRef;
      if (zeroFee2027WaivedCents > 0) {
        if (!data.sellerId) throw new Error('Promo payment has no seller');
        promoRef = db.collection('sellerPromos').doc(data.sellerId);
        const promo = await tx.get(promoRef);
        if (!promo.exists) throw new Error('Promo eligibility record is missing');
        const { capCents, waivedSalesCents } = promo.data();
        if (!Number.isSafeInteger(capCents) || capCents < 0 ||
            !Number.isSafeInteger(waivedSalesCents) || waivedSalesCents < 0) {
          throw new Error('Invalid promo allowance');
        }
        allocatedCents = Math.min(zeroFee2027WaivedCents, Math.max(0, capCents - waivedSalesCents));
        const quotedItem = JSON.parse(paymentData.metadata.item);
        const priceCents = Math.round(Number(quotedItem.listingPrice) * 100) + (quotedItem.welcomeCents || 0);
        if (!Number.isSafeInteger(priceCents) || priceCents < zeroFee2027WaivedCents) {
          throw new Error('Invalid promo sale amount');
        }
        // Only the seller fee changes; the buyer's paid total stays unchanged.
        data.item = { ...data.item,
          sellerFee: Math.round((priceCents - allocatedCents) * MARKETPLACE_FEE_RATE) / 100 };
      }
      const deductions = [];
      if (receipt) {
        const uses = [];
        if (codeFeeWaived) uses.push([data.sellerId, 'sellerFeeWaiversRemaining']);
        if (buyerDiscount) uses.push([data.buyerId, 'buyerDiscountRemaining']);
        const profiles = await tx.getAll(...uses.map(([uid]) => {
          if (!uid) throw new Error('Missing account for promo deduction');
          return db.collection('userProfiles').doc(uid);
        }));
        profiles.forEach((profile, index) => {
          const field = uses[index][1];
          const remaining = profile.get(field);
          if (!Number.isSafeInteger(remaining)) throw new Error('Missing or invalid ' + field);
          // Two checkouts can already have been charged against the last use.
          if (remaining > 0) deductions.push([profile.ref, { [field]: remaining - 1 }]);
        });
      }

      // Settlement reads the hold and listing before staging the first writes.
      if (paymentData.metadata.inventory_hold === '1' && !await inventory.settle(db, tx, paymentData)) {
        throw new Error('Missing inventory hold for paid order');
      }
      if (receipt) {
        for (const [ref, change] of deductions) tx.update(ref, change);
        tx.create(receipt, {
          sellerFeeWaived: codeFeeWaived,
          buyerDiscountApplied: buyerDiscount,
          createdAt: admin.firestore.FieldValue.serverTimestamp()
        });
      }
      const appliedWaiver = codeFeeWaived || allocatedCents > 0;
      const orderRef = orderDoc ? orderDoc.ref : db.collection('orders').doc();
      const paymentFields = {
        ...(paid.item.welcomeCents ? paid : {}),
        status: paymentData.status,
        fulfillmentStatus: 'processing',
        promoFeeWaived: appliedWaiver,
        stripeFeeCents: appliedWaiver ? stripeFeeCents : null,
        ...(promoRef ? { item: data.item, zeroFee2027WaivedCents: allocatedCents } : {}),
        availableAt
      };
      if (orderDoc) {
        tx.update(orderRef, {
          ...paymentFields,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
      } else {
        tx.create(orderRef, { ...data, ...paymentFields });
      }
      if (allocatedCents > 0) {
        tx.update(promoRef, {
          waivedSalesCents: admin.firestore.FieldValue.increment(allocatedCents)
        });
      }
      return { data, orderRef };
    });
    if (!outcome) return;
    const { data, orderRef } = outcome;

    console.log(`order for payment intent ${paymentData.id} now processing`);

    // Affiliate commission -- separate program from the promo perks above,
    // and not capped like they are: fires on every purchase by a buyer who
    // signed up under a shop's code, for as long as their profile carries
    // that code.
    if (data.buyerId) {
      try {
        const buyerProfileSnap = await db.collection('userProfiles').doc(data.buyerId).get();
        const buyerProfile = buyerProfileSnap.exists ? buyerProfileSnap.data() : null;

        if (buyerProfile?.promoCodeValid && buyerProfile.promoCode) {
          // Same derivation trackOrder.js's computeBreakdown uses to isolate
          // the item's own price from the full charged total.
          const marketplaceFee = Number(data.item?.marketplaceFee || 0);
          const salesTax = Number(data.item?.salesTax || 0);
          const shippingCost = Number(data.shippingCost || 0);
          const itemPrice = salePrice - shippingCost - salesTax - marketplaceFee;

          await recordRedemption({
            actionType: 'purchase',
            shopCode: buyerProfile.promoCode,
            userId: data.buyerId,
            saleAmount: parseFloat(itemPrice.toFixed(2)),
            orderId: orderRef.id
          });
        }
      } catch (err) {
        console.error(`Failed to record purchase redemption for order ${orderRef.id}:`, err.message);
      }
    }

    // Records the calculation against Stripe's own tax reporting/filing
    // records. Never blocks order processing or notifications on this --
    // a failed filing record shouldn't stop the buyer/seller from seeing
    // their order go through.
    if (data.taxCalculationId) {
      try {
        const taxTransaction = await stripe.tax.transactions.createFromCalculation({
          calculation: data.taxCalculationId,
          reference: paymentData.id
        });
        await orderRef.update({ taxTransactionId: taxTransaction.id });
      } catch (err) {
        console.error(`Failed to record tax transaction for ${paymentData.id}:`, err.message);
      }
    }

    const itemName = data.item?.name || "an item";

    // Fire-and-forget, same reasoning as the tax transaction record above --
    // a Resend hiccup here shouldn't stop the order itself from completing.
    sendAdminNotification('NEW_SALE', {
      itemName,
      salePrice: salePrice.toFixed(2),
      orderId: orderRef.id,
      buyerEmail: data.buyerEmail
    });

    let labelCost = 0;

    const listingId = data.listingId;
    if (listingId) {
      const listingRef = db.collection('listings').doc(listingId);
      const listingSnap = await listingRef.get();

      if (listingSnap.exists) {
        const listing = listingSnap.data();
        // Reserved orders already counted the sale in the settlement transaction.
        if (paymentData.livemode && paymentData.metadata.inventory_hold !== '1') {
          await listingRef.update({ totalSales: admin.firestore.FieldValue.increment(1) });
        }

        // Lets market stats split new from used later. Copied here, not via Stripe metadata,
        // which is near its 500-character limit. Best-effort, like salesCount below.
        orderRef.update({ 'item.condition': listing.condition ?? null })
          .catch((error) => console.error(`Failed to save condition on order ${orderRef.id}:`, error));

        // Denormalized on the seller's public profile (not a live orders
        // query) since orders has no public Firestore read rule -- see
        // /api/sellers/:id/public-profile's own reasoning. Best-effort,
        // same as the admin notification above.
        if (listing.userId) {
          db.collection('userProfiles').doc(listing.userId)
            .update({ salesCount: admin.firestore.FieldValue.increment(1) })
            .catch((error) => console.error(`Failed to increment salesCount for seller ${listing.userId}:`, error));
        }

        // Prepaid-shipping sales only (purchaseShippingLabel no-ops on
        // self-ship listings). fulfillmentStatus deliberately stays
        // "processing" here -- the seller still confirms drop-off themselves
        // from their orders screen, same as the self-ship flow, just with
        // tracking/carrier pre-filled instead of hand-typed.
        try {
          const label = await purchaseShippingLabel(data, listing);
          if (label) {
            await orderRef.update({
              trackingNumber: label.trackingNumber,
              shippingCarrier: label.shippingCarrier,
              shippingLabelUrl: label.shippingLabelUrl,
              shipstationShipmentId: label.shipstationShipmentId,
              shipstationLabelId: label.shipstationLabelId,
              labelGeneratedAt: admin.firestore.FieldValue.serverTimestamp()
            });

            // The buyer was never charged for this label (see /order-summary),
            // so its cost comes out of the seller's payout instead -- same
            // debt ledger/netting path as a return-shipping charge from an
            // upheld dispute (see /api/orders/:id/dispute/uphold).
            labelCost = parseFloat(listing.shipping?.estimateRate) || 0;
            if (labelCost > 0) {
              await db.collection("sellerDebts").doc(orderRef.id).set({
                sellerId: data.sellerId,
                orderId: orderRef.id,
                reason: "prepaid_shipping_label",
                amount: labelCost.toFixed(2),
                remainingAmount: labelCost.toFixed(2),
                status: "outstanding",
                createdAt: admin.firestore.FieldValue.serverTimestamp(),
                settledAt: null
              });
            }

            console.log(`shipping label purchased for order ${paymentData.id}`);
          }
        } catch (err) {
          console.error(`Failed to purchase shipping label for order ${paymentData.id}:`, err.message);
          await createNotification(
            data.sellerId,
            "order_status",
            "Shipping Label Needed",
            `We couldn't automatically generate a shipping label for ${itemName}. Please ship this item yourself and add tracking from your Selling dashboard.`,
            "/profile?tab=selling"
          );
        }
      } else {
        console.error(`listing ${listingId} not found, skipping sale price update`);
      }
    } else {
      console.error(`payment intent ${paymentData.id} has no listing_id in metadata, skipping sale price update`);
    }

    // Buyer already got "Order Confirmed" from /orders/init at pending --
    // only the seller gets notified here, since this is the point they
    // learn about the sale for the first time.
    const saleMessage = labelCost > 0
      ? `You sold ${itemName}. $${labelCost.toFixed(2)} for your prepaid shipping label will be deducted from this payout.`
      : `You sold ${itemName}.`;

    await createNotification(
      data.sellerId,
      "sale",
      "New Order",
      saleMessage,
      "/profile?tab=selling"
    );

    return JSON.stringify({status: "order processing"})

  } catch (err) {
    console.error(err);
    throw err;
  }
}

app.use((req, res) => {
  if (req.path.endsWith(".js")) {
    res.type("application/javascript");
    res.status(404).send("// Module not found");
  } else {
    sendNotFound(res);
  }
});

const port = process.env.PORT || 3030;

app.listen(port, () => {
  zeroFeeSnapshot.schedule();
  if (stripeLive || process.env.FIRESTORE_EMULATOR_HOST) inventory.schedule(db, stripe, stripeLive);
  console.log(`listening on port ${port}.......`);
});

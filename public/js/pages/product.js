import { canPurchase, stockCount } from '../core/inventory.mjs';
import { getDoc, getDocs, onSnapshot, getCountFromServer, deleteDoc, addDoc, query, collection, doc, db, where, orderBy, limit} from '../api/firebase-client.js';
import { formatFirebaseDate, addToCart, createCartItemInFirebase, getUserProfile, updateResultsCount, handleFavoriteClick, getCartItems, renderProductSkeletons, renderRatingStars, isReleaseLive, getPriceMomentum, revealImageWhenLoaded } from '../core/global.js';
import { checkUserStatus } from '../auth/auth.js';
import { initCartDrawer } from '../components/cartDrawer.js';
import { showLoader, hideLoader } from '../components/pageLoader.js';
import { fetchSalesPrices, loadPriceChart } from '../components/priceChart.js';
import { escapeHtml } from '../core/escapeHtml.js';
import { isAuthenticationEligible } from '../core/authenticationEligibility.js';

// Authenticity panel + badge copy, keyed by the listing's status. "eligible"
// is mandatory Tier 1 authentication enforced server-side at checkout: seller
// photos are reviewed before shipping, and a fail voids the card hold.
const AUTH_DETAIL_COPY = {
    authenticated: {
        badge: 'Authenticity Guarantee',
        icon: 'fa-circle-check',
        title: 'Authenticated by Hexxo',
        text: 'This exact item has already passed Hexxo authentication.'
    },
    eligible: {
        badge: 'Authenticity Check',
        icon: 'fa-shield-halved',
        title: 'Hexxo Tier 1 authentication included',
        text: "After you buy, Hexxo reviews the seller's photos of this item before it ships. If it fails, your order is cancelled and your card is never charged."
    },
    none: {
        badge: null,
        icon: 'fa-triangle-exclamation',
        title: 'Not authenticated by Hexxo',
        text: "This item isn't eligible for Hexxo authentication and ships directly from the seller. Buyer Protection still applies if the item arrives materially different from its listing; report an issue within 48 hours of delivery."
    }
};


let user;
const searchQuery = new URLSearchParams(window.location.search);
const productId = searchQuery.get('id');

const productDetailsWrapper = document.querySelector('.product-details-wrapper');
const productCategory = document.querySelector('.prod-category');
const sellerProfileLink = document.getElementById('sellerProfileLink');
const sellerProfilePicture = document.getElementById('sellerProfilePicture');
const sellerName = document.getElementById('sellerName');
const sellerVerifiedTag = document.getElementById('sellerVerifiedTag');
const sellerTrustedTag = document.getElementById('sellerTrustedTag');
const sellerRatingStat = document.getElementById('sellerRatingStat');
const sellerRatingStars = document.getElementById('sellerRatingStars');
const sellerRating = document.getElementById('sellerRating');
const sellerReviewCount = document.getElementById('sellerReviewCount');
const sellerListingsCount = document.getElementById('sellerListingsCount');
const sellerSalesCount = document.getElementById('sellerSalesCount');
const authBadge = document.getElementById('authBadge');
const authBadgeText = authBadge.querySelector('span');
const productTitle = document.querySelector('.prod-title');
const productPrice = document.querySelector('.prod-price')
const productOriginalPrice = document.querySelector('.original-price');
const priceChange = document.getElementById('priceChange');
const shippingNote = document.getElementById('shippingNote');
const detailShippingCarrier = document.getElementById('detailShippingCarrier');
const authDetail = document.getElementById('authDetail');
const authNote = document.getElementById('authNote');
const authDetailRow = document.getElementById('authDetailRow');
const authDetailIcon = document.getElementById('authDetailIcon');
const authDetailTitle = document.getElementById('authDetailTitle');
const authDetailText = document.getElementById('authDetailText');
const conditionGroup = document.getElementById('conditionGroup');
const genderOption = document.getElementById('genderOption');
const genderGroup = document.getElementById('genderGroup');
const photoTrack = document.getElementById('photoTrack');
const photoCounter = document.getElementById('photoCounter');
// handleFavoriteClick expects the *container* of .liked (it does
// element.querySelector(".liked i")), same as productElement on a card.
// :not(.skeleton-item) scoping is required here for the same reason `sizes`
// below needs it -- the loading skeleton reuses the .single-pro-image class
// too, and a bare selector matches that (heart-less) copy first.
const singleProImage = document.querySelector('.single-pro-image:not(.skeleton-item)');
const smallImagesGroup = document.querySelector('.s-img-group');
const prevImgBtn = document.getElementById('prevImgBtn');
const nextImgBtn = document.getElementById('nextImgBtn');

// Populated by displayProductDetails() -- shared by the arrow buttons,
// thumbnail clicks, and touch swipe so they all move the same slider state.
let currentImages = [];
let currentImageIndex = 0;

// Scoped past .s_prod_details:not(.skeleton-item) -- the skeleton placeholder
// reuses the same .sizes class for layout, so a bare '.sizes' selector would
// grab the (hidden) skeleton's copy instead of the real one.
const sizes = document.querySelector('.s_prod_details:not(.skeleton-item) .sizes');
const sizeLabel = document.getElementById('size-label');

const reviewCount = document.getElementById('reviews-count');
const reviewsContainer = document.querySelector('.comments');

const writeReviewBtn = document.getElementById("writeReviewBtn");
const offerBtn = document.getElementById('offerBtn');
const editListingBtn = document.getElementById('editListingBtn');
const modalOverlay = document.querySelector('.modal-overlay');
const modalCloseBtns = document.querySelectorAll('.modal-close');
const offerModal = document.getElementById('offerModal');
const offerSent = document.getElementById('offerSent');
const viewOffersBtn = document.getElementById('viewOffersBtn');
const cartDrawerClose = document.getElementById('cartDrawerClose');
const cartDrawer = document.getElementById('cartDrawer');
const addToCartBtn = document.getElementById('addToCartBtn');
const cartDrawerBody = document.getElementById('cartDrawerBody');
const priceHistoryFilters = document.querySelectorAll('.chart-filter-grid .filter');
const buyBtn = document.getElementById('buyBtn');
const salesDrawer = document.getElementById('salesDrawer');
const salesDrawerBackdrop = document.getElementById('salesDrawerBackdrop');
const viewAllSalesBtn = document.getElementById('viewAllSalesBtn');

// The href scrolls to the panel; this re-opens it if the buyer collapsed it.
authNote.addEventListener('click', () => { authDetail.open = true; });

const actions = document.getElementById('productActions');
const listing = getProductData(productId);
let item;

loadProduct();
initCartDrawer().catch(error => console.error("Unable to initialize cart:", error));
initActions();

async function loadProduct() {
    try {
        const data = await listing;
        displayProductDetails(data);
        setBreadcrumb(data);
        productDetailsWrapper.classList.remove('is-loading');
        loadSeller(data);
    } catch (error) {
        console.error('Unable to load product:', error);
        productDetailsWrapper.classList.remove('is-loading');
        productDetailsWrapper.innerHTML = '<p role="alert">Couldn’t load this listing. <button type="button">Try again</button> or <a href="/shop/">browse the shop</a>.</p>';
        productDetailsWrapper.querySelector('button').onclick = () => location.reload();
        return;
    }

    const sales = fetchSalesPrices();
    displaySalesHistory(sales);
    loadPriceChart(sales);
    displayPricingKpis();
    displayReviews();
    renderProductSkeletons('proContainer');
    try {
        displayProducts(await loadRelateProducts());
    } catch (error) {
        console.error("Error fetching related products:", error);
    }
}

async function initActions() {
    try {
        const [data, viewer] = await Promise.all([listing, checkUserStatus()]);
        user = viewer;
        // Viewing your own listing -- swap the buyer actions for an edit
        // link instead, same ownership check as renderSellerOffersPanel()
        // below uses for the seller-offers panel.
        const isOwnListing = !!user && data.userId === user.userId;
        if (!isOwnListing && isReleaseLive(data) && !canPurchase(data)) {
            const buttons = [...actions.childNodes];
            actions.inert = false;
            actions.removeAttribute('aria-busy');
            await untilAvailable();
            actions.replaceChildren(...buttons);
        }
        offerBtn.style.display = isOwnListing ? 'none' : '';
        addToCartBtn.style.display = isOwnListing ? 'none' : '';
        buyBtn.style.display = isOwnListing ? 'none' : '';
        editListingBtn.style.display = isOwnListing ? '' : 'none';
        if (isOwnListing) {
            editListingBtn.href = `/seller?listingId=${productId}`;
        }

        actions.inert = false;
        actions.removeAttribute('aria-busy');
        // The server refuses early purchases too; this explains why there are no buttons.
        if (!isOwnListing && !isReleaseLive(data)) {
            const { longDate } = await import('../core/releaseCards.js');
            const date = data.releaseDate?.toDate();
            actions.innerHTML = `
                <p class="drop-notice" role="status">${date ? `Drops ${longDate(date)} at midnight Pacific time` : 'This item hasn’t dropped yet'}</p>
                <a class="cta-btn buy-btn" href="/releases">See the release calendar</a>`;
            return;
        }
        setAddToCartButtonState();
        initOfferPanels();
    } catch (error) {
        console.error('Unable to initialize product actions:', error);
        actions.inert = false;
        actions.removeAttribute('aria-busy');
        actions.innerHTML = '<a href="">Reload to try again</a>';
    }
}

// Says why the item can't be bought, and finishes once it can. A buyer who just
// left checkout often lands here a moment before their hold is let go.
function untilAvailable() {
    actions.innerHTML = '<p class="drop-notice" role="status">Currently unavailable</p>';
    return new Promise((resolve, reject) => {
        const stop = onSnapshot(doc(db, 'listings', productId), (snapshot) => {
            const item = snapshot.data();
            if (canPurchase(item)) {
                stop();
                resolve();
                return;
            }
            const held = item?.status === 'active' && stockCount(item) > 0;
            actions.firstElementChild.textContent = held
                ? 'Someone is checking out with this item. If they don’t buy it, it will be back in a few minutes.'
                : 'Currently unavailable';
        }, reject);
    });
}

/* ==== EVENT LISTENERS ===== */

// The one place that opens, swaps and closes the offer popups. Pass null to close.
// The CSS animates these classes, so nothing here waits on a timer.
function showOfferPopup(popup) {
    modalOverlay.classList.toggle('show', !!popup);
    offerModal.classList.toggle('active', popup === offerModal);
    offerSent.classList.toggle('active', popup === offerSent);
    document.body.style.overflow = popup ? 'hidden' : '';
    // Keeps the keyboard and screen readers inside the open popup.
    for (const el of document.body.children) if (el !== modalOverlay) el.inert = !!popup;
    (popup || offerBtn).focus({ preventScroll: true });
}

offerBtn.addEventListener('click', (event) => {
    event.preventDefault(); // href="#" would jump the page to the top
    setOfferModalData();
    showOfferPopup(offerModal);
})

// Only a press that starts on the backdrop closes, so dragging to select the
// amount and letting go outside the popup doesn't.
let pressedBackdrop = false;
modalOverlay.addEventListener('pointerdown', (event) => {
    pressedBackdrop = event.target === modalOverlay;
});
modalOverlay.addEventListener('click', (event) => {
    if (pressedBackdrop && event.target === modalOverlay) showOfferPopup(null);
});
modalOverlay.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') showOfferPopup(null);
});

// querySelectorAll, not querySelector -- the offer modal and the "offer
// sent" panel each have their own .modal-close button (plus a third, unused
// one on the dormant review modal). A single querySelector only ever wired
// the first one in the DOM, so the offer modal/offer-sent close (X) buttons
// silently did nothing.
modalCloseBtns.forEach((btn) => {
    btn.addEventListener('click', () => showOfferPopup(null));
});

viewOffersBtn?.addEventListener('click', async () => {
    try {
        const data = await listing;
        window.location.href = `/sellerProfile/offers?id=${data.userId}`;
    } catch (error) {
        console.error("Error navigating to offers conversation:", error);
    }
});

viewAllSalesBtn?.addEventListener('click', () => {
    salesDrawer.classList.add('is-open');
});

salesDrawerBackdrop?.addEventListener('click', () => {
    salesDrawer.classList.remove('is-open');
});

addToCartBtn.addEventListener('click', () => {
    addToCart(productId,user);

    cartDrawer.classList.add('is-open');
    addToCartBtn.classList.add('disabled');

});

buyBtn.addEventListener('click', async () => {
    sessionStorage.setItem('item', JSON.stringify(item))
    window.location.href = `/checkout?listingId=${productId}`
})

// Keep the button in sync when the cart changes elsewhere (drawer delete,
// bag page delete) -- both dispatch 'cartUpdated' from removeFromCart().
window.addEventListener('cartUpdated', setAddToCartButtonState);

prevImgBtn.addEventListener('click', () => showImage(currentImageIndex - 1));
nextImgBtn.addEventListener('click', () => showImage(currentImageIndex + 1));

// The browser moves the row on a swipe, so note which photo it stopped on.
// Waiting for the scroll to settle keeps two quick arrow taps from counting
// a halfway position as the current photo.
let photoSettleTimer;
photoTrack.addEventListener('scroll', () => {
    loadOtherPhotos();
    const visibleIndex = Math.round(photoTrack.scrollLeft / photoTrack.clientWidth);
    markVisiblePhoto(visibleIndex);
    clearTimeout(photoSettleTimer);
    photoSettleTimer = setTimeout(() => { currentImageIndex = visibleIndex; }, 120);
}, { passive: true });

/* ==== ASYNC FUNCTIONS ===== */

// The button only greys itself out in the click handler below, so a refresh
// forgets that state -- this checks the cart (Firestore for logged-in users,
// localStorage for guests, both via getCartItems()) on load and re-applies it.
async function setAddToCartButtonState() {
    try {
        const cartItems = await getCartItems(user);
        const alreadyInCart = cartItems.some(item => item.listingId === productId);

        if (alreadyInCart) {
            addToCartBtn.classList.add('disabled');
        } else {
            addToCartBtn.classList.remove('disabled');
        }
    } catch (error) {
        console.error("Error checking cart state for add-to-cart button:", error);
    }
}

async function getProductData(productId) {
    if (!productId) throw new Error('Missing listing ID');
    const snapshot = await getDoc(doc(db, 'listings', productId));
    if (!snapshot.exists()) throw new Error('Listing unavailable');
    return snapshot.data();
}

// Same query shape as fetchActiveListings in pages/sellerProfile.js -- public
// page, so only "active" listings count toward what a viewer sees/can buy.
async function fetchSellerActiveListingsCount(sellerId) {
    const q = query(
        collection(db, "listings"),
        where("userId", "==", sellerId),
        where("status", "==", "active")
    );

    const snapshot = await getCountFromServer(q);
    return snapshot.data().count;
}

async function getReviews() {
    const q = query(
        collection(db, "reviews"),
        where("productId", "==", productId)
    );

    const docSnapshot = await getDocs(q);
    return docSnapshot;

}

async function displayReviews() {
    showLoader(reviewsContainer);
    try {
        const reviews = await getReviews();

        if (reviews.empty) {
            document.querySelector('.sm-reviews-section').style.display = 'none';
            return;
        }

        getTotalReviews(reviews);

        reviewsContainer.innerHTML = "";
        reviews.forEach(review => {
            const reviewData = review.data()

            const div = document.createElement('div');
            div.classList.add('comment-container');
            div.innerHTML = `<div class="rating-timestamp" style="display: flex">
                <div class="stars" id="stars">
                    ${ratingStars(reviewData.rating)}
                  </div>
                  <span class="comment-date">${formatFirebaseDate(reviewData.createdAt)}</span>
                </div>

                <div class="active-comment">
                  <div class="comment">
                    <p>${escapeHtml(reviewData.description)}</p>
                  </div>
                  <div class="user-pfp" style="display: flex">
                    <div class="user">
                      <img src="${escapeHtml(reviewData.reviewerPhoto || '/images/default-avatar.svg')}" alt="${escapeHtml(reviewData.altImage)}" loading="lazy" />
                    </div>
                    <div class="user-name">
                      <a href="#">${escapeHtml(reviewData.reviewerUsername)}</a>
                    </div>
                  </div>
                </div>`;

            reviewsContainer.append(div);
        })
    } catch (error) {
        console.error("Error fetching reviews:", error);
    } finally {
        hideLoader(reviewsContainer);
    }
}

// Wraps the index so the arrows loop around both ends of the array instead
// of dead-ending at the first/last image. (A swipe stops at the ends.)
function showImage(index) {
    if (!currentImages.length) return;
    const previousIndex = currentImageIndex;
    currentImageIndex = (index + currentImages.length) % currentImages.length;
    // Only slide to a neighbour. Sliding further would rush past every photo
    // in between, backwards when the arrows loop.
    const isNeighbour = Math.abs(currentImageIndex - previousIndex) <= 1;
    photoTrack.scrollTo({
        left: currentImageIndex * photoTrack.clientWidth,
        behavior: isNeighbour ? 'auto' : 'instant'
    });
}

// Keeps the "3 / 8" counter and the outlined thumbnail on the photo in view.
function markVisiblePhoto(index) {
    const thumbnail = smallImagesGroup.children[index];
    if (!thumbnail || thumbnail.hasAttribute('aria-current')) return;
    smallImagesGroup.querySelector('[aria-current]')?.removeAttribute('aria-current');
    thumbnail.setAttribute('aria-current', 'true');
    // Not scrollIntoView(), which could also scroll the page.
    smallImagesGroup.scrollTo({
        left: thumbnail.offsetLeft - (smallImagesGroup.clientWidth - thumbnail.offsetWidth) / 2
    });
    photoCounter.textContent = currentImages.length > 1 ? `${index + 1} / ${currentImages.length}` : '';
}

function createPhotoSlide(image, index, productName) {
    const slide = document.createElement('div');
    slide.classList.add('photo-slide', 'skeleton');

    const img = document.createElement('img');
    img.alt = index === 0 ? productName : `${productName}, photo ${index + 1}`;
    img.fetchPriority = index === 0 ? 'high' : 'low';
    img.dataset.src = image.url;
    slide.append(img);
    return slide;
}

function loadPhoto(img) {
    img.src = img.dataset.src;
    img.removeAttribute('data-src');
    revealImageWhenLoaded(img, () => img.parentElement.classList.remove('skeleton'));
}

// The main photo gets the connection to itself first: these files are large,
// and loading them all at once made it wait for the rest. Swiping early also
// calls this, so a stuck main photo can't hold back the others.
function loadOtherPhotos() {
    singleProImage.querySelectorAll('img[data-src]').forEach(loadPhoto);
}

function loadSeller(data) {
    sellerProfileLink.href = `/sellerProfile?id=${data.userId}`;
    sellerName.textContent = 'View seller';
    fetchSellerActiveListingsCount(data.userId)
        .then(count => { sellerListingsCount.textContent = count; })
        .catch(error => console.error('Unable to count listings:', error));

    getUserProfile(data.userId).then(displaySeller);
    const primary = data.images.find(image => image.isPrimary) || data.images[0];
    item = {
        sellerName: 'Seller',
        sellerPicture: '/images/default-avatar.svg',
        sellerId: data.userId,
        listingId: productId,
        listingPrice: data.listingPrice,
        image: primary?.url,
        size: data.size,
        quantity: 1,
        brand: data.brand,
        productName: data.productName,
        shipping: data.shipping,
        shippingCost: data.shipping?.estimateRate || 0,
        shippingFrom: ''
    };
}

function displaySeller(sellerProfile) {
    item.sellerName = sellerProfile.username || 'Seller';
    item.sellerPicture = sellerProfile.profileImage || '/images/default-avatar.svg';
    sellerProfilePicture.src = item.sellerPicture;
    sellerName.textContent = sellerProfile.username || 'Unknown Seller';

    sellerVerifiedTag.style.display = sellerProfile.isVerifiedSeller ? '' : 'none';
    sellerTrustedTag.style.display = sellerProfile.isTrustedSeller ? '' : 'none';

    // Same "hide instead of showing a fake 0/5" gate as sellerProfile.js/profile.js.
    const totalRatings = sellerProfile.ratings?.metrics?.totalRatings || 0;
    if (totalRatings > 0) {
        sellerRatingStat.style.display = '';
        sellerRatingStars.innerHTML = renderRatingStars(sellerProfile.stats?.rating || 0);
        sellerRating.textContent = sellerProfile.stats?.rating;
        sellerReviewCount.textContent = `(${totalRatings})`;
    } else {
        sellerRatingStat.style.display = 'none';
    }

    sellerSalesCount.textContent = sellerProfile.salesCount ?? '—';
}

function displayProductDetails(data) {
    handleFavoriteClick(singleProImage, productId, data);

    productCategory.textContent = data.category;

    // Same priority as the card renderers (global.js/this file's related-
    // products grid): authenticated means this exact item already passed
    // review; isAuthenticationEligible means it hasn't yet but mandatorily
    // will before it ships (enforced server-side at checkout regardless).
    const authStatus = data.authenticated ? 'authenticated'
        : isAuthenticationEligible(data) ? 'eligible'
        : 'none';
    const authCopy = AUTH_DETAIL_COPY[authStatus];

    authBadge.style.display = authCopy.badge ? '' : 'none';
    authBadgeText.textContent = authCopy.badge || '';
    authNote.hidden = authStatus !== 'none';

    authDetailIcon.classList.add(authCopy.icon);
    authDetailTitle.textContent = authCopy.title;
    authDetailText.textContent = authCopy.text;
    authDetailRow.classList.add(`auth-detail--${authStatus}`);
    // Keep the disclosure visible before the buyer chooses to purchase.
    authDetail.open = authStatus === 'none';

    productTitle.textContent = data.productName;
    productPrice.textContent = `$${data.listingPrice.toFixed(2)}`;

    // Same momentum rule as the shop-grid cards (global.js's
    // displayProducts): only strike through the old price on an actual
    // drop, and show the matching % OFF / trend-up badge either way.
    const { hasPriceHistory, priceDropped, momentumPercent } = getPriceMomentum(data.listingPrice, data.originalPrice);

    productOriginalPrice.textContent = priceDropped ? `$${data.originalPrice.toFixed(2)}` : '';

    priceChange.style.display = hasPriceHistory ? '' : 'none';
    priceChange.innerHTML = !hasPriceHistory
        ? ''
        : priceDropped
        ? `<div class="product-discount"><p>${momentumPercent}% OFF</p></div>`
        : `<div class="price-trend trend-up"><i class="fa-solid fa-arrow-trend-up"></i><span>+${momentumPercent}%</span></div>`;


    // The buyer is never charged for shipping, whether the seller chose a
    // Hexxo prepaid label or self-ship -- a prepaid label's courier rate
    // is deducted from the seller's payout instead (see
    // purchaseShippingLabel in server.js), so this is always "Free
    // shipping" from the buyer's side.
    shippingNote.textContent = '+ Free shipping';

    // Only the prepaid (Hexxo label) path stores listing.shipping; the
    // self-ship path leaves it empty. textContent, not innerHTML --
    // service_name is written client-side by the seller form.
    detailShippingCarrier.textContent = data.shipping?.service_name
        ? `Ships via ${data.shipping.service_name} with a Hexxo prepaid label.`
        : 'Ships directly from the seller with their carrier of choice.';

    const productMainImage = data.images?.find(image => image.isPrimary) || data.images?.[0];
    if (!productMainImage?.url) throw new Error('Missing listing photo');

    // Main photo first, so the row opens at its start.
    currentImages = [productMainImage, ...data.images.filter(image => image !== productMainImage)];

    // Single-image listings have nothing to slide between.
    const hasMultipleImages = currentImages.length > 1;
    prevImgBtn.style.display = hasMultipleImages ? '' : 'none';
    nextImgBtn.style.display = hasMultipleImages ? '' : 'none';

    smallImagesGroup.innerHTML = "";

    currentImages.forEach((image, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.classList.add('s-img-col', 'skeleton');
        button.setAttribute('aria-label', `Show photo ${index + 1} of ${currentImages.length}`);
        button.addEventListener('click', () => showImage(index));

        const img = document.createElement('img');
        img.classList.add('s-img');
        img.loading = 'lazy';
        img.fetchPriority = 'low';
        img.alt = '';
        img.dataset.src = image.url;

        button.append(img);
        smallImagesGroup.append(button);
    });
    photoTrack.replaceChildren(...currentImages.map((image, index) => createPhotoSlide(image, index, data.productName)));
    // Last, because a cached main photo can finish instantly and load the rest.
    const mainPhoto = photoTrack.querySelector('img');
    loadPhoto(mainPhoto);
    revealImageWhenLoaded(mainPhoto, loadOtherPhotos);
    markVisiblePhoto(0);

    // Collectibles' "size" field holds the sub-type (e.g. "Trading
    // Cards"), not a wearable size -- show brand there instead.
    const isCollectibles = data.category === 'collectibles';
    const sizeOrBrand = isCollectibles ? data.brand : data.size;
    sizeLabel.textContent = isCollectibles ? 'Brand:' : 'Size:';
    sizes.innerHTML = `<button class="size-btn">${escapeHtml(sizeOrBrand)}</button>`;

    // categoryMeta only carries 'men'/'women' for gendered categories
    // (Sneakers/Shoes/Apparel) -- see seller.js's category dropdown
    // split -- unrendered categories like Accessories have no letter.
    const genderLetter = data.categoryMeta === 'men'
        ? 'M'
        : data.categoryMeta === 'women'
        ? 'W'
        : '';

    // Same chip styling as the Size selector above -- CSS capitalize on
    // #conditionGroup handles the lowercase condition select values
    // (seller.html's <select id="condition"> stores "new", "like new", etc).
    conditionGroup.innerHTML = data.condition
        ? `<button class="size-btn">${escapeHtml(data.condition)}</button>`
        : '';

    genderOption.style.display = genderLetter ? '' : 'none';
    genderGroup.innerHTML = genderLetter ? `<button class="size-btn">${genderLetter}</button>` : '';

    setProductDescription(data);
}

function setBreadcrumb(data) {
    const breadcrumb = document.querySelector('.product-breadcrumb');
    // console.log("product data:", data);

    // categoryMeta ("men"/"women") maps to the /mens and /women routes in
    // server.js -- "men" needs the extra "s", "women" is already an exact match.
    const categoryMetaRoutes = { men: "/mens", women: "/women" };
    const categoryMetaRoute = categoryMetaRoutes[data.categoryMeta] || "/shop/";

    breadcrumb.innerHTML = `
        <li><a href="/">Home</a></li>
        <li>></li>
        <li><a href="${categoryMetaRoute}">${escapeHtml(data.categoryMeta)}</a></li>
        <li>></li>
        <li><a href="${categoryMetaRoute}?category=${encodeURIComponent(data.category)}"><strong>${escapeHtml(data.category)}</strong></a></li>
    `
}

async function setOfferModalData() {
    const offerBody = document.getElementById('offerBody');

    showLoader(offerBody);
    let data;
    try {
        data = await listing;
    } catch (error) {
        console.error("Error fetching offer product data:", error);
        return;
    } finally {
        hideLoader(offerBody);
    }

    const productMainImage = data.images.find(image => image.isPrimary === true) || data.images[0];

    offerBody.innerHTML = '';
    offerBody.innerHTML = `
        <div class="offer-info">
          <img src="${escapeHtml(productMainImage.url)}" alt="" loading="lazy">
          <div class="product-info">
            <p class="product-brand">${escapeHtml(data.productName)}</p>
            ${data.size ? `<p class="product-size">Size: ${escapeHtml(data.size)}</p>` : ''}
            <p class="product-price">$${Number(data.listingPrice).toFixed(2)}</p>
          </div>
        </div>
        <div class="offer-input">
          <label for="offerInput">Your offer</label>
          <div class="offer-input-field">
            <span aria-hidden="true">$</span>
            <input type="number" inputmode="decimal" min="0" step="0.01" id="offerInput" placeholder="0" aria-describedby="offerHelp">
          </div>
          <p class="offer-help" id="offerHelp" aria-live="polite"></p>
        </div>
        <div class="offer-suggestions" role="group" aria-label="Quick offers">
          ${[10, 15, 20].map((percent) => {
            const price = calculateDiscountPrice(percent, data.listingPrice);
            return `
          <button type="button" class="offer-suggestion" data-value="${price}">
            <span>${percent}% Off</span>
            <span>$${price}</span>
          </button>`;
          }).join('')}
        </div>
        <div class="offer-tooltip" id="offerTooltip">
          <i class="fa-solid fa-circle-info" aria-hidden="true"></i>
          <p>The seller has 24 hours to reply. If they accept, you have 24 hours to buy at your price.</p>
        </div>
        <button class="send-offer-btn" id="sendOfferBtn" type="button">Send Offer</button>
    `;

    const sendOfferBtn = document.getElementById('sendOfferBtn');
    sendOfferBtn.disabled = true;

    const offerSuggestions = document.querySelectorAll('.offer-suggestion');
    
    const offerInput = document.getElementById('offerInput');
    const offerHelp = document.getElementById('offerHelp');

    // Whole cents, so the amount on the button is exactly the amount sent.
    const offerAmount = () => Math.round(Number(offerInput.value) * 100) / 100;

    // The one place that sets the button state and helper line, so typing
    // and chip clicks can't disagree about whether an offer is sendable.
    function refreshOffer() {
        const amount = offerAmount();
        const { valid, text } = describeOffer(amount, Number(data.listingPrice));
        sendOfferBtn.disabled = !valid;
        sendOfferBtn.textContent = valid ? `Send offer · $${amount.toFixed(2)}` : 'Send offer';
        offerHelp.classList.remove('error');
        offerHelp.textContent = text;
        offerSuggestions.forEach(suggestion => {
            const picked = Number(suggestion.dataset.value) === amount;
            suggestion.classList.toggle('active', picked);
            suggestion.setAttribute('aria-pressed', picked);
        });
    }
    refreshOffer();

    offerInput.addEventListener('input', refreshOffer);

    sendOfferBtn.addEventListener('click', async () => {
        sendOfferBtn.disabled = true;
        sendOfferBtn.textContent = 'Sending…';
        offerBody.inert = true; // editing mid-send would turn Send back on

        try {
            await submitOffer(offerAmount());
            showOfferPopup(offerSent);
            await renderBuyerOfferStatus();
        } catch (error) {
            refreshOffer();
            offerHelp.classList.add('error');
            // fetch throws a TypeError when the request never reached the server.
            offerHelp.textContent = error instanceof TypeError
                ? 'Couldn’t send your offer. Check your connection and try again.'
                : error.message;
        } finally {
            offerBody.inert = false;
        }
    });

    offerSuggestions.forEach(suggestion => {
        suggestion.addEventListener('click', () => {
            offerInput.value = suggestion.dataset.value;
            refreshOffer();
        })
    });
}
  
async function submitOffer(offerAmount) {
    if (!user) {
        throw new Error("Please log in to make an offer");
    }

    const res = await fetch(`/api/products/${productId}/offer`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${user.idToken}`,
        },
        body: JSON.stringify({ offerAmount }),
    });

    const result = await res.json();
    if (!res.ok) {
        throw new Error(result.message || "Failed to send offer");
    }

    return result;
}

async function respondToOffer(offerId, action, counterAmount) {
    const res = await fetch(`/api/offers/${offerId}/respond`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${user.idToken}`,
        },
        body: JSON.stringify({ action, counterAmount }),
    });

    const result = await res.json();
    if (!res.ok) {
        throw new Error(result.message || "Failed to respond to offer");
    }

    return result;
}

// Renders the logged-in buyer's own negotiation thread on this listing (if
// any). Re-rendered after every accept/reject/counter so the panel always
// reflects whichever side's turn it now is.
async function renderBuyerOfferStatus() {
    const panel = document.getElementById('offerStatusPanel');
    if (!user) return;

    let offer;
    try {
        const res = await fetch(`/api/products/${productId}/offers/mine`, {
            headers: { "Authorization": `Bearer ${user.idToken}` },
        });
        ({ offer } = await res.json());
    } catch (error) {
        console.error("Error fetching offer status:", error);
        return;
    }

    if (!offer) {
        panel.style.display = 'none';
        return;
    }

    const canRespond = offer.status === "active" && offer.turn === "buyer";

    panel.style.display = 'block';
    panel.innerHTML = `
        <p class="offer-status-text">${escapeHtml(offerStatusLabel(offer))}</p>
        ${canRespond ? `
            <div class="offer-status-actions">
                <button type="button" class="offer-accept-btn" id="buyerAcceptBtn">Accept</button>
                <button type="button" class="offer-reject-btn" id="buyerRejectBtn">Decline</button>
                <input type="number" class="offer-counter-input" id="buyerCounterInput" placeholder="Counter amount">
                <button type="button" class="offer-counter-btn" id="buyerCounterBtn">Counter</button>
            </div>
        ` : ''}
    `;

    if (!canRespond) return;

    document.getElementById('buyerAcceptBtn').addEventListener('click', async () => {
        try {
            await respondToOffer(offer.id, "accept");
            await renderBuyerOfferStatus();
        } catch (error) {
            alert(error.message);
        }
    });

    document.getElementById('buyerRejectBtn').addEventListener('click', async () => {
        try {
            await respondToOffer(offer.id, "reject");
            await renderBuyerOfferStatus();
        } catch (error) {
            alert(error.message);
        }
    });

    document.getElementById('buyerCounterBtn').addEventListener('click', async () => {
        const counterAmount = document.getElementById('buyerCounterInput').value;
        try {
            await respondToOffer(offer.id, "counter", counterAmount);
            await renderBuyerOfferStatus();
        } catch (error) {
            alert(error.message);
        }
    });
}

// Only rendered when the current viewer owns this listing -- lets a seller
// accept/reject/counter offers right from their own product page. A proper
// Selling > Offers dashboard (mirroring the existing Selling > Orders tab)
// would be the natural next step, but that's a bigger addition than this
// page warrants on its own.
async function renderSellerOffersPanel(sellerId) {
    const panel = document.getElementById('sellerOffersPanel');
    const list = document.getElementById('sellerOffersList');
    if (!user || sellerId !== user.userId) return;

    let offers;
    try {
        const res = await fetch(`/api/products/${productId}/offers`, {
            headers: { "Authorization": `Bearer ${user.idToken}` },
        });
        ({ offers } = await res.json());
    } catch (error) {
        console.error("Error fetching seller offers:", error);
        return;
    }

    if (!offers || !offers.length) {
        panel.style.display = 'none';
        return;
    }

    panel.style.display = 'block';
    list.innerHTML = offers.map((offer) => `
        <div class="seller-offer-row" data-offer-id="${escapeHtml(offer.id)}">
            <p class="seller-offer-amount">$${escapeHtml(offer.offerAmount)}</p>
            <p class="seller-offer-turn">${offer.turn === "seller" ? "Awaiting your response" : "Waiting on buyer"}</p>
            ${offer.turn === "seller" ? `
                <div class="offer-status-actions">
                    <button type="button" class="offer-accept-btn" data-action="accept">Accept</button>
                    <button type="button" class="offer-reject-btn" data-action="reject">Decline</button>
                    <input type="number" class="offer-counter-input" data-input="counter" placeholder="Counter amount">
                    <button type="button" class="offer-counter-btn" data-action="counter">Counter</button>
                </div>
            ` : ''}
        </div>
    `).join('');

    list.querySelectorAll('.seller-offer-row').forEach((row) => {
        const offerId = row.dataset.offerId;

        row.querySelectorAll('button[data-action]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const action = btn.dataset.action;
                const counterAmount = row.querySelector('[data-input="counter"]')?.value;

                try {
                    await respondToOffer(offerId, action, counterAmount);
                    await renderSellerOffersPanel(sellerId);
                } catch (error) {
                    alert(error.message);
                }
            });
        });
    });
}

async function initOfferPanels() {
    if (!user) return;

    try {
        await Promise.all([
            renderBuyerOfferStatus(),
            listing.then((productData) => renderSellerOffersPanel(productData.userId)),
        ]);
    } catch (error) {
        console.error("Error initializing offer panels:", error);
    }
}

async function getOfferKpis() {
    // Routed through the server (not a direct Firestore read) -- see
    // server.js's /api/products/:id/offer-summary for why.
    const res = await fetch(`/api/products/${productId}/offer-summary`);


    if (!res.ok) {
        throw new Error(`Failed to fetch offer summary: ${res.status}`);
    }

    return await res.json();
}

async function loadRelateProducts() {
    const data = await listing;
    const productsCollection = collection(db, "listings");

    // Tier A: related by brand + category
    const baseConstraints = [where("status", "==", "active"),where("productName","!=", data.productName), where("brand", "==", data.brand), where("category", "==", data.category)];
    const q = query(productsCollection, ...baseConstraints, limit(20));

    const querySnapshot = await getDocs(q);
    const visibleDocs = querySnapshot.docs.filter((doc) => canPurchase(doc.data()));

    if (visibleDocs.length > 0) {
        return visibleDocs;
    }

    // Tier B: no related products for this brand/category combo — fall back to
    // the newest active listings in the same category ("just dropped"), same
    // pattern as home.js's justDropped(). Firestore won't let us combine an
    // inequality filter on productId with orderBy("createdAt"), so we over-fetch
    // by 1 and filter the current product out client-side instead.
    const FALLBACK_LIMIT = 16;
    const fallbackQuery = query(
        productsCollection,
        where("status", "==", "active"),
        where("category", "==", data.category),
        orderBy("createdAt", "desc"),
        limit(FALLBACK_LIMIT + 1)
    );

    const fallbackSnapshot = await getDocs(fallbackQuery);

    return fallbackSnapshot.docs
        .filter((doc) => doc.id !== productId && canPurchase(doc.data()))
        .slice(0, FALLBACK_LIMIT);
}

async function displaySalesHistory(salesRequest) {
    let dates = [];
    let prices = [];
    try {
        ({ dates, prices } = await salesRequest);
    } catch (error) {
        console.error("Error fetching sales history:", error);
    }

    const sales = buildSalesHistory(dates, prices);
    const mostRecentSale = sales[sales.length - 1];
    const average = sales.reduce((sum, sale) => sum + sale.price, 0) / sales.length;
    const formatPrice = (price) => `$${(price || 0).toFixed(2)}`;
    // ValueAt = what it's going for now: the middle of the last 5 sales, so one odd sale can't swing it.
    const recent = sales.slice(-5).map((sale) => sale.price).sort((a, b) => a - b);
    const middle = Math.floor(recent.length / 2);
    const valueAt = recent.length % 2 ? recent[middle] : (recent[middle - 1] + recent[middle]) / 2;

    // From the same sales the chart shows, not numbers saved on this one listing.
    document.getElementById('averageSalesPrice').textContent = formatPrice(average);
    document.getElementById('marketValue').textContent = formatPrice(valueAt);

    const lastSalePriceEl = document.getElementById('lastSalePrice');
    if (lastSalePriceEl) {
        lastSalePriceEl.textContent = formatPrice(mostRecentSale?.price);
    }

    if (!salesDrawer) return;

    // Most recent sale first, like StockX's sales feed — buildSalesHistory
    // sorts oldest -> newest so trend math reads correctly, so reverse for display.
    salesDrawer.innerHTML = `
      <div class="cart-drawer-header">
        <h2>All sales</h2>
        <button type="button" class="modal-close" id="salesDrawerClose" aria-label="Close sales history">
          <i class="fa-solid fa-xmark"></i>
        </button>
      </div>
      <div class="cart-drawer-body">
        ${sales.length ? [...sales].reverse().map(saleRowTemplate).join('') : '<p>No sales yet.</p>'}
      </div>
    `;

    document.getElementById('salesDrawerClose')?.addEventListener('click', () => {
        salesDrawer.classList.remove('is-open');
    });
}

async function displayPricingKpis() {
    try {
        const offers = await getOfferKpis();

        document.getElementById('highestOffer').textContent = `$${offers.highest.toFixed(2) || 0}`;
        document.getElementById('lowestOffer').textContent = `$${offers.lowest.toFixed(2) || 0}`;
    } catch (error) {
        console.error("Error fetching pricing KPIs:", error);
    }
}

/* ==== HELPER FUNCTIONS ===== */

function ratingStars(maxRatings = 5) {
    let ratingHTML = '';
    
    const totalStars = parseInt(maxRatings);
    for(let i = 1; i <= totalStars; i++) {
        ratingHTML += 
        `
        <span class="star" data-value="${i}" aria-label="${i} out of ${totalStars} stars">
            <i class="fa-solid fa-star"></i>
        </span>`
    }

    return ratingHTML;
}

// Decides whether an offer can be sent and what the helper line says.
function describeOffer(amount, price) {
    if (!(amount > 0)) {
        return { valid: false, text: 'Pick a quick offer or type your own.' };
    }
    if (amount === price) {
        return { valid: true, text: 'Same as the asking price' };
    }
    if (amount > price) {
        return { valid: true, text: `$${(amount - price).toFixed(2)} above asking` };
    }
    const percent = Math.round((1 - amount / price) * 100);
    return { valid: true, text: `$${(price - amount).toFixed(2)} below asking, ${percent}% off` };
}

function calculateDiscountPrice(discountAmount, price) {
    let discount = parseFloat(price * (discountAmount/100)).toFixed(2);
    return (price - discount).toFixed(2);
}

function setProductDescription(data) {
    const productDescription = document.getElementById('detail-product');
    // Panel is open by default, so never show "undefined" for older listings without one.
    productDescription.innerText = data.description || 'No description provided.';
}

// Zip fetchSalesPrices' two parallel arrays into records, oldest -> newest, so
// each sale's trend can be measured against the one immediately before it.
function buildSalesHistory(dates, prices) {
    const sales = dates
        .map((date, i) => ({ date, price: prices[i] }))
        .sort((a, b) => a.date - b.date);

    return sales.map((sale, i) => {
        const previousPrice = i > 0 ? sales[i - 1].price : null;
        const percentChange = previousPrice
            ? ((sale.price - previousPrice) / previousPrice) * 100
            : null;

        return { ...sale, percentChange };
    });
}

function getTotalReviews(reviews) {
    const count = reviews.docs?.length ?? 0;
    const reviewCount = document.getElementById('reviewsCount');
    if (reviewCount) {
        reviewCount.innerText = `(${count})`;
    }
    
}

function saleRowTemplate(sale) {
    const dateStr = sale.date.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
    });

    const trendHTML = sale.percentChange === null
        ? ''
        : `<span class="stat-delta ${sale.percentChange >= 0 ? 'up' : 'down'}">
             <i class="fa-solid fa-arrow-trend-${sale.percentChange >= 0 ? 'up' : 'down'}"></i>
             ${Math.abs(sale.percentChange).toFixed(2)}%
           </span>`;

    return `
    <div class="sale-row">
        <div class="sale-row-info">
            <span class="sale-price">$${sale.price.toFixed(2)}</span>
            <span class="sale-date">${dateStr}</span>
        </div>
        ${trendHTML}
    </div>`;
}

function displayProducts(products) {
    const productsContainer = document.querySelector('.pro-container');
    // clear existing products
    productsContainer.innerHTML = "";
    // console.log(products)
    // display
    if (products.length === 0) {
      // Tier A (related) and tier B (just dropped, same category) both came up
      // empty, so invite the user to fill the gap instead of a dead-end message.
      // Reuses .chart-empty-state so this matches the price-history empty state
      // above it on the same page.
      productsContainer.style.justifyContent = 'center';
      productsContainer.innerHTML = `
        <div class="chart-empty-state no-results-invite">
          <i class="fa-solid fa-box-open"></i>
          <h3>Nothing here yet</h3>
          <p>Be the first to list an item like this.</p>
          <a href="/seller" class="no-results-cta">List an item</a>
        </div>
      `;
      return;
    }
    products.forEach((doc) => {
      const productData = doc.data();
      const productElement = document.createElement("div");
      productElement.classList.add("pro");
      productElement.onclick = () => {
        window.location.href = `/shop/product.html?id=${doc.id}`;
      };

      // originalPrice only gets set when a seller edits listingPrice on an
      // existing listing (see seller.js collectListingInfo()) -- it's the
      // price right before that edit, not a fixed retail/MSRP value. That
      // makes it exactly "previousPrice" for a momentum calculation.
      const previousPrice = productData.originalPrice;
      const currentPrice = productData.listingPrice;
      const hasPriceHistory =
        typeof previousPrice === "number" &&
        previousPrice > 0 &&
        previousPrice !== currentPrice;

      // momentum = (currentPrice - previousPrice) / previousPrice
      const priceMomentum = hasPriceHistory
        ? (currentPrice - previousPrice) / previousPrice
        : 0;
      const momentumPercent = Math.round(Math.abs(priceMomentum) * 100);
      const priceDropped = hasPriceHistory && priceMomentum < 0;

      const originalPriceHTML = priceDropped
        ? `<span class="orgin-price">$${previousPrice.toFixed(2)}</span>`
        : "";
      // "% OFF" and the trend arrow would show the identical number here --
      // both come from the same single previousPrice data point -- so only
      // one renders: "% OFF" for a drop (familiar shopper language), the
      // trend-up arrow for an increase (no "% OFF" equivalent applies there).
      const priceChangeHTML = !hasPriceHistory
        ? ""
        : priceDropped
        ? `<div class="price-change">
            <div class="product-discount">
              <p>${momentumPercent}% OFF</p>
            </div>
          </div>`
        : `<div class="price-change">
            <div class="price-trend trend-up">
              <i class="fa-solid fa-arrow-trend-up"></i>
              <span>+${momentumPercent}%</span>
            </div>
          </div>`;

      // Collectibles' "size" field actually holds the sub-type (e.g. "Trading
      // Cards"), not a wearable size, so the card shows brand instead there.
      const isCollectibles = productData.category === 'collectibles';
      const sizeOrBrand = isCollectibles ? productData.brand : productData.size;
      const sizeConditionHTML = sizeOrBrand
        ? `<p class="pro-meta">
            ${escapeHtml(isCollectibles ? sizeOrBrand : `Size ${sizeOrBrand}`)}${productData.condition ? ` | ${escapeHtml(productData.condition)}` : ''}
          </p>`
        : '';

      // The buyer is never charged for shipping, whether the seller chose a
      // Hexxo prepaid label or self-ship -- a prepaid label's courier rate
      // is deducted from the seller's payout instead (see
      // purchaseShippingLabel in server.js), so this is always "Free
      // shipping" from the buyer's side.
      const shippingHTML = `<span class="shipping-note">+ Free shipping</span>`;

      // authenticated (set by seller.js from an approved authenticationRequests
      // doc) means this exact item has already been checked.
      // isAuthenticationEligible() is the weaker claim -- not checked yet,
      // but mandatorily will be as part of checkout before it ships
      // (server.js's /create-checkout-session enforces this itself). Same
      // priority order as global.js's displayProducts and checkout.js's own
      // authenticationBadgeHTML.
      const authBadgeHTML = productData.authenticated
        ? `<div class="auth-badge auth-badge--card">
            <img src="/images/hexxo_auth_badge.png" alt="">
            <span>Authenticity Guarantee</span>
          </div>`
        : isAuthenticationEligible(productData)
        ? `<div class="auth-badge auth-badge--card">
            <img src="/images/hexxo_auth_badge.png" alt="">
            <span>Authenticity Check</span>
          </div>`
        : '';

      productElement.innerHTML = `

              <!--- Image container-->
              <div class="product-image">
                <div class="liked">
                  <i class="fa-regular fa-heart"></i>
                  <span class="favorites-count"></span>
                </div>

                <img
                  src="${escapeHtml(productData.images[0].url)}"
                  class="image-custom"
                  alt="${escapeHtml(productData.productName)}"
                  loading="lazy"
                />
              </div>
              <!--- Image container-->

              <!-- product details -->
              <div class="des">
                <div class="price-description">
                  <p class="product-name">
                    ${escapeHtml(productData.productName)}
                  </p>

                  ${sizeConditionHTML}

                  <div class="pro-price">
                    <div class="price-list">
                      <span class="listing-price">$${productData.listingPrice.toFixed(2)}</span>
                      ${originalPriceHTML}
                      ${shippingHTML}
                    </div>
                    ${priceChangeHTML}
                  </div>

                  ${authBadgeHTML}

                </div>

              </div>
              <!-- product details -->
      `;

      handleFavoriteClick(productElement, doc.id, productData);

      productsContainer.appendChild(productElement);
    });
  
  
};

function offerStatusLabel(offer) {
    if (offer.status === "accepted") return "Offer accepted! The seller has 24 hours to complete the sale.";
    if (offer.status === "rejected") return "Offer declined.";
    if (offer.turn === "buyer") return `Seller countered with $${offer.offerAmount} — your move`;
    return `Offer pending — $${offer.offerAmount} sent to seller`;
}


export {
    getProductData
}
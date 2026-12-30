import { checkUserStatus, updateCachedUser } from '../auth/auth.js';
import { getStorage, ref, uploadString, getDownloadURL, deleteDoc, db, doc, app, getDoc, updateDoc, Timestamp } from '../api/firebase-client.js';
import { stockCount } from '../core/inventory.mjs';
import { collection, setDoc, runTransaction, query, where, getDocs } from '../api/firebase-client.js';
import { serverTimestamp } from '../api/firebase-client.js';
import { showLoader, hideLoader } from '../components/pageLoader.js';
import { ANGLE_REQUIREMENTS, getRequiredAngleCount } from '../core/angleRequirements.js';
import { colors, CATEGORY_DEFAULTS, CATEGORY_FIELDS } from '../core/listingShape.js';
import { getFileType, photoProblem, shrinkPhoto } from '../core/photoFiles.js';
import { pacificDay, pacificMidnight } from '../core/pacificTime.js';
import { estimateTakeHome, initListingSummary } from './sellerSummary.js';

// Maps this page's seller-listing categories onto the 5 categories
// angleRequirements.js actually defines angle sets for. Sneakers/Shoes both
// map to "Sneakers" (Luxury Shoes reuses that same set, see
// angleRequirements.js). Everything without a real match (Hats, Accessories,
// every Collectibles sub-type besides Trading Cards, and "Other") falls back
// to Apparel's angle set rather than leaving those categories with no photo
// guidance at all.
const ANGLE_CATEGORY_BY_NORMALIZED_CATEGORY = {
    sneakers: 'Sneakers',
    shoes: 'Sneakers',
    bags: 'Bags & Leather Goods',
    apparel: 'Apparel',
};

// Same normalization seller.js already uses everywhere else (category.value
// is gender-prefixed, e.g. "men-sneakers"). Collectibles' Trading-Cards-vs-
// other-subtype split isn't knowable yet at this point in the flow -- the
// "Type" field that captures it lives in the Details section, which now comes
// *after* the photo step -- so Collectibles falls back to Apparel here too.
function resolveAngleCategory(rawCategoryValue) {
    const normalized = (rawCategoryValue || '').trim().split('-')[1] || 'other';
    return ANGLE_CATEGORY_BY_NORMALIZED_CATEGORY[normalized] || 'Apparel';
}

// Curated suggestions for the brand typeahead. Brand itself stays free text --
// this is just a shortcut for common picks, not a restricted set of values.
const BRAND_GROUPS = [
    { label: "Streetwear", brands: ["Supreme", "Bape", "Palace", "Stüssy", "Off-White", "Fear of God", "Chrome Hearts", "Kith", "Vlone", "Essentials"] },
    { label: "Sneakers", brands: ["Nike", "Jordan", "Adidas", "New Balance", "Converse", "Vans", "Puma", "Reebok", "Asics", "Yeezy"] },
    { label: "Vintage & Heritage", brands: ["Carhartt", "Champion", "Polo Ralph Lauren", "Levi's", "The North Face", "Nautica"] },
];

// Brands this seller typed on past listings that aren't in BRAND_GROUPS, newest first.
let usedBrands = [];

const sameBrand = (a, b) => a.toLowerCase() === b.toLowerCase();

function rememberBrand(name) {
    const brand = name?.trim();
    if (!brand || BRAND_GROUPS.some(({ brands }) => brands.some((known) => sameBrand(known, brand)))) return;
    usedBrands = [brand, ...usedBrands.filter((used) => !sameBrand(used, brand))];
}

// shortcut: reads all of the seller's listings, store the brands on their profile if sellers reach thousands
async function loadUsedBrands() {
    try {
        const { docs } = await getDocs(query(collection(db, 'listings'), where('userId', '==', currentUser.userId)));
        const created = (listing) => listing.createdAt?.toMillis?.() ?? 0;
        docs.map((listingDoc) => listingDoc.data())
            .sort((a, b) => created(a) - created(b))
            .forEach((listing) => rememberBrand(listing.brand));
    } catch (error) {
        // The form still works with the usual brands
        console.error("Couldn't load your past brands:", error);
    }
}

const imageGridContainer = document.querySelector('.images-grid-container');
const imagesErrorText = document.getElementById('errorText');
const photosSubheader = document.getElementById('photosSubheader');

const videoContainer = document.getElementById('videoContainer');
const videoInput = document.getElementById('video');
const videoPreview = document.querySelector('.video-preview');
const removeVideoBtn = videoContainer.querySelector('.remove-image-btn');

const MAX_VIDEO_SIZE = 50 * 1024 * 1024; // 50MB
const MAX_VIDEO_DURATION = 30; // seconds
// video/3gpp is what some Android camcorder apps record to.
const ALLOWED_VIDEO_TYPES = ['video/mp4', 'video/quicktime', 'video/webm', 'video/3gpp'];

const productTitle = document.getElementById('title');
const listingTypeSection = document.getElementById('listingTypeSection');
const productListingType = document.getElementById('listingType');
const releaseDateSection = document.getElementById('releaseDateSection');
const productReleaseDate = document.getElementById('releaseDate');
const productCategory = document.getElementById('category');
const productDescription = document.getElementById('description');
const productQuantity = document.getElementById('quantity');
const quantityHelp = document.getElementById('quantity-help');
let loadedCount;
const productPrice = document.getElementById('price');
const productSize = document.getElementById("size");
const sizeInfo = document.getElementById("sizeInfo");
const productInfo = document.getElementById("product-info");
const productBrand = document.getElementById("brand");
const brandOptions = document.getElementById("brandOptions");
const productCondition = document.getElementById("condition");
const productColor = document.getElementById("color");

const titleCharCounter = document.getElementById('titleCharCounter');
const descriptionWordCounter = document.getElementById('descriptionWordCounter');


const packageDimensions = document.getElementById('packageDimensions');
const courierRatesModal = document.getElementById('courierRatesModal');
const savingModal = document.getElementById('savingModal');
const draftModal = document.getElementById('draftModal');

const shippingContainers = document.querySelectorAll('.shipping-btn-container');
const shippingGroupContainer = document.querySelector('.input-grid-wrapper');

const postBtn = document.getElementById('postBtn');
const draftBtn = document.getElementById('draftBtn');

const courierConfirmBtn = document.getElementById('courierConfirmBtn');
const carrierWrapper = document.querySelector('.carrier-rows-wrapper');

const courierExitBtn = document.getElementById('courierExitBtn');
const dimensionExitBtn = document.getElementById('dimensionExitBtn');

const currentUser =  await checkUserStatus();

if (!currentUser) {
    window.location.replace('/login');
};

const contactPanel = document.getElementById('seller-contact');
const contactFirst = document.getElementById('seller-first');
const contactLast = document.getElementById('seller-last');
const contactPhone = document.getElementById('seller-phone');
contactFirst.value = currentUser.firstName || '';
contactLast.value = currentUser.lastName || '';
contactPhone.value = currentUser.shipping?.phoneNumber || currentUser.phoneNumber || '';

function readSellerContact() {
    const firstName = contactFirst.value.trim();
    const lastName = contactLast.value.trim();
    const phoneNumber = contactPhone.value.replace(/[(). +\-]/g, '').replace(/^1(?=\d{10}$)/, '');
    if (!firstName || !lastName || !/^\d{10}$/.test(phoneNumber)) return null;
    return { firstName, lastName, phoneNumber };
}

let contactSaved = Boolean(readSellerContact() && currentUser.shipping?.phoneNumber);
contactPanel.hidden = contactSaved;

function contactError(message, field) {
    contactPanel.hidden = false;
    document.getElementById('seller-contact-error').textContent = message;
    field.focus();
    return false;
}

async function ensureSellerContact() {
    if (contactSaved) return true;
    const contact = readSellerContact();
    if (!contactFirst.value.trim()) return contactError('Enter your first name.', contactFirst);
    if (!contactLast.value.trim()) return contactError('Enter your last name.', contactLast);
    if (!contact) return contactError('Enter a 10-digit phone number.', contactPhone);
    try {
        await updateDoc(doc(db, 'userProfiles', currentUser.userId), {
            ...contact, 'shipping.phoneNumber': contact.phoneNumber, lastUpdated: new Date()
        });
    } catch {
        return contactError('Could not save your contact details. Please try again.', contactFirst);
    }
    const shipping = { ...currentUser.shipping, phoneNumber: contact.phoneNumber };
    Object.assign(currentUser, contact, { shipping });
    updateCachedUser({ ...contact, shipping });
    contactSaved = true;
    contactPanel.hidden = true;
    return true;
}

// Release-type listings (StockX-style calendar drops) are an admin-only
// tool -- regular sellers never see the option. This is UI-only, same as
// every other client-direct-to-Firestore write in this file (userId,
// status, etc. are equally spoofable today) -- there's no Firestore rule
// or server route checked in this repo to enforce it, so a non-admin could
// still set listingType:"release" via devtools. Flagging rather than fixing
// here since it'd require a Firestore Security Rules change outside this repo.
if (currentUser.isAdmin) {
    listingTypeSection.style.display = '';
}

productListingType?.addEventListener('change', () => {
    releaseDateSection.style.display = productListingType.value === 'release' ? '' : 'none';
});

// Presence of ?listingId= is what turns this page from "create" into "edit" --
// same form, same submit handlers, just pointed at an existing document.
const editListingId = new URLSearchParams(window.location.search).get('listingId');
const isEditing = Boolean(editListingId);

// Presence of ?authRequestId= is the hand-off from an approved authentication
// result's "List item for sale" button -- pre-fills a *new* listing from the
// auth intake data, it doesn't touch the authenticationRequests doc itself.
const authRequestId = new URLSearchParams(window.location.search).get('authRequestId');

const storage = getStorage(app, 'gs://ecom-website-94d87');

const PLACEHOLDER_DESTINATION = {
    line_1: "1 Main St",
    city:    "Kansas City",    // geographically central US
    state:   "MO",
    postal_code:     "64101",
    country_alpha2: "US"
};
// ShipStation's /shipments/getrates response has no delivery-time field at
// all (just serviceName/serviceCode/shipmentCost/otherCost) -- these are each
// carrier's own published transit-time range, keyed by serviceCode since
// serviceName carries trademark symbols (e.g. "UPS® Ground") and isn't a
// stable match key. Only covers the three carriers services.js's
// requiresFundedAccount filter actually surfaces (Stamps.com/USPS, UPS,
// FedEx) -- anything else (e.g. international/freight services) falls back
// to DEFAULT_DELIVERY_ESTIMATE below rather than guessing.
const DEFAULT_DELIVERY_ESTIMATE = "3-5 business days";
const SERVICE_DELIVERY_ESTIMATES = {
    // USPS (Stamps.com)
    usps_priority_mail_express: "1-2 business days",
    usps_priority_mail: "1-3 business days",
    usps_first_class_mail: "2-5 business days",
    usps_parcel_select: "2-8 business days",
    usps_media_mail: "2-8 business days",
    // UPS
    ups_next_day_air_early_am: "1 business day",
    ups_next_day_air: "1 business day",
    ups_next_day_air_saver: "1 business day",
    ups_2nd_day_air_am: "2 business days",
    ups_2nd_day_air: "2 business days",
    ups_3_day_select: "3 business days",
    ups_ground: "1-5 business days",
    // FedEx
    fedex_first_overnight: "1 business day",
    fedex_priority_overnight: "1 business day",
    fedex_standard_overnight: "1 business day",
    fedex_2day_am: "2 business days",
    fedex_2day: "2 business days",
    fedex_express_saver: "3 business days",
    fedex_ground: "1-5 business days",
    fedex_home_delivery: "1-5 business days"
};

function getDeliveryEstimate(serviceCode) {
    return SERVICE_DELIVERY_ESTIMATES[serviceCode] || DEFAULT_DELIVERY_ESTIMATE;
}
let listing = {
    listingPrice: 0,
    userId: currentUser.userId,
    productName: '',
    images: [],
    status: '',
    listingId: '',
    shipping: '',
    description: ''

};

// Set from the existing doc when editing so collectListingInfo() can tell
// whether the seller actually changed the price (see price-drop logic there).
let previousListingPrice = null;
let previousReleaseDay = '';

// The category an edited listing was loaded with, so changing it drops the old style code.
let savedCategory = null;

// Set by populateFormFromAuthRequest() when the auth intake category was
// gendered (Sneakers/Shoes/Apparel) and so couldn't be auto-selected -- the
// productCategory 'change' listener below applies it once the seller picks
// a category and the matching size options exist to select from.
let pendingAuthSize = null;

// Set by the package form submit handler right before it
// requests rates. courierConfirmBtn (setCourierListeners) needs the same
// parcel later to persist onto listing.shipping -- ShipStation's label
// purchase needs these dimensions again to re-book the exact rate the seller
// picked here, and nothing else in this file keeps them around that long.
let selectedParcel = null;

// The prepaid carrier, price and package last picked for this listing. Kept apart
// from listing.shipping so a failed save as "Ship it yourself" doesn't lose it.
let savedShipping = '';

// Set by the Change button, so an edited prepaid listing asks for a carrier again.
let changeShipping = false;

// Listing docs (seller.js) only ever save brand/condition/size/description,
// so those are the only auth intake fields worth mapping across. Auth
// condition values (from authenticator/templates/*-form.html) don't line up
// 1:1 with the listing form's options -- only remap the ones that do.
const CONDITION_FROM_AUTH = {
    'new': 'new',
    'new-no-box': 'new',
    'like-new': 'like new',
    'good': 'good',
    'fair': 'fair',
    'worn': 'poor'
};



initFormListeners();
wordCounter();
populateColorOptions();
initBrandCombobox();
// Popovers open mid-screen by default, so place this one just above its label
quantityHelp.addEventListener('beforetoggle', () => {
    const row = document.querySelector('.label-with-note').getBoundingClientRect();
    quantityHelp.style.left = `${row.left + window.scrollX}px`;
    quantityHelp.style.top = `${row.top + window.scrollY - 6}px`;
});
// Mouse only: on a touchscreen the tap already opens it. The short wait lets the mouse reach the note.
let noteTimer;
[document.querySelector('.note-btn'), quantityHelp].forEach((element) => {
    element.addEventListener('pointerenter', (e) => {
        if (e.pointerType !== 'mouse') return;
        clearTimeout(noteTimer);
        quantityHelp.togglePopover(true);
    });
    element.addEventListener('pointerleave', (e) => {
        if (e.pointerType === 'mouse') noteTimer = setTimeout(() => quantityHelp.togglePopover(false), 200);
    });
});
// Not awaited: the form shouldn't wait for it
loadUsedBrands();
syncSelectedShippingContainer();

if (isEditing) {
    postBtn.textContent = 'Update';
    const headerTitle = document.querySelector('.header-title');
    if (headerTitle) headerTitle.textContent = 'Edit listing';

    await loadListingForEdit(editListingId);
} else if (authRequestId) {
    await prefillFromAuthRequest(authRequestId);
}

// Register once so reopening a dialog cannot trigger duplicate uploads.
setDimensionsListeners();
setCourierListeners();

postBtn.addEventListener('click', async () => {
    // Step 1: Validate basic information
    if (!validationInformation()) return;

    // Step 2: Get shipping type
    const shippingTypeRadio = document.querySelector('input[name="shipping-method"]:checked');

    if (!shippingTypeRadio) {
        alert("Shipping must be selected");
        return;
    };

    const shippingType = shippingTypeRadio.value;

    postBtn.disabled = true;
    try {
        if (!await ensureSellerContact()) return;
    } finally {
        postBtn.disabled = false;
    }

    // Step 3: Handle prepaid shipping
    if (shippingType === "prepaid" && !keepsSavedShipping()) {
        showDimensionsModal();
        return;
    } else {
        listing.shipping = shippingType === "prepaid" ? savedShipping : '';
        collectListingInfo();
        await uploadListing();

    }
});

draftBtn.addEventListener('click', async () => {
    if (!validationInformation()) return;

    // With no carrier yet, a draft remembers which option was chosen. Posting overwrites it.
    const shippingChoice = document.querySelector('input[name="shipping-method"]:checked').value;
    listing.shipping = shippingChoice === 'prepaid' && savedShippingFits() ? savedShipping : shippingChoice;
    collectListingInfo('draft');
    await saveDraft();
});

document.getElementById('changeShippingBtn').addEventListener('click', () => {
    changeShipping = true;
    showKeptShipping();
    // The button just hid itself
    document.getElementById('prepaid').focus();
});
productCategory.addEventListener('change', showKeptShipping);

carrierWrapper.addEventListener('click', (e) => {
    if (e.target.closest('.carrier-retry')) fetchShippingRates(selectedParcel);
})

// The address link opens a new tab so the unsaved listing stays put. Look again
// when the seller comes back.
document.addEventListener('visibilitychange', () => {
    const waitingForAddress = courierRatesModal.open && document.getElementById('addShipFromLink');
    if (!document.hidden && waitingForAddress) fetchShippingRates(selectedParcel);
});

shippingContainers.forEach(container => {
    container.addEventListener('click', () => {
        // Clicking the box anywhere (not just the label/radio dot) should
        // actually select the radio -- otherwise the box can visually look
        // selected while the checked radio (what postBtn reads) disagrees.
        const radio = container.querySelector('input[type="radio"]');
        radio.checked = true;

        removeError('shipping');

        // remove selected from all first
        shippingContainers.forEach(c => c.classList.remove('selected'));
        // add to clicked one
        container.classList.add('selected');
    });
});

imageGridContainer.addEventListener('click', (e) => {
    // input.click() below dispatches a click on the (hidden) file input that
    // bubbles back up here -- ignore it so the picker isn't opened twice.
    if (e.target.matches('input[type="file"]')) return;

    if (e.target.closest('.photo-placeholder')) {
        showImagesError('Pick a category first to add photos.');
        productCategory.focus();
        return;
    }

    const imageContainer = e.target.closest('.image-container');
    if (!imageContainer) { return null;}

    if (imageContainer === videoContainer) {
        if (e.target.closest('.remove-image-btn')) {
            e.stopPropagation();
            handleImageRemove(videoInput, videoPreview, removeVideoBtn);
            return;
        }
        handleVideoUpload(videoInput, videoPreview, removeVideoBtn);
        return;
    }

        const imageInput = imageContainer.querySelector('input');
        const imagePreview = imageContainer.querySelector('.image-preview');
        const removeImageBtn = imageContainer.querySelector('.remove-image-btn');

        if (e.target.closest('.remove-image-btn')) {
            e.stopPropagation();
            handleImageRemove(imageInput, imagePreview, removeImageBtn);
            return;
        }

        // Any container can be clicked to open the picker -- selected files
        // fill whichever containers are still empty, not just this one.
        handleImageUpload(imageInput);

})

let draggedBox = null;

imageGridContainer.addEventListener('dragstart', (e) => {
    const imageContainer = e.target.closest('.image-container');
    if (!imageContainer) return;

    // Only filled photo slots are draggable -- handleImageUpload/handleImageRemove
    // are what flip container.draggable, this is just the guard for stale state.
    const emptyContainers = getEmptyImageContainers();
    if (imageContainer === videoContainer || emptyContainers.includes(imageContainer)) {
        return;
    }

    draggedBox = imageContainer;
})

imageGridContainer.addEventListener('dragover', (e) => {
    e.preventDefault(); // required for the element to accept a drop

    const imageContainer = e.target.closest('.image-container');
    if (!imageContainer || imageContainer === videoContainer || imageContainer === draggedBox) return;

    imageContainer.classList.add('drag-over');
})

imageGridContainer.addEventListener('dragleave', (e) => {
    const imageContainer = e.target.closest('.image-container');
    if (imageContainer) imageContainer.classList.remove('drag-over');
})

imageGridContainer.addEventListener('drop', (e) => {
    e.preventDefault();

    const targetContainer = e.target.closest('.image-container');
    targetContainer?.classList.remove('drag-over');

    if (!draggedBox || !targetContainer || targetContainer === videoContainer || targetContainer === draggedBox || targetContainer.getAttribute('aria-busy') === 'true') {
        draggedBox = null;
        return;
    }

    swapImageContainers(draggedBox, targetContainer);
    draggedBox = null;
})

imageGridContainer.addEventListener('dragend', () => {
    document.querySelectorAll('.images-grid-container .image-container.drag-over')
        .forEach(c => c.classList.remove('drag-over'));
    draggedBox = null;
})



productCategory.addEventListener("change", () => {
    if (!productCategory.value) return;
    getCategoryFields(productCategory.value.trim());
    renderImageSlots(resolveAngleCategory(productCategory.value));
})

productCategory.addEventListener("change", () => {
    if (!pendingAuthSize) return;
    // Runs after the listener above, so renderSizeOptions() has already
    // populated productSize's options by the time trySelectSize checks them.
    trySelectSize(pendingAuthSize);
    pendingAuthSize = null;
})

// Pressing Back can restore the category without a change event, which would
// leave out its sizes, style code and photo boxes.
if (productCategory.value && !productSize.options.length) productCategory.dispatchEvent(new Event('change'));

// Last, so a panel error can't stop List it or Save draft from being wired. After
// this the panel repaints only on input/change/click and photo src changes.
initListingSummary(readListingDraft, imageGridContainer, currentUser?.idToken);







  
function initFormListeners() {
    productTitle.addEventListener('input', () => {
        removeError('title');
    });
    productCategory.addEventListener('input', () => {
        removeError('category');
    });
    productDescription.addEventListener('input', () => {
        removeError('description');
    });
    productPrice.addEventListener('input', () => {
        removeError('price');
    });

    charCounter();

}

function charCounter() {
    const charLimit = 80;
    let current = 0;

    productTitle.addEventListener('input', (e) => {
        const currentLetterCount = e.target.value.length;
        current = currentLetterCount;
        titleCharCounter.textContent = `${current}/80`;
        if (current >= charLimit) {
            // Show error
            showError('title', 'Title must be less than 80 characters')
            return;
        }
        
    })

}

function wordCounter() {
    const limit = 100;
    let current = 0;

    productDescription.addEventListener('input', (e) => {
        const currentWordCount = e.target.value.trim();
        const words = currentWordCount.split(' ');

        if (words[0] === '') {
            words.length = 0;
        }

        current = words.length;

        descriptionWordCounter.textContent = `${current}/100`;

        if (current > limit) {
            showError('description', 'Description must be 100 words or less!');
            return;
        }
    })
};


function setCourierListeners() {
    const courierBackBtn = document.getElementById('courierBackBtn');
    courierExitBtn.addEventListener('click', () => courierRatesModal.close());
    carrierWrapper.addEventListener('change', () => {
        courierConfirmBtn.disabled = false;
    });

    courierConfirmBtn.addEventListener('click', async () => {
        const selectedRate = document.querySelector('input[name="carrier-price"]:checked');

        if (!selectedRate) return;

        courierRatesModal.close();

        listing.shipping = {
            carrierCode: selectedRate.dataset.carrierCode,
            serviceCode: selectedRate.dataset.serviceCode,
            service_name: selectedRate.dataset.serviceName,
            estimateRate: parseFloat(selectedRate.value),
            // ShipStation's label-purchase call re-books by passing
            // carrierCode + serviceCode directly -- there's no separate
            // rate reservation id -- see selectedParcel.
            parcel: selectedParcel
        };
        savedShipping = listing.shipping;
        changeShipping = false;
        showKeptShipping();

        collectListingInfo();
        await uploadListing();

    })

    courierBackBtn.addEventListener('click', () => {
        courierRatesModal.close();
        packageDimensions.showModal();
    })
}

function setDimensionsListeners() {
    dimensionExitBtn.addEventListener('click', () => packageDimensions.close());
    document.getElementById('packageForm').addEventListener('submit', (event) => {
        event.preventDefault();
        // Same slug-parsing as collectListingInfo() -- productCategory.value
        // is gender-prefixed ("unisex-collectibles"), the bare category is
        // what CATEGORY_DEFAULTS and the packageCode check below key off of.
        const category = productCategory.value.trim().split('-')[1] || 'other';

        const parcel = {
            "length": document.getElementById('length').value,
            "width": document.getElementById('width').value,
            "height": document.getElementById('height').value,
            "weight": document.getElementById('weight').value,
            "category": category
        }

        selectedParcel = parcel;

        packageDimensions.close();
        courierRatesModal.showModal();
        fetchShippingRates(parcel);
    });
}

function setDefaultDimensions(category) {
        const defaults = CATEGORY_DEFAULTS[category] ?? CATEGORY_DEFAULTS['other'];

        document.getElementById('length').value = defaults.length;
        document.getElementById('width').value = defaults.width;
        document.getElementById('height').value = defaults.height;
        document.getElementById('weight').value = defaults.weight;

}

function populateColorOptions() {
    colors.forEach(({ name, value }) => {
        const opt = document.createElement("option");
        opt.value = value;
        opt.textContent = name;
        productColor.appendChild(opt);
    });
}

function initBrandCombobox() {
    const renderBrandOptions = (query) => {
        const typed = query.trim();
        const search = typed.toLowerCase();
        const groups = [{ label: "Brands you've used", brands: usedBrands }, ...BRAND_GROUPS];
        brandOptions.innerHTML = "";

        groups.forEach(({ label, brands }) => {
            const matches = brands.filter((brand) => brand.toLowerCase().includes(search));
            if (!matches.length) return;

            const groupLabel = document.createElement("li");
            groupLabel.className = "brand-group-label";
            groupLabel.textContent = label;
            brandOptions.appendChild(groupLabel);

            matches.forEach((brand) => {
                const item = document.createElement("li");
                item.setAttribute("role", "option");
                item.dataset.brand = brand;
                item.textContent = brand;
                brandOptions.appendChild(item);
            });
        });

        if (!typed || groups.some(({ brands }) => brands.some((brand) => sameBrand(brand, typed)))) return;

        const addItem = document.createElement("li");
        addItem.className = "add-option";
        addItem.setAttribute("role", "option");
        addItem.dataset.brand = typed;
        addItem.textContent = `Add “${typed}”`;
        brandOptions.appendChild(addItem);
    };

    const openBrandOptions = (query) => {
        renderBrandOptions(query);
        brandOptions.classList.add("show");
        productBrand.setAttribute("aria-expanded", "true");
    };

    const closeBrandOptions = () => {
        brandOptions.classList.remove("show");
        productBrand.setAttribute("aria-expanded", "false");
    };

    productBrand.addEventListener("focus", () => openBrandOptions(productBrand.value));
    productBrand.addEventListener("click", () => openBrandOptions(productBrand.value));
    productBrand.addEventListener("input", () => {
        openBrandOptions(productBrand.value);
        removeError("brand");
    });

    brandOptions.addEventListener("click", (e) => {
        const item = e.target.closest("li[role='option']");
        if (!item) return;

        productBrand.value = item.dataset.brand;
        removeError("brand");

        // Focusing opens the list, so close it after
        productBrand.focus();
        closeBrandOptions();
    });

    productBrand.addEventListener("keydown", (e) => {
        if (e.key === "Escape") closeBrandOptions();
    });

    document.addEventListener("click", (e) => {
        if (!e.target.closest(".brand-combobox")) closeBrandOptions();
    });
}

async function loadListingForEdit(listingId) {
    try {
        const snap = await getDoc(doc(db, 'listings', listingId));

        if (!snap.exists()) {
            alert('Listing not found.');
            window.location.href = '/profile';
            return;
        }

        const existing = { id: snap.id, ...snap.data() };

        if (existing.userId !== currentUser.userId) {
            alert('You do not have permission to edit this listing.');
            window.location.href = '/profile';
            return;
        }

        // Carry these over directly rather than through collectListingInfo()
        // so an edit updates the existing document instead of minting a new
        // one, and doesn't clobber the original creation date.
        listing.listingId = existing.id;
        listing.createdAt = existing.createdAt;
        listing.status = existing.status;
        savedShipping = existing.shipping === 'own-shipping' ? '' : existing.shipping || '';
        if (existing.authenticated) {
            listing.authenticated = true;
            listing.authRequestId = existing.authRequestId;
        }
        previousListingPrice = existing.listingPrice ?? null;
        savedCategory = existing.category;

        populateFormForEdit(existing);
    } catch (error) {
        console.error('Error loading listing for edit:', error);
        alert('Something went wrong loading this listing.');
    }
}

function populateFormForEdit(existing) {
    productTitle.value = existing.productName || '';
    titleCharCounter.textContent = `${productTitle.value.length}/80`;

    const categoryValue = (existing.categoryMeta && existing.categoryMeta !== 'other')
        ? `${existing.categoryMeta}-${existing.category}`
        : 'other';
    productCategory.value = categoryValue;
    getCategoryFields(categoryValue);
    // Must run before this function's populateExistingImages() call below --
    // the angle grid has to exist before there's anywhere to put the
    // existing photos.
    renderImageSlots(resolveAngleCategory(categoryValue), existing.images?.length);
    if (existing.size) productSize.value = existing.size;
    const styleCodeInput = document.getElementById('sku');
    if (styleCodeInput) styleCodeInput.value = existing.styleCode || '';

    productBrand.value = existing.brand || '';
    productColor.value = existing.color || '';
    productCondition.value = existing.condition || '';
    loadedCount = stockCount(existing);
    productQuantity.value = loadedCount;
    productQuantity.min = '0';
    if (!loadedCount) {
        document.querySelector('label[for="quantity"]').textContent = 'How many do you have now?';
        quantityHelp.textContent = 'Leave it at 0 to keep this listing unavailable.';
    }
    productPrice.value = existing.listingPrice ?? '';

    productDescription.value = existing.description || '';
    const words = productDescription.value.trim() ? productDescription.value.trim().split(/\s+/) : [];
    descriptionWordCounter.textContent = `${words.length}/100`;

    if (currentUser.isAdmin && existing.listingType === 'release' && existing.releaseDate) {
        productListingType.value = 'release';
        releaseDateSection.style.display = '';
        previousReleaseDay = pacificDay(existing.releaseDate.toDate());
        productReleaseDate.value = previousReleaseDay;
    }

    restoreShippingSelection(existing.shipping);
    populateExistingImages(existing.images || []);
    if (existing.video) populateExistingVideo(existing.video);
}

async function prefillFromAuthRequest(requestId) {
    try {
        const snap = await getDoc(doc(db, 'authenticationRequests', requestId));

        if (!snap.exists()) {
            alert('Authentication request not found.');
            return;
        }

        const authData = snap.data();

        if (authData.userId !== currentUser.userId) {
            alert('You do not have permission to list this item.');
            return;
        }

        if (authData.status !== 'approved') {
            alert('This item has not passed authentication yet.');
            return;
        }

        // Marks the resulting listing as authenticated so product.js /
        // global.js can show the auth badge -- authRequestId kept for
        // traceability back to the approved request.
        listing.authenticated = true;
        listing.authRequestId = requestId;

        populateFormFromAuthRequest(authData);
    } catch (error) {
        console.error('Error loading authentication request:', error);
        alert('Something went wrong loading your authenticated item.');
    }
}

function populateFormFromAuthRequest(authData) {
    const details = authData.productDetails?.details || {};
    const authCategory = authData.productDetails?.category;

    productBrand.value = details.Brand || '';

    const conditionKey = (details.Condition || '').toLowerCase();
    if (CONDITION_FROM_AUTH[conditionKey]) {
        productCondition.value = CONDITION_FROM_AUTH[conditionKey];
    }

    if (details.Color) {
        const matchedColor = colors.find(c => c.name.toLowerCase() === details.Color.toLowerCase());
        if (matchedColor) productColor.value = matchedColor.value;
    }

    const title = [details.Brand, details.Model || details['Item Type'] || details['Card Name']]
        .filter(Boolean)
        .join(' ')
        .slice(0, 80);
    if (title) {
        productTitle.value = title;
        titleCharCounter.textContent = `${title.length}/80`;
    }

    if (details['Additional Details']) {
        productDescription.value = details['Additional Details'];
        const words = productDescription.value.trim().split(/\s+/).filter(Boolean);
        descriptionWordCounter.textContent = `${words.length}/100`;
    }

    // "Accessories" is the one auth category that maps to a seller category
    // without needing a gender. Sneakers/Shoes/Apparel split into men-/women-
    // options that the auth intake form never captured, so those are left
    // for the seller to pick by hand -- the size gets applied once they do
    // (see the productCategory 'change' listener using pendingAuthSize).
    if (authCategory === 'Accessories') {
        productCategory.value = 'unisex-accessories';
        getCategoryFields(productCategory.value);
        if (details.Size) trySelectSize(details.Size);
    } else if (details.Size) {
        pendingAuthSize = details.Size;
    }

    // Renders off authCategory directly, not through resolveAngleCategory --
    // authCategory is already one of angleRequirements.js's own keys (it's
    // the category the buyer's authentication request was actually
    // submitted under), and for Sneakers/Shoes/Apparel the seller category
    // dropdown above is deliberately left unset until the seller picks by
    // hand, so there'd be nothing for resolveAngleCategory to read yet.
    if (authCategory) renderImageSlots(authCategory, authData.images?.length);

    populateExistingImages(authData.images || []);
}

function trySelectSize(size) {
    const hasOption = [...productSize.options].some(opt => opt.value === String(size));
    if (hasOption) productSize.value = String(size);
}

function restoreShippingSelection(shipping) {
    // Only the prepaid path stores a shipping object; a posted own-shipping
    // listing has ''. `courier` is what listings from before ShipStation have.
    const isPrepaid = Boolean(shipping === 'prepaid' || shipping?.carrierCode || shipping?.courier);
    // Older drafts didn't record the choice, so the seller has to pick again.
    const unknown = listing.status === 'draft' && !shipping;
    document.getElementById('prepaid').checked = isPrepaid;
    document.getElementById('yourShip').checked = !isPrepaid && !unknown;
    syncSelectedShippingContainer();
    showKeptShipping();
}

// Editing keeps the carrier and price the seller already picked. A different
// kind of item needs a different package, so that asks again.
function keepsSavedShipping() {
    return isEditing && savedShippingFits();
}

function savedShippingFits() {
    const { carrierCode, serviceCode, parcel } = savedShipping || {};
    return Boolean(!changeShipping && carrierCode && serviceCode && parcel)
        && parcel.category === (productCategory.value.trim().split('-')[1] || 'other');
}

function showKeptShipping() {
    const note = document.getElementById('keptShipping');
    const kept = keepsSavedShipping();
    note.hidden = !(isEditing && savedShipping);
    note.querySelector('button').hidden = !kept;
    note.querySelector('span').textContent = kept
        ? `Keeping ${savedShipping.service_name}, $${Number(savedShipping.estimateRate).toFixed(2)}.`
        : "You'll pick a carrier when you press Update.";
}

// Applies the `.selected` highlight to whichever shipping box's radio is
// actually checked -- keeps the visual state and the value postBtn reads
// in agreement, both on initial page load and after restoreShippingSelection.
function syncSelectedShippingContainer() {
    const checkedRadio = document.querySelector('input[name="shipping-method"]:checked');

    shippingContainers.forEach(c => c.classList.remove('selected'));
    checkedRadio?.closest('.shipping-btn-container')?.classList.add('selected');
}

function populateExistingImages(images) {
    const containers = [...document.querySelectorAll('.images-grid-container .image-container')]
        .filter(c => c !== videoContainer);
    const sorted = [...images].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

    sorted.forEach((img, i) => {
        const container = containers[i];
        if (!container || !img?.url) return;

        const preview = container.querySelector('.image-preview');
        const removeBtn = container.querySelector('.remove-image-btn');

        preview.src = img.url;
        // Marks this preview as an already-uploaded Storage file, not a
        // freshly-picked one -- see collectImageData/uploadImagesToFirebase.
        preview.dataset.storagePath = img.path || '';
        preview.style.display = 'block';
        removeBtn.style.display = 'block';
        container.draggable = true;
    });
}

function populateExistingVideo(video) {
    if (!video?.url) return;

    videoPreview.src = video.url;
    videoPreview.dataset.storagePath = video.path || '';
    videoPreview.style.display = 'block';
    removeVideoBtn.style.display = 'block';
}

function getCategoryFields(category) {
    if (!category) return;
    renderSizeOptions(categoryFieldsKey(category));
}

// Some categories have their own entry ("men-sneakers"), the rest share one ("apparel").
function categoryFieldsKey(category) {
    return CATEGORY_FIELDS[category] ? category : category.split("-")[1];
}

function renderSizeOptions(category) {
    const fields = CATEGORY_FIELDS[category].fields;
    const sizeLabel = document.querySelector('label[for="size"]');
    const styleCodeBox = document.getElementById('sku')?.closest('.input-container');
    if (styleCodeBox) styleCodeBox.style.display = fields.some(field => field.name === 'sku') ? '' : 'none';
    if (fields.length === 0) {
        sizeInfo.style.display = "none";

    } else {
        sizeInfo.style.display = 'block';
        if (sizeLabel) sizeLabel.textContent = CATEGORY_FIELDS[category].sizeLabel || "Size";
        productSize.innerHTML = "";
        fields.forEach(field => {  
            if (field.type === "dropdown") {
                const options = field.options;
                options.forEach(option => {
                    const opt = document.createElement("option");
                    opt.value = option;
                    opt.textContent = option;

                    productSize.appendChild(opt)
                });
            } else if (field.type === "text") {
                const productSku = document.getElementById("sku");
                if (productSku) return;
                const skuInput = ` 
                    <label for="sku">Style code <span class="optional-label">(optional)</span></label>
                    <input type="text" id="${field.name}" class="input-width-full input-bordered" name="${field.name}" maxlength="40" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Example: DD1391-100" aria-describedby="skuHint" />
                    <p class="field-hint" id="skuHint">Find it on the size tag or the box label.</p>
                `;
                const inputContainer = document.createElement("div");
                inputContainer.classList.add("input-container");
                inputContainer.innerHTML = skuInput;
                
                productInfo.appendChild(inputContainer);
            }
        });
    };
}


// Help functions
function showError(elementId, errorMessage) {
    const id = document.getElementById(elementId);
    const errorId = document.getElementById(`error-${elementId}`);
    errorId.textContent = `${errorMessage}`;
    id.scrollIntoView({ behavior: 'smooth'});
    id.classList.add('error');
};

function removeError(elementId) {
    const id = document.getElementById(elementId);
    const errorId = document.getElementById(`error-${elementId}`);
    errorId.textContent = '';
    id.classList.remove('error');
}

function renderCarrierSkeletons(count = 3) {
    courierConfirmBtn.hidden = false;
    courierConfirmBtn.disabled = true;
    carrierWrapper.setAttribute('aria-busy', 'true');
    carrierWrapper.innerHTML = Array(count).fill(`
        <div class="carrier-row carrier-row-skeleton" aria-hidden="true">
            <span class="skeleton"></span>
            <div>
                <span class="skeleton skeleton-line medium"></span>
                <span class="skeleton skeleton-line short"></span>
            </div>
            <span class="skeleton skeleton-line"></span>
        </div>
    `).join('');
}

// Shown in place of the rates when there are none to pick, so there is nothing to
// confirm either.
function showCarrierNotice(title, message, actions = '') {
    courierConfirmBtn.hidden = true;
    carrierWrapper.innerHTML = `
        <div class="carrier-notice">
            <strong>${title}</strong>
            <p>${message}</p>
            ${actions}
        </div>
    `;
}

function displayShippingCouriers(couriersArray) {
    if (couriersArray.length === 0) {
        showCarrierNotice('No rates for this package', 'Go back and check the size and weight.');
        return;
    }

    carrierWrapper.replaceChildren();
    for (const rate of couriersArray) {
        const totalCharge = (rate.shipmentCost + rate.otherCost).toFixed(2);
        const row = document.createElement('label');
        row.className = 'carrier-row';

        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'carrier-price';
        radio.value = totalCharge;
        radio.dataset.carrierCode = rate.carrierCode;
        radio.dataset.serviceCode = rate.serviceCode;
        radio.dataset.serviceName = rate.serviceName;

        const title = document.createElement('span');
        title.textContent = rate.serviceName;
        const estimate = document.createElement('small');
        estimate.textContent = getDeliveryEstimate(rate.serviceCode).replace('-', '–');
        title.append(estimate);
        const price = document.createElement('strong');
        price.textContent = '$' + totalCharge;
        row.append(radio, title, price);
        carrierWrapper.append(row);
    }
}

function showDimensionsModal() {
    // productCategory.value is gender-prefixed ("unisex-collectibles",
    // "men-sneakers", etc.) for every option except "other" -- same
    // normalization as getCategoryFields() above, needed here too so the
    // lookup below hits the real per-category defaults instead of always
    // falling back to CATEGORY_DEFAULTS['other'].
    const rawCategory = productCategory.value;
    const category = CATEGORY_DEFAULTS[rawCategory] ? rawCategory : rawCategory.split("-")[1];

    setDefaultDimensions(category);

    packageDimensions.showModal();
}

// Dismissing the dialog would leave the form active during an in-flight upload.
savingModal.addEventListener('cancel', event => event.preventDefault());

const successModal = document.getElementById('successModal');
const successImage = document.getElementById('productImage');
successImage.addEventListener('error', () => { successImage.hidden = true; });

document.getElementById('listingAnotherItem').addEventListener('click', () => {
    successModal.close();
    if (isEditing || authRequestId) {
        // A new item must not inherit the previous listing or authentication ID.
        window.location.assign(window.location.pathname);
        return;
    }
    resetForm();
    window.scrollTo({ top: 0, behavior: 'smooth' });
});

function showSuccessMessage() {
    document.getElementById('successHeading').textContent = isEditing
        ? 'Listing updated!' : 'Item listed successfully!';
    document.getElementById('successMessage').textContent = isEditing
        ? 'Your changes are now live on Hexxo.' : 'Your listing is now live on Hexxo.';

    const photo = listing.images.find(image => image.isPrimary) || listing.images[0];
    successImage.hidden = !photo?.url;
    if (photo?.url) successImage.src = photo.url;

    document.getElementById('modalProductName').textContent = listing.productName;
    document.getElementById('modalProductPrice').textContent = listing.listingPrice.toLocaleString('en-US', {
        style: 'currency', currency: 'USD'
    });
    document.getElementById('modalProductMeta').textContent = listing.shipping?.service_name || 'Ship it yourself';
    document.getElementById('viewListingBtn').href = '/shop/product.html?id=' + encodeURIComponent(listing.listingId);
    successModal.showModal();
}

let draftDismissTimer;
function showDraftSavedModal() {
    clearTimeout(draftDismissTimer);
    draftModal.showModal();
    draftDismissTimer = setTimeout(() => draftModal.close(), 4000);
}

function resetForm() {
    productTitle.value = '';
    productCategory.value = '';
    productDescription.value = '';
    productQuantity.value = '1';
    productPrice.value = '';
    productBrand.value = '';
    productCondition.value = '';
    productColor.value = '';
    if (productSize) productSize.value = '';
    const styleCodeInput = document.getElementById('sku');
    if (styleCodeInput) styleCodeInput.value = '';


    const images = document.querySelectorAll('.image-preview');
    images.forEach(image => {
        image.src = '';
        delete image.dataset.storagePath;
        image.style.display = 'none';
    });

    const removeButtons = document.querySelectorAll('.remove-image-btn');
    removeButtons.forEach(button => {
        button.style.display = 'none';
    });

    videoPreview.src = '';
    videoPreview.style.display = 'none';

    // Uncheck shipping selection so postBtn's validation forces a fresh pick.
    document.querySelectorAll('input[name="shipping-method"]').forEach(radio => radio.checked = false);
    shippingContainers.forEach(c => c.classList.remove('selected'));

    // listing.listingId carries over from the just-created doc -- without
    // resetting it, uploadListing()'s `listing.listingId || newId` reuses
    // that id and overwrites the listing just posted instead of creating
    // a new one.
    listing = {
        listingPrice: 0,
        userId: currentUser.userId,
        productName: '',
        images: [],
        status: '',
        listingId: '',
        shipping: '',
        description: ''
    };
    previousListingPrice = null;
    savedShipping = '';
};


function validationInformation() {
    if (!productQuantity.reportValidity() || !Number.isSafeInteger(productQuantity.valueAsNumber)) {
        productQuantity.focus();
        return false;
    }
    if(!validateImages()) return false;
    if(!validateProductInfo()) return false;
    return true;
}

function validateProductInfo() {
    const productShipping = document.querySelector('input[name="shipping-method"]:checked')?.value.trim();
    const title = productTitle.value.trim() !== '';
    const category = productCategory.value.trim() !== '';
    const description = productDescription.value.trim() !== '';
    const price = productPrice.value.trim() !== '';
    const shipping = !!productShipping;
    const brand = productBrand.value.trim() !== '';
    const condition = productCondition.value.trim() !== '';

    let isValid = true;

    if (!title) { 
        // alert("Add a title to continue");
        showError('title', "Please enter a title to continue");
        isValid = false;
        return;
    };
    if (!category) {
        showError('category', "Please enter a category to continue");
        isValid = false;
        return;
    };
    const releaseError = releaseDateError();
    if (releaseError) {
        showError('releaseDate', releaseError);
        isValid = false;
        return;
    }
    if (!brand) {
        showError('brand', "Please enter a brand");
        isValid = false;
        return;
    };
    if (!condition) {
        showError("condition", "Please enter a condition to continue");
        isValid = false;
        return;
    };
    if (!description) { 
        showError('description', "Add a short description");
        isValid = false;
        return;
    };
    if (!price) { 
        showError('price', "Please enter a price to continue");
        isValid = false;
        return;
    };
    if (!shipping) { 
        showError('shipping', "Please select your choice of shipping");
        isValid = false;
        return;
    }
    return isValid;
    

    


}

// The category's full angle set (ANGLE_REQUIREMENTS) is advisory here, not a
// submission gate -- a listing only truly needs the angle photos on file once
// it's actually going through authentication (the standalone
// authenticate.html flow still enforces the full set for that). At listing
// time this only checks that at least one photo was uploaded at all;
// renderImageSlots()'s subheader is what nudges the seller toward the
// category's recommended angles for a smoother authentication later.
function validateImages() {
    if (photosLoading()) {
        showImagesError(PHOTOS_LOADING);
        return false;
    }

    const images = document.querySelectorAll('.image-preview');

    const uploadedCount = [...images].filter(image => {
        const imageSrc = image.getAttribute('src');
        return imageSrc !== '' && imageSrc !== null;
    }).length;

    if (uploadedCount < 1) {
        showImagesError('Please upload at least one photo of your item.');
        return false;
    }

    removeImagesError();
    return true;
}

// Shared with readListingDraft so the checklist can't drift from the validator.
// Returns the error message, or '' when no release date is needed or it's valid.
function releaseDateError() {
    if (!(currentUser.isAdmin && productListingType?.value === 'release')) return '';
    const releaseDateValue = productReleaseDate.value;
    if (!releaseDateValue) return 'Please pick a release date';
    // A drop that is already out keeps its date when it's edited.
    if (releaseDateValue === previousReleaseDay) return '';
    return releaseDateValue <= pacificDay(new Date()) ? 'Release date must be in the future' : '';
}

// `done` may be stricter than the validators, never looser, so 5 of 5 means
// List it passes.
function readListingDraft() {
    // getAttribute, as in validateImages: the .src property of an empty <img> is the page URL.
    const coverImage = [...document.querySelectorAll('.image-preview')].find(image => image.getAttribute('src'));
    const coverUrl = coverImage?.getAttribute('src') ?? '';

    // Only an explicit 'block' counts: seller.css hides #sizeInfo with no inline
    // style, and #size keeps a stale value after switching to a size-less category.
    const sizeLabel = document.querySelector('label[for="size"]').textContent;
    const sizeValue = sizeInfo.style.display === 'block' ? productSize.value : '';
    const size = sizeValue && sizeLabel === 'Size' ? `Size ${sizeValue}` : sizeValue;

    const condition = productCondition.value ? productCondition.selectedOptions[0] : null;
    const brand = productBrand.value.trim();
    const title = productTitle.value.trim();
    const shippingRadio = document.querySelector('input[name="shipping-method"]:checked');

    return {
        coverUrl,
        coverSlot: coverImage?.closest('.image-container') ?? null,
        brand,
        title,
        size,
        conditionLabel: condition?.text ?? '',
        conditionHint: condition?.dataset.hint ?? '',
        priceText: productPrice.value,
        prepaid: shippingRadio?.value === 'prepaid',
        done: {
            category: productCategory.value !== '',
            photos: Boolean(coverImage) && !photosLoading(),
            // Size excluded because the validator excludes it.
            details: Boolean(title && brand && condition && productDescription.value.trim() && !releaseDateError()),
            // Stricter than the validator, which accepts "0".
            price: estimateTakeHome(productPrice.value) !== null,
            shipping: Boolean(shippingRadio && readSellerContact())
        }
    };
}


function collectListingInfo(status = 'active') {
    const category = productCategory.value.trim().split('-')[1] || 'other';
    const categoryMeta = productCategory.value.trim().split('-')[0] || 'other';

    listing.category = category;
    listing.categoryMeta = categoryMeta;
    const enteredPrice = parseFloat(productPrice.value);

    // Price drop: if editing and the seller lowered/raised the price, keep
    // the price it used to be as originalPrice so the UI can strike it
    // through. Leaving originalPrice unset (rather than clobbering it) when
    // the price didn't change preserves whatever markdown state was already
    // saved on the listing.
    if (isEditing && previousListingPrice !== null && enteredPrice !== previousListingPrice) {
        listing.originalPrice = previousListingPrice;
    }

    listing.quantity = productQuantity.valueAsNumber;
    listing.listingPrice = enteredPrice;
    listing.productName = productTitle.value.trim();
    listing.userId = currentUser.userId;
    listing.status = status;
    listing.description = productDescription?.value.trim();
    listing.brand = productBrand?.value.trim();
    listing.condition = productCondition?.value.trim();
    // Both boxes keep their value while hidden, so only save what this category shows.
    const { fields } = CATEGORY_FIELDS[categoryFieldsKey(productCategory.value)];
    listing.size = fields.length ? productSize.value.trim() : '';
    const usesStyleCode = fields.some(field => field.name === 'sku');
    const styleCode = usesStyleCode ? document.getElementById('sku').value.trim() : '';
    delete listing.styleCode;
    if (styleCode) {
        listing.styleCode = styleCode;
    } else if (isEditing && (usesStyleCode || category !== savedCategory)) {
        listing.styleCode = '';
    }
    listing.color = productColor?.value.trim() || null;

    // Release-type listings (admin-only, see listingTypeSection) get held off
    // the normal shop pages until releaseDate -- see loadProducts() in
    // global.js for the visibility check. The date is midnight Pacific
    // whatever the lister's own time zone, to match the release countdown.
    if (currentUser.isAdmin && productListingType?.value === 'release') {
        listing.listingType = 'release';
        listing.releaseDate = Timestamp.fromDate(pacificMidnight(productReleaseDate.value));
    } else {
        listing.listingType = 'standard';
    }

    // Editing keeps the original createdAt (already carried over in
    // loadListingForEdit) and stamps lastUpdated instead, so listings don't
    // appear freshly-created every time they're touched.
    if (isEditing) {
        listing.lastUpdated = serverTimestamp();
    } else {
        listing.createdAt = serverTimestamp();
    }

}

function collectImageData(selector) {
  const images = document.querySelectorAll(selector);
  const imageData = [];

  images.forEach((img, index) => {
    const src = img.getAttribute('src');
    if (src && src.trim() !== '') {
      imageData.push({
        index: index,
        url: src,
        // Set only on previews populated from an existing listing --
        // marks this image as already uploaded (see uploadImagesToFirebase).
        path: img.dataset.storagePath || null,
        isPrimary: index === 0
      });
    }
  });

  return imageData;
}

function swapImageContainers(containerA, containerB) {
    const previewA = containerA.querySelector('.image-preview');
    const previewB = containerB.querySelector('.image-preview');
    const removeBtnA = containerA.querySelector('.remove-image-btn');
    const removeBtnB = containerB.querySelector('.remove-image-btn');

    // Read via getAttribute, not the .src property -- an empty <img src>
    // property getter resolves to the current page URL, not ''. collectImageData
    // reads the same way, so this has to match or "empty" slots stop counting as empty.
    const srcA = previewA.getAttribute('src') || '';
    const srcB = previewB.getAttribute('src') || '';
    previewA.setAttribute('src', srcB);
    previewB.setAttribute('src', srcA);

    const pathA = previewA.dataset.storagePath;
    const pathB = previewB.dataset.storagePath;
    pathB === undefined ? delete previewA.dataset.storagePath : previewA.dataset.storagePath = pathB;
    pathA === undefined ? delete previewB.dataset.storagePath : previewB.dataset.storagePath = pathA;

    [previewA.style.display, previewB.style.display] = [previewB.style.display, previewA.style.display];
    [removeBtnA.style.display, removeBtnB.style.display] = [removeBtnB.style.display, removeBtnA.style.display];
    [containerA.draggable, containerB.draggable] = [containerB.draggable, containerA.draggable];
}

function getEmptyImageContainers() {
    return [...document.querySelectorAll('.images-grid-container .image-container')]
        .filter(c => c !== videoContainer)
        .filter(c => c.querySelector('.image-preview').style.display === 'none' && c.getAttribute('aria-busy') !== 'true');
}

function getTotalImageSlots() {
    return [...document.querySelectorAll('.images-grid-container .image-container')]
        .filter(c => c !== videoContainer).length;
}

function imageSlotHTML(angle, index) {
    const isOptional = angle.type !== 'required';
    return `
        <article class="image-container" draggable="false" data-angle-id="${angle.id}">
            <input type="file" name="image-${index + 1}" id="image-${index + 1}" multiple accept="image/*">
            <i class="fa-solid ${isOptional ? 'fa-plus' : 'fa-camera'}"></i>
            <span>${angle.label}</span>
            <img src="" alt="Preview" class="image-preview" style="display: none;">
            <button type="button" class="remove-image-btn" style="display: none;">
                <i class="fa-solid fa-trash-can"></i>
            </button>
        </article>
    `;
}

// Rebuilds the photo grid around whichever angle category the currently
// selected listing category maps to (see resolveAngleCategory) -- required
// angle count/labels vary a lot per category, same as the standalone
// authentication-request flow's photo step. The static video slot is left
// alone (category-independent, stays put as the grid's last child); the
// image-angle slots (or pre-category placeholders) ahead of it are rebuilt,
// except that boxes with a photo are kept. A listing can hold more photos than
// its category has angles, so extra "additional" slots are added to fit. The
// existing click/drag listeners are delegated on imageGridContainer itself (see
// below), so newly-inserted slots pick those up automatically -- nothing else
// needs re-wiring after a rebuild.
function renderImageSlots(angleCategory, photoCount = 0) {
    const angles = ANGLE_REQUIREMENTS[angleCategory];
    if (!angles || !videoContainer) return;

    const oldSlots = [...imageGridContainer.querySelectorAll('.image-container:not(.video-container), .photo-placeholder')];
    const kept = oldSlots.filter(slot => slot.getAttribute('aria-busy') === 'true' || slot.querySelector('.image-preview')?.getAttribute('src'));
    oldSlots.forEach(slot => slot.remove());
    removeImagesError();

    const slotCount = Math.max(angles.length, photoCount, kept.length);
    videoContainer.insertAdjacentHTML('beforebegin', Array.from({ length: slotCount }, (_, i) => imageSlotHTML(angles[i] ?? angles.at(-1), i)).join(''));

    // The box itself is moved, not copied, so a photo still loading into it arrives.
    const newSlots = imageGridContainer.querySelectorAll('.image-container:not(.video-container)');
    kept.forEach((slot, i) => {
        slot.dataset.angleId = newSlots[i].dataset.angleId;
        for (const part of ['input', 'i', 'span']) slot.querySelector(part).replaceWith(newSlots[i].querySelector(part));
        newSlots[i].replaceWith(slot);
    });

    if (photosSubheader) {
        const requiredCount = getRequiredAngleCount(angleCategory);
        photosSubheader.textContent = `Recommended: ${requiredCount} photo${requiredCount === 1 ? '' : 's'}. Only 1 is required to list, but the full set helps your item pass authentication faster if it's selected.`;
    }
}

function showImagesError(message) {
    imagesErrorText.textContent = message;
    imageGridContainer.classList.add('error');
}

function removeImagesError() {
    imagesErrorText.textContent = '';
    imageGridContainer.classList.remove('error');
}

const PHOTOS_LOADING = 'Your photos are still loading. Try again in a moment.';

function photosLoading() {
    return imageGridContainer.querySelector('[aria-busy="true"]') !== null;
}

function readAsDataURL(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
    });
}

function handleImageUpload(input) {
    if (!input) {
        console.log("File element not found!");
        return;
    }

    input.click();

    // Assigned (not addEventListener) so re-opening the picker replaces the
    // handler -- { once: true } still leaked one when the user backed out of
    // the Android camera/gallery chooser without picking, since 'change'
    // never fired.
    input.onchange = (e) => {
        const files = [...e.target.files];
        input.value = '';

        if (!files.length) return;

        const emptyContainers = getEmptyImageContainers();

        if (files.length > emptyContainers.length) {
            showImagesError(emptyContainers.length === 0
                ? `You've reached the ${getTotalImageSlots()} photo limit.`
                : `You selected ${files.length} photos, but only ${emptyContainers.length} slot${emptyContainers.length === 1 ? '' : 's'} left.`);
            return;
        }

        // accept="image/*" lets Android offer the camera, so the format
        // check lives here instead of in the accept attribute.
        const problem = photoProblem(files);
        if (problem) {
            showImagesError(problem);
            return;
        }

        removeImagesError();

        files.forEach(async (file, i) => {
            const container = emptyContainers[i];
            const preview = container.querySelector('.image-preview');
            const removeBtn = container.querySelector('.remove-image-btn');

            // Compressed here, before the preview's data URL is generated --
            // the actual Firebase upload later just reads preview.src back
            // out (see uploadString calls), so compressing at this point is
            // what makes the smaller file the one that ends up in Storage.
            container.setAttribute('aria-busy', 'true');
            try {
                preview.src = await readAsDataURL(await shrinkPhoto(file));
                preview.style.display = 'block';
                removeBtn.style.display = 'block';
                container.draggable = true;
            } catch (err) {
                console.error(`Failed to open "${file.name}":`, err);
                showImagesError(`We couldn't open "${file.name}". Try again, or save it as a JPG first.`);
            } finally {
                container.removeAttribute('aria-busy');
                if (!photosLoading() && imagesErrorText.textContent === PHOTOS_LOADING) removeImagesError();
            }
        });
    };
}

function handleImageRemove(input, preview, removeBtn) {
    input.value = '';
    preview.src = '';
    delete preview.dataset.storagePath;
    preview.style.display = 'none';
    removeBtn.style.display = 'none';

    const container = preview.closest('.image-container');
    if (container) container.draggable = false;

    return;
}

function handleVideoUpload(input, preview, removeBtn) {
    input.click();

    // Assigned for the same reason as handleImageUpload.
    input.onchange = (e) => {
        const selectedFile = e.target.files[0];
        // Cleared so picking the same video again still fires 'change'.
        input.value = '';
        if (!selectedFile) return;

        const fileType = getFileType(selectedFile);
        if (!ALLOWED_VIDEO_TYPES.includes(fileType)) {
            alert(`Invalid file type: ${fileType || 'unknown'} is not a valid video type. Use MP4, MOV, WebM, or 3GP.`);
            handleImageRemove(input, preview, removeBtn);
            return;
        }

        if (selectedFile.size >= MAX_VIDEO_SIZE) {
            alert("Video file is too large! Max size is 50MB.");
            handleImageRemove(input, preview, removeBtn);
            return;
        }

        const objectUrl = URL.createObjectURL(selectedFile);
        const probe = document.createElement('video');
        probe.preload = 'metadata';
        probe.muted = true;

        probe.onloadedmetadata = () => {
            URL.revokeObjectURL(objectUrl);

            // Some recordings (e.g. MediaRecorder webm) report Infinity until
            // fully read -- only reject a duration we actually know is too long.
            if (Number.isFinite(probe.duration) && probe.duration > MAX_VIDEO_DURATION) {
                alert(`Video is too long! Keep it under ${MAX_VIDEO_DURATION} seconds.`);
                handleImageRemove(input, preview, removeBtn);
                return;
            }

            const reader = new FileReader();
            reader.onload = (e) => {
                preview.src = e.target.result;
                preview.style.display = 'block';
                removeBtn.style.display = 'block';
            };
            reader.readAsDataURL(selectedFile);
        };

        // Without this a video the browser can't decode would silently do nothing.
        probe.onerror = () => {
            URL.revokeObjectURL(objectUrl);
            alert("We couldn't read that video. Try recording again or choose an MP4.");
            handleImageRemove(input, preview, removeBtn);
        };

        probe.src = objectUrl;
    };
}


const SHIP_FROM_FIELDS = ['address', 'city', 'state', 'zipCode', 'country'];
const isCompleteShipFrom = (shipping) => SHIP_FROM_FIELDS.every(field => shipping?.[field]);

// The profile is cached per browser tab, so an address added in another tab is
// missing here until it is read fresh. Returns null when there really isn't one.
async function getShipFromAddress() {
    if (isCompleteShipFrom(currentUser.shipping)) return currentUser.shipping;

    const profile = await getDoc(doc(db, 'userProfiles', currentUser.userId));
    const shipping = profile.data()?.shipping;
    if (!isCompleteShipFrom(shipping)) return null;

    currentUser.shipping = shipping;
    updateCachedUser({ shipping });
    return shipping;
}

async function fetchShippingRates(parcel) {
    renderCarrierSkeletons();

    try {
        const shipping = await getShipFromAddress();
        // Back + Load Rates starts a newer request; drop this one's answer.
        if (parcel !== selectedParcel) return;

        if (!shipping) {
            showCarrierNotice(
                'Add your shipping address',
                "Carriers price a label from where you ship. Your listing stays open here while you add it.",
                `<a class="btn confirm-btn" id="addShipFromLink" href="/profile?tab=profile" target="_blank">Add address</a>
                 <button type="button" class="carrier-retry">I've added it</button>`
            );
            return;
        }

        const payload = {
            fromPostalCode: shipping.zipCode,
            toState: PLACEHOLDER_DESTINATION.state,
            toCountry: PLACEHOLDER_DESTINATION.country_alpha2,
            toPostalCode: PLACEHOLDER_DESTINATION.postal_code,
            weight: {
                value: parseFloat(parcel.weight),
                units: "pounds"
            },
            dimensions: {
                units: "inches",
                length: parseFloat(parcel.length),
                width: parseFloat(parcel.width),
                height: parseFloat(parcel.height)
            },
            // "other" is too ambiguous a category to commit to a package type --
            // every other category ships in a box, so declaring it gets a more
            // accurate rate instead of ShipStation guessing from dimensions alone.
            ...(parcel.category !== 'other' ? { packageCode: "package" } : {})
        };

        const response = await fetch('/rates/compare', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json'},
                body: JSON.stringify(payload)
        })

        if (!response.ok) {
            const errorBody = await response.json().catch(() => ({}));
            throw new Error(errorBody.error || `Response status: ${response.status}`)
        }
        const result =  await response.json();
        if (parcel !== selectedParcel) return;
        displayShippingCouriers(result.slice(0, 5));
    } catch (error) {
        console.error("Error fetching data:", error);
        if (parcel !== selectedParcel) return;
        showCarrierNotice(
            "We couldn't get shipping rates",
            'Try again, or close this and pick Ship it yourself to post now.',
            '<button type="button" class="btn confirm-btn carrier-retry">Try again</button>'
        );
    } finally {
        if (parcel === selectedParcel) carrierWrapper.removeAttribute('aria-busy');
    }
}

async function uploadImagesToFirebase(images, userId) {
    // Reuse the real document ID when editing so Storage paths for any newly
    // added images land under the same listing instead of a fresh one.
    const listingId = listing.listingId || doc(collection(db, 'listings')).id;
    listing.listingId = listingId;
    const uploadPromises = images.map(async (img, index) => {
        // Carried over unchanged from an existing listing -- already in
        // Storage, so re-uploading would just duplicate it under a new path.
        if (img.path) {
            return {
                url: img.url,
                path: img.path,
                isPrimary: img.isPrimary,
                index: img.index
            };
        }

        try {
        const imagePath = `listings/${userId}/${listingId}/image_${index}_${Date.now()}.jpg`;
        const storageRef = ref(storage, imagePath);

        const uploadResult = await uploadString(storageRef, img.url, 'data_url');

        const downloadURL = await getDownloadURL(uploadResult.ref);

        console.log(`✅ Image ${index} uploaded:`, downloadURL);

        return {
            url: downloadURL,
            path: imagePath,
            isPrimary: img.isPrimary,
            index: img.index
        };

        }
        catch (error) {
        console.error(`❌ Failed to upload image ${index}:`, error)
        throw error;
        }
    });

  const settledUploads = await Promise.allSettled(uploadPromises);

  const uploadedImages = settledUploads
      .filter(result => result.status === 'fulfilled')
      .map(result => result.value);

  const failedUploads = settledUploads
      .filter(result => result.status === 'rejected')
      .map(result => result.reason);

  return { images: uploadedImages, failed: failedUploads };

}

function collectVideoData() {
    const src = videoPreview.getAttribute('src');
    if (src && src.trim() !== '') {
        return { url: src, path: videoPreview.dataset.storagePath || null };
    }
    return null;
}

async function uploadVideoToFirebase(videoData, userId, listingId) {
    // Same as images -- a video carried over unchanged is already in Storage.
    if (videoData.path) {
        return { url: videoData.url, path: videoData.path };
    }

    const videoPath = `listings/${userId}/${listingId}/video_${Date.now()}.mp4`;
    const storageRef = ref(storage, videoPath);

    const uploadResult = await uploadString(storageRef, videoData.url, 'data_url');
    const downloadURL = await getDownloadURL(uploadResult.ref);

    return { url: downloadURL, path: videoPath };
}

async function saveListingToFirebase(data) {
    try {
        if (isEditing) {
            const ref = doc(db, 'listings', listing.listingId);
            await runTransaction(db, async tx => {
                const current = (await tx.get(ref)).data();
                if (!current || current.userId !== currentUser.userId || current.reservedQuantity > 0 ||
                    stockCount(current) !== loadedCount) {
                    throw Object.assign(new Error('Stock changed or checkout in progress. Refresh before editing.'), {stockConflict: true});
                }
                tx.update(ref, data);
            });
            loadedCount = data.quantity;
            // console.log("Document updated with the ID: ", listing.listingId);
            return listing.listingId;
        }

        if (!Number.isSafeInteger(data.quantity) || data.quantity < 1) throw Error('Invalid quantity');
        await setDoc(doc(db, 'listings', listing.listingId), data);
        rememberBrand(data.brand);
        // console.log("Document written with the ID: ", listing.listingId);
        return listing.listingId;
    } catch(e) {
        console.error("Error saving document:", e);
        throw e;
    }

}

async function uploadListing() {
    if (!contactSaved || savingModal.open) return;
    savingModal.showModal();
    try {
        const images = collectImageData('.image-preview');
        const { images: uploadedImages, failed } = await uploadImagesToFirebase(images, currentUser.userId);

        if (failed.length > 0) {
            savingModal.close();
            alert(`${failed.length} of ${images.length} photo(s) failed to upload. Please try again.`);
            return;
        }

        listing.images = uploadedImages;

        const videoData = collectVideoData();
        if (videoData) {
            listing.video = await uploadVideoToFirebase(videoData, currentUser.userId, listing.listingId);
        }

        await saveListingToFirebase(listing);
        savingModal.close();
        showSuccessMessage();
    } catch (e) {
        savingModal.close();
        console.error("Error occurred when uploading listing: ", e);
        alert(e.stockConflict ? e.message : "Something went wrong while posting your listing. Please try again.");
    }
}

async function saveDraft() {
    const mainEl = document.querySelector('main');
    showLoader(mainEl);
    try {
        const images = collectImageData('.image-preview');
        const { images: uploadedImages, failed } = await uploadImagesToFirebase(images, currentUser.userId);

        if (failed.length > 0) {
            alert(`${failed.length} of ${images.length} photo(s) failed to upload. Please try again.`);
            return;
        }

        listing.images = uploadedImages;

        const videoData = collectVideoData();
        if (videoData) {
            listing.video = await uploadVideoToFirebase(videoData, currentUser.userId, listing.listingId);
        }

        await saveListingToFirebase(listing);
        showDraftSavedModal();
        if (isEditing || authRequestId) {
            // Same as List another item: start the next one on a fresh page.
            draftModal.addEventListener('close', () => window.location.assign(window.location.pathname), { once: true });
        } else {
            resetForm();
        }
    } catch (e) {
        console.error("Error occurred when saving draft: ", e);
        alert(e.stockConflict ? e.message : "Something went wrong while saving your draft. Please try again.");
    } finally {
        hideLoader(mainEl);
    }
}


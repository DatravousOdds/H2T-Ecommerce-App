// Mirrors server.js MARKETPLACE_FEE_RATE.
const SELLER_FEE_RATE = 0.07;

export function estimateTakeHome(priceText, promotion = {}) {
    // Same parse collectListingInfo saves as listingPrice.
    const price = parseFloat(priceText);
    const priceCents = Math.round(price * 100);
    // Also rejects NaN, ±Infinity and "1e308"-style prices too large for exact cents.
    if (!Number.isSafeInteger(priceCents) || priceCents < 1) return null;

    // Partial sales use the capture transaction's cent rounding. Standard
    // sales retain the original checkout toFixed rounding.
    let feeCents = Math.round(Number((SELLER_FEE_RATE * price).toFixed(2)) * 100);
    if (promotion.codeWaiver) feeCents = 0;
    else if (promotion.remainingCents > 0) {
        feeCents = Math.round(Math.max(0, priceCents - promotion.remainingCents) * SELLER_FEE_RATE);
    }

    return { priceCents, feeCents, netCents: priceCents - feeCents };
}

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const formatCents = (cents) => money.format(cents / 100);

function setText(id, text) {
    const el = document.getElementById(id);
    if (el.textContent !== text) el.textContent = text;
}

function renderPromotion(promo, priceText, estimate) {
    const { codeWaiver, remainingCents, enrollmentOpen } = promo;
    const active = codeWaiver || remainingCents > 0;
    const { priceCents = 0, feeCents = 0 } = estimate ?? {};
    const partial = !codeWaiver && remainingCents > 0 && priceCents > remainingCents;
    const regular = active && estimate ? estimateTakeHome(priceText).feeCents : feeCents;
    const savings = regular - feeCents;

    document.getElementById('zeroFeePromo').hidden = !active && !enrollmentOpen;
    document.getElementById('promoFeeRow').hidden = !active;
    document.getElementById('processingNote').hidden = !active;
    document.getElementById('regularFee').hidden = savings <= 0;
    document.getElementById('breakdownFee').classList.toggle('waived', active);
    setText('regularFee', formatCents(regular));
    setText('feeLabel', partial ? "Seller fee (7% on " + formatCents(priceCents - remainingCents) + ")" :
        active ? "Seller fee (0%)" : "Seller fee (7%)");
    setText('breakdownFee', (feeCents ? '−' : '') + formatCents(feeCents));

    if (!active && !enrollmentOpen) return;
    setText('promoTag', codeWaiver ? '✓ PROMO CODE APPLIED' : active ? '✓ 2027 SELLER PROMO' : '2027 SELLER PROMO');
    setText('promoHeadline', partial ? 'Reduced seller fee' : active ? '0% seller fee' : '0% seller fees in 2027');
    setText('promoStamp', partial ? 'PARTIAL' : 'FEES');
    setText('promoSavings', !active ? 'List by Dec 31 to qualify on your first $10,000 in 2027 sales.' :
        estimate ? 'You save ' + formatCents(savings) + ' on this sale.' : 'Applied automatically at checkout.');
    // Bulk upload shows this banner too, and hides what is about the one-item form's price
    document.getElementById('promoSavings').classList.toggle('promo-one-sale', active && !!estimate);
    if (codeWaiver) {
        setText('promoSummary', 'How the waiver works');
        setText('promoTerms', 'Your promo code covers the seller fee on your next eligible sale.');
    } else {
        setText('promoSummary', active ? formatCents(remainingCents) + ' in fee-free sales left' : 'How to qualify');
        setText('promoTerms', active ?
            'The 7% fee applies only to sales above your $10,000 allowance. Your remaining balance is checked at checkout.' :
            'Publish at least one listing by December 31, 2026, Pacific time. The waiver starts January 1, 2027. Payment processing fees still apply.');
    }
}

// Bulk upload shows the same fees
let gotPromotion;
export const promotionReady = new Promise((resolve) => { gotPromotion = resolve; });

export function initListingSummary(readDraft, photoGrid, idToken) {
    let promotion;

    const stepEls = document.querySelectorAll('[data-step]');
    const takeHome = document.querySelector('.summary-takehome');
    const labelNote = document.getElementById('labelNote');
    const cover = document.getElementById('summaryCover');
    const coverPlaceholder = document.querySelector('.summary-image span');

    function render() {
        const draft = readDraft();

        stepEls.forEach((el) => {
            const done = draft.done[el.dataset.step];
            el.classList.toggle('done', done);
            const row = el.querySelector(':scope > button');
            row?.setAttribute('aria-label', `${row.textContent.trim()}, ${done ? 'done' : 'not done'}`);
        });
        setText('summaryProgress', `${Object.values(draft.done).filter(Boolean).length} of 5 done`);

        const estimate = estimateTakeHome(draft.priceText, promotion);
        const net = promotion ? formatCents(estimate?.netCents ?? 0) : '—';
        setText('summaryTakeHome', net);
        setText('breakdownPrice', formatCents(estimate?.priceCents ?? 0));
        setText('breakdownTakeHome', net);
        if (promotion) renderPromotion(promotion, draft.priceText, estimate);
        takeHome.classList.toggle('empty', !estimate);
        labelNote.hidden = !draft.prepaid;

        setText('conditionHint', draft.conditionHint);
        setText('summaryBrand', draft.brand || 'Brand');
        setText('summaryTitle', draft.title || 'Your title');
        setText('summaryMeta', [draft.size, draft.conditionLabel].filter(Boolean).join(' · ') || 'Size · Condition');
        setText('summaryPrice', formatCents(estimate?.priceCents ?? 0));

        // Re-assigning a multi-MB data URL would re-decode the image on every keystroke.
        if (cover.getAttribute('src') !== draft.coverUrl) cover.setAttribute('src', draft.coverUrl);
        cover.hidden = !draft.coverUrl;
        coverPlaceholder.hidden = Boolean(draft.coverUrl);

        // Queried each time because renderImageSlots replaces the slots.
        const oldCoverSlot = photoGrid.querySelector('.is-cover');
        if (oldCoverSlot !== draft.coverSlot) {
            oldCoverSlot?.classList.remove('is-cover');
            draft.coverSlot?.classList.add('is-cover');
        }
    }

    let scheduled = false;
    function refresh() {
        if (scheduled) return;
        scheduled = true;
        requestAnimationFrame(() => {
            scheduled = false;
            render();
        });
    }

    // The frame delay puts render after seller.js's synchronous handlers, so this
    // also catches writes that fire no event: brand option, shipping box, List another.
    ['input', 'change', 'click'].forEach((type) => document.addEventListener(type, refresh));

    // Covers what never reaches document: FileReader onload, the remove button's
    // stopPropagation, drag swap, and Save draft's async resetForm (it clears photo srcs).
    // render only changes classes here, so it can't loop.
    new MutationObserver(refresh).observe(photoGrid, { subtree: true, childList: true, attributeFilter: ['src', 'aria-busy'] });

    async function loadPromotion() {
        const status = document.getElementById('promoStatus');
        try {
            const response = await fetch('/seller/promotion', {
                headers: { Authorization: 'Bearer ' + idToken }
            });
            if (!response.ok) throw new Error('Promotion unavailable');
            promotion = await response.json();
            status.hidden = true;
        } catch {
            promotion = {};
            status.textContent = 'Showing standard fees. Any eligible waiver will apply at checkout.';
        }
        gotPromotion(promotion);
        refresh();
    }
    loadPromotion();

    document.querySelector('.summary-checklist').addEventListener('click', (e) => {
        const step = e.target.closest('li[data-step]')?.dataset.step;
        if (!step) return;
        const section = document.querySelector(`section[data-step="${step}"]`);
        // No behavior option: Bootstrap's :root scroll-behavior is already smooth only without prefers-reduced-motion.
        section.scrollIntoView();
        // Takes keyboard and screen-reader users to the step too; Photos has no field to focus.
        section.querySelector('h4').focus({ preventScroll: true });
    });

    refresh();
}

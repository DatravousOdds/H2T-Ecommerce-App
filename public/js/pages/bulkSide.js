// Bulk upload's side column: what the ready items add up to, how the batch ships, what the labels cost, and the post buttons
import { needs } from '../core/bulkItem.js';
import { packageKind } from '../core/listingShape.js';
import { estimateTakeHome, promotionReady } from './sellerSummary.js';

// The shipping cards are the one-item form's, in the same words
const SCREEN = `
    <div class="bulk-side-promo"></div>
    <div>
        <div class="bulk-totals">
            <h3></h3>
            <div class="bulk-meter" aria-hidden="true"><div></div></div>
            <dl>
                <dt>Ready items total</dt><dd data-total="sum"></dd>
                <dt data-total="feeLabel"></dt><dd><s data-total="regular"></s> <span data-total="fee"></span></dd>
                <dt data-total="labelsLabel"></dt><dd data-total="labels"></dd>
                <dt>Est. take-home</dt><dd data-total="net"></dd>
            </dl>
            <p data-total="note"></p>
        </div>
        <div role="status"><div class="bulk-side-problem" hidden></div></div>
    </div>
    <fieldset class="bulk-ship">
        <legend>Shipping for this batch</legend>
        <div class="shipping-btn-container">
            <div class="container-header"><label for="bulk-ship-prepaid">Hexxo prepaid label</label><input type="radio" name="bulk-ship" id="bulk-ship-prepaid" value="prepaid"></div>
            <span class="shipping-pill">Easiest</span>
            <p class="shipping-note">We buy your label once it sells. Download it from your Selling dashboard, pack it, and drop it off.</p>
            <p class="shipping-note">For a batch, we use the usual package size and the cheapest rate.</p>
            <p class="shipping-cost">Label cost comes out of your payout.</p>
        </div>
        <div class="shipping-btn-container">
            <div class="container-header"><label for="bulk-ship-own">Ship it yourself</label><input type="radio" name="bulk-ship" id="bulk-ship-own" value="own"></div>
            <p class="shipping-note">Use any carrier you like and add tracking.</p>
            <p class="shipping-cost">You cover the shipping cost.</p>
        </div>
    </fieldset>
    <div class="bulk-post-bar">
        <button type="button" class="btn btn-secondary" data-bar="review" data-bulk="later">Finish later</button>
        <button type="button" class="btn btn-primary" data-bar="review" data-bulk="post"></button>
        <button type="button" class="btn btn-secondary" data-bar="post" data-bulk="back">Back</button>
        <button type="button" class="btn btn-primary" data-bar="post" data-bulk="confirm"></button>
        <a class="btn btn-secondary" data-bar="done" href="/profile?tab=selling">My listings</a>
        <button type="button" class="btn btn-primary" data-bar="done" data-bulk="add-screen">List more items</button>
    </div>`;

const PROBLEMS = {
    address: `<b>Add your shipping address</b> Carriers price a label from where you ship. Your items stay here while you add it.
        <div><a class="btn btn-secondary" href="/profile?tab=profile" target="_blank">Add address</a><button type="button" class="bulk-quiet">I've added it</button></div>`,
    rates: `<b>We couldn't get label prices</b> Try again, or pick Ship it yourself.
        <div><button type="button" class="btn btn-secondary">Try again</button></div>`,
};

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const dollars = (cents) => money.format(cents / 100);

/**
 * The fees if every item sells. The $10,000 allowance is used up as they sell, and a promo
 * code is only sure to cover one sale, so it goes on the cheapest.
 * shortcut: a seller with both sees 7% on the rest, as the server leaves the allowance out while
 * a code is active. Send both if that ever happens.
 * @param {{price:number, quantity:number}[]} items price in dollars, for one
 * @returns {{sumCents:number, regularCents:number, feeCents:number}}
 */
export function batchFees(items, { codeWaiver, remainingCents = 0 } = {}) {
    let sumCents = 0, regularCents = 0, feeCents = 0;
    for (const { price, quantity } of [...items].sort((a, b) => a.price - b.price)) {
        const one = estimateTakeHome(price);
        if (!one) continue;
        regularCents += one.feeCents * quantity;
        let left = quantity;
        // One at a time only while an offer lasts, as a quantity can be huge
        for (; left && ((codeWaiver && !sumCents) || remainingCents > sumCents); left--) {
            feeCents += estimateTakeHome(price, { codeWaiver: codeWaiver && !sumCents, remainingCents: remainingCents - sumCents }).feeCents;
            sumCents += one.priceCents;
        }
        feeCents += one.feeCents * left;
        sumCents += one.priceCents * left;
    }
    return { sumCents, regularCents, feeCents };
}

/**
 * @param {HTMLElement} root
 * @param {{items:()=>Object[], ship:()=>string, setShip:(ship:string)=>void, request:(path:string)=>Promise<Object>,
 *   bar:()=>string, sideDrawn:()=>void}} desk  bar: which buttons to show
 * @returns {{draw:()=>void, askAgain:()=>void, labelCents:(item:Object)=>number|undefined}}  labelCents: 0 when the seller ships
 */
export function createBatchSide(root, { items, ship, setShip, request, bar, sideDrawn }) {
    root.innerHTML = SCREEN;
    const find = (selector) => root.querySelector(selector);
    const set = (name, text) => { find(`[data-total="${name}"]`).textContent = text; };
    const notice = find('.bulk-side-problem');
    let promotion;
    const prices = new Map(); // A label's price in cents, by kind of item
    let asking = false;
    let problem = ''; // Why some prices are missing
    let tried = false; // The seller pressed the notice's button
    const failed = new Set(); // Kinds not worth asking for again until the seller says so

    async function ask(kinds) {
        const wanted = kinds.filter((kind) => !failed.has(kind));
        if (asking || !wanted.length) return;
        asking = true;
        const answer = await request(`/api/bulk/labels?kinds=${wanted}`).catch(() => null);
        asking = false;
        Object.entries(answer?.prices ?? {}).forEach(([kind, price]) => { if (price !== null) prices.set(kind, Math.round(price * 100)); });
        const left = wanted.filter((kind) => !prices.has(kind));
        left.forEach((kind) => failed.add(kind));
        if (left.length) problem = answer?.code === 'address' ? 'address' : 'rates';
        const had = notice.contains(document.activeElement);
        draw();
        if (had && notice.hidden) find('.bulk-ship :checked').focus(); // The button pressed is gone
    }

    const isPrepaid = (item) => (item.ship || ship()) === 'prepaid';
    const labelCents = (item) => (isPrepaid(item) ? prices.get(packageKind(item.category)) : 0);

    // Prices may have changed since: another address, or an hour gone by. The server remembers recent ones.
    function askAgain() {
        prices.clear();
        failed.clear();
    }

    function draw() {
        const all = items(), ready = all.filter((item) => !needs(item).length);
        const count = (some) => some.reduce((sum, { quantity }) => sum + quantity, 0);
        const labeled = ready.filter(isPrepaid), labels = count(labeled); // Each one sold ships on its own
        const missing = [...new Set(labeled.map(({ category }) => packageKind(category)))].filter((kind) => !prices.has(kind)).sort();
        ask(missing);

        find('h3').textContent = `${ready.length} of ${all.length} ready`;
        find('.bulk-meter div').style.width = `${all.length ? ready.length / all.length * 100 : 0}%`;
        const { sumCents, regularCents, feeCents } = batchFees(ready, promotion);
        const { codeWaiver, remainingCents } = promotion ?? {};
        const labelsCents = labeled.reduce((sum, item) => sum + (labelCents(item) ?? 0) * item.quantity, 0);
        set('sum', dollars(sumCents));
        set('feeLabel', `Seller fee (${codeWaiver ? (count(ready) > 1 ? '0% on one sale' : '0%') : !remainingCents ? '7%' : feeCents ? `7% above ${dollars(remainingCents)}` : '0%'})`);
        set('regular', promotion && feeCents < regularCents ? dollars(regularCents) : '');
        set('fee', promotion ? dollars(-feeCents || 0) : '—');
        set('labelsLabel', `Est. label cost${labels ? ` (${labels})` : ''}`);
        set('labels', !missing.length ? dollars(-labelsCents || 0) : asking ? 'Checking…' : '—');
        set('net', promotion && !missing.length ? dollars(sumCents - feeCents - labelsCents) : '—');
        set('note', codeWaiver || remainingCents ? 'Payment processing fees still apply.'
            : promotion && !('enrollmentOpen' in promotion) ? 'Showing standard fees. Any eligible waiver will apply at checkout.' : '');
        root.querySelectorAll('[name="bulk-ship"]').forEach((one) => {
            one.checked = one.value === ship();
            one.closest('.shipping-btn-container').classList.toggle('selected', one.checked);
        });

        const shown = missing.length ? problem : '';
        if (shown && notice.dataset.problem !== shown) notice.innerHTML = PROBLEMS[shown] + '<p></p>';
        notice.dataset.problem = shown;
        notice.hidden = !shown;
        // So pressing "Try again" is seen and heard to do something
        if (shown) notice.lastChild.textContent = asking ? 'Checking prices…' : tried ? 'Still no luck.' : '';

        find('[data-bulk="post"]').textContent = ready.length ? `Post all ready (${ready.length})` : `0 of ${all.length} ready`;
        find('[data-bulk="post"]').disabled = !ready.length;
        const confirm = find('[data-bulk="confirm"]');
        if (!confirm.ariaDisabled) { // Else bulkPost.js is posting, and says how far it is
            confirm.textContent = `Post ${ready.length} listing${ready.length === 1 ? '' : 's'}`;
            confirm.disabled = missing.length > 0; // Nobody posts without seeing what the labels cost
        }
        root.querySelectorAll('[data-bar]').forEach((one) => { one.hidden = one.dataset.bar !== bar(); });
        root.classList.toggle('bulk-side-done', bar() === 'done');
        sideDrawn();
    }

    promotionReady.then((answer) => {
        promotion = answer;
        if (!root.closest('[hidden]')) draw(); // Drawing asks for prices, so not before the seller is here
    });
    root.addEventListener('change', ({ target }) => {
        if (target.name !== 'bulk-ship') return;
        setShip(target.value);
        draw();
    });
    notice.addEventListener('click', (event) => {
        if (!event.target.closest('button')) return;
        failed.clear();
        tried = true;
        draw();
    });

    return { draw, askAgain, labelCents };
}

// Bulk upload's side column: what the ready items add up to, how the batch ships, and what the labels cost
import { needs } from '../core/bulkItem.js';
import { packageKind } from '../core/listingShape.js';
import { estimateTakeHome, promotionReady } from './sellerSummary.js';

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
        <label><input type="radio" name="bulk-ship" value="prepaid"><span><b>Hexxo prepaid label</b> We use the usual package size for each item and the cheapest rate. The cost comes out of your payout.</span></label>
        <label><input type="radio" name="bulk-ship" value="own"><span><b>Ship it myself</b> Use any carrier and add tracking. You cover the cost.</span></label>
    </fieldset>`;

const PROBLEMS = {
    address: `<b>Add your shipping address</b> Carriers price a label from where you ship. Your items stay here while you add it.
        <div><a class="btn btn-secondary" href="/profile?tab=profile" target="_blank">Add address</a><button type="button" class="bulk-quiet">I've added it</button></div>`,
    rates: `<b>We couldn't get label prices</b> Try again, or pick Ship it myself.
        <div><button type="button" class="btn btn-secondary">Try again</button></div>`,
};

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const dollars = (cents) => money.format(cents / 100);

/**
 * The fees if every item sells. The $10,000 allowance is used up as they sell, and a promo
 * code is only sure to cover one sale, so it goes on the cheapest.
 * @param {number[]} prices in dollars
 * @returns {{sumCents:number, regularCents:number, feeCents:number}}
 */
export function batchFees(prices, { codeWaiver, remainingCents = 0 } = {}) {
    let sumCents = 0, regularCents = 0, feeCents = 0;
    [...prices].sort((a, b) => a - b).forEach((price, i) => {
        const promotion = { codeWaiver: codeWaiver && i === 0, remainingCents: Math.max(0, remainingCents - sumCents) };
        regularCents += estimateTakeHome(price)?.feeCents ?? 0;
        feeCents += estimateTakeHome(price, promotion)?.feeCents ?? 0;
        sumCents += estimateTakeHome(price)?.priceCents ?? 0;
    });
    return { sumCents, regularCents, feeCents };
}

/**
 * @param {HTMLElement} root
 * @param {{items:()=>Object[], ship:()=>string, setShip:(ship:string)=>void, request:(path:string)=>Promise<Object>}} desk
 * @returns {{draw:()=>void}}
 */
export function createBatchSide(root, { items, ship, setShip, request }) {
    root.innerHTML = SCREEN;
    const find = (selector) => root.querySelector(selector);
    const set = (name, text) => { find(`[data-total="${name}"]`).textContent = text; };
    const notice = find('.bulk-side-problem');
    let promotion;
    const prices = new Map(); // A label's price in cents, by kind of item
    let asking = false;
    let problem = ''; // Why some prices are missing
    let failedFor = ''; // The kinds that problem was about. Others are worth asking for.

    async function ask(kinds) {
        const wanted = kinds.join();
        if (asking || !wanted || wanted === failedFor) return;
        asking = true;
        const answer = await request(`/api/bulk/labels?kinds=${wanted}`).catch(() => null);
        asking = false;
        Object.entries(answer?.prices ?? {}).forEach(([kind, price]) => { if (price !== null) prices.set(kind, Math.round(price * 100)); });
        const left = kinds.filter((kind) => !prices.has(kind));
        failedFor = left.join();
        problem = !left.length ? '' : answer?.code === 'address' ? 'address' : 'rates';
        const had = notice.contains(document.activeElement);
        draw();
        if (had && notice.hidden) find('.bulk-ship :checked').focus(); // The button pressed is gone
    }

    function draw() {
        const all = items(), ready = all.filter((item) => !needs(item).length);
        const kinds = ready.filter((item) => (item.ship || ship()) === 'prepaid').map(({ category }) => packageKind(category));
        const missing = [...new Set(kinds)].filter((kind) => !prices.has(kind)).sort();
        ask(missing);

        find('h3').textContent = `${ready.length} of ${all.length} ready`;
        find('.bulk-meter div').style.width = `${all.length ? ready.length / all.length * 100 : 0}%`;
        const { sumCents, regularCents, feeCents } = batchFees(ready.map(({ price }) => price), promotion);
        const { codeWaiver, remainingCents } = promotion ?? {};
        const labelCents = kinds.reduce((sum, kind) => sum + (prices.get(kind) ?? 0), 0);
        set('sum', dollars(sumCents));
        set('feeLabel', `Seller fee (${codeWaiver ? (ready.length > 1 ? '0% on one sale' : '0%') : !remainingCents ? '7%' : feeCents ? `7% above ${dollars(remainingCents)}` : '0%'})`);
        set('regular', promotion && feeCents < regularCents ? dollars(regularCents) : '');
        set('fee', promotion ? dollars(-feeCents || 0) : '—');
        set('labelsLabel', `Est. label cost${kinds.length ? ` (${kinds.length})` : ''}`);
        set('labels', !missing.length ? dollars(-labelCents || 0) : asking ? 'Checking…' : '—');
        set('net', promotion && !missing.length ? dollars(sumCents - feeCents - labelCents) : '—');
        set('note', codeWaiver || remainingCents ? 'Payment processing fees still apply.' : '');
        root.querySelectorAll('[name="bulk-ship"]').forEach((one) => { one.checked = one.value === ship(); });

        const shown = missing.length ? problem : '';
        if (shown && notice.dataset.problem !== shown) notice.innerHTML = PROBLEMS[shown];
        notice.dataset.problem = shown;
        notice.hidden = !shown;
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
        failedFor = '';
        draw();
    });

    return { draw };
}

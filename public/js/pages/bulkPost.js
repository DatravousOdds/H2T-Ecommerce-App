// Bulk upload: the last look before posting, the posting itself, and what came of it
import { needs } from '../core/bulkItem.js';
import { escapeHtml } from '../core/escapeHtml.js';
import { CATEGORY_FIELDS } from '../core/listingShape.js';
import { itemName } from './bulkGroup.js';

const AT_ONCE = 3;
const TRIES = 3;
const TIME_LIMIT = 60000;

const LOOK = `
    <h2 tabindex="-1"></h2>
    <p></p>
    <p class="bulk-progress" role="status"></p>
    <div class="bulk-look-contact"></div>
    <ul class="bulk-look-lines"></ul>`;

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const listings = (count) => `${count} listing${count === 1 ? '' : 's'}`;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {HTMLElement} root the review screen, which this one shares a side column with
 * @param {{items:()=>Object[], urlOf:(id:string)=>string, request:(path:string, options?:Object)=>Promise<Object>, labelCents:(item:Object)=>number|undefined,
 *   ensureContact:(again?:boolean)=>Promise<boolean>, edit:(id:string)=>void, drawSide:()=>void, startPosting:(isLeft:()=>boolean)=>Promise<boolean>,
 *   finishPosting:(live:Object[], failed:Object[], desk?:Object)=>void}} desk
 * @returns {{draw:()=>void, drawResults:(results:{live:Object[], failed:Object[]}|null)=>void, cancel:()=>void}}
 */
export function createPostScreen(root, { items, urlOf, request, labelCents, ensureContact, edit, drawSide, startPosting, finishPosting }) {
    const look = root.querySelector('.bulk-look');
    look.innerHTML = LOOK;
    const [heading, lead, progress, , lines] = look.children;
    const confirmButton = root.querySelector('[data-bulk="confirm"]');
    let state = ''; // 'preparing': saving what's on screen, and can be left. 'posting': nothing may change
    let attempt = 0;

    const ready = () => items().filter((item) => !needs(item).length);

    function about(item) {
        const cents = labelCents(item);
        const size = item.size && `${CATEGORY_FIELDS[item.category.split('-')[1]]?.sizeLabel ? '' : 'Size '}${item.size}`;
        const condition = document.querySelector(`#condition option[value="${item.condition}"]`).textContent.trim();
        const isMany = item.quantity > 1;
        return [size, condition, isMany && `Quantity ${item.quantity}`, cents === undefined ? 'Prepaid label' : cents ? `Prepaid label ${money.format(cents / 100)}${isMany ? ' each' : ''}` : 'Ship it yourself'].filter(Boolean).join(' · ');
    }

    const priceOf = ({ price, quantity }) => `<strong>${money.format(price)}${quantity > 1 ? ' each' : ''}</strong>`;

    function draw() {
        if (state === 'posting') return;
        const all = items(), these = ready(), rest = all.length - these.length;
        heading.textContent = `Post ${listings(these.length)}?`;
        lead.textContent = `Buyers will see ${these.length === 1 ? 'it' : 'them'} right away.${rest ? ` Your other ${rest === 1 ? 'item stays' : `${rest} items stay`} here to finish.` : ''}`;
        const html = these.map((item) => `<li class="bulk-line-item"><img src="${escapeHtml(urlOf(item.photoIds[0]))}" alt=""><span><b>${escapeHtml(itemName(item, all))}</b><small>${escapeHtml(about(item))}</small></span>${priceOf(item)}<button type="button" class="bulk-quiet" data-edit="${item.id}" aria-label="Edit ${escapeHtml(itemName(item, all))}">Edit</button></li>`).join('');
        if (lines.drawn !== html) lines.innerHTML = lines.drawn = html; // Else the keyboard would lose its place
    }

    // Posting twice is safe, so a lost answer is simply asked for again
    async function postOne({ id, labelCost }) {
        for (let tries = 1; ; tries++) {
            const answer = await request(`/api/bulk/items/${id}/post`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ labelCost }), signal: AbortSignal.timeout?.(TIME_LIMIT) }).catch(() => null);
            if (answer?.ok || (answer && answer.status < 500 && answer.status !== 429) || tries === TRIES) return answer;
            await wait(1000 * tries);
        }
    }

    async function post() {
        const mine = ++attempt, isLeft = () => mine !== attempt;
        state = 'preparing';
        confirmButton.setAttribute('aria-disabled', 'true');
        confirmButton.textContent = 'Getting ready…';
        const isReady = await ensureContact() && !isLeft() && await startPosting(isLeft);
        if (isLeft()) return;
        if (!isReady) return stop();
        state = 'posting';
        // What the seller sees now is what gets posted, with what each label costs
        const batch = ready().map((item) => ({ id: item.id, name: itemName(item, items()), about: about(item), price: item.price, quantity: item.quantity, labelCost: labelCents(item) / 100 }));

        const live = [], failed = [];
        let newest, done = 0, contactAgain;
        const show = () => {
            confirmButton.textContent = `Posting ${Math.min(done + 1, batch.length)} of ${batch.length}…`;
            progress.textContent = `${confirmButton.textContent} Keep this page open.`;
        };
        show();
        const queue = [...batch];
        const worker = async () => {
            for (let one; (one = queue.shift());) {
                let answer = await postOne(one);
                const isLost = !answer || answer.status >= 500;
                if (answer?.code === 'contact') {
                    // This page thought the profile had them
                    contactAgain ??= ensureContact(true);
                    if (await contactAgain) answer = await postOne(one);
                }
                if (answer?.desk && !(newest?.rev >= answer.desk.rev)) newest = answer.desk;
                if (answer?.ok) live.push({ ...one, coverUrl: answer.listing.coverUrl });
                else failed.push({ ...one, isLost, message: `didn't post. ${(!isLost && answer.message) || 'Something went wrong on our side. Nothing is lost.'}` });
                done++;
                show();
            }
        };
        await Promise.all(Array.from({ length: AT_ONCE }, worker));
        // No answer came. If it's off the desk it was posted, and asking again gives its listing.
        if (!newest && failed.some(({ isLost }) => isLost)) newest = (await request('/api/bulk', { signal: AbortSignal.timeout?.(TIME_LIMIT) }).catch(() => null))?.desk;
        for (const one of failed.filter(({ id, isLost }) => isLost && !newest?.items.some((item) => item.id === id))) {
            const answer = newest && await postOne(one);
            if (!answer?.ok) Object.assign(one, { isUnsure: true, message: 'may be live already. Check My listings.' });
            else live.push({ ...failed.splice(failed.indexOf(one), 1)[0], coverUrl: answer.listing.coverUrl });
        }
        const inOrder = (list) => batch.flatMap(({ id }) => list.filter((one) => one.id === id));
        stop();
        finishPosting(inOrder(live), inOrder(failed), newest);
    }

    function stop() {
        attempt++;
        state = '';
        progress.textContent = '';
        confirmButton.removeAttribute('aria-disabled');
        drawSide();
    }

    function drawResults(results) {
        const box = root.querySelector('.bulk-done');
        box.hidden = !results;
        if (!results) return;
        const { live, failed } = results;
        box.innerHTML = `
            <h2 tabindex="-1">${live.length ? `${listings(live.length)} ${live.length === 1 ? 'is' : 'are'} live` : failed.every(({ isUnsure }) => isUnsure) ? 'Check your listings' : "Your listings didn't post"}</h2>
            ${failed.length ? `<div>${failed.map(({ name, message }) => `<p><b>${escapeHtml(name)}</b> ${escapeHtml(message)}</p>`).join('')}${ready().length ? '<button type="button" class="btn btn-secondary" data-bulk="post">Try again</button>' : ''}</div>` : ''}
            ${live.length ? `<ul>${live.map(({ id, name, about, price, quantity, coverUrl }) => `<li class="bulk-line-item"><img src="${escapeHtml(coverUrl)}" alt=""><span><b>${escapeHtml(name)}</b><small>${escapeHtml(about)}</small></span>${priceOf({ price, quantity })}<a class="bulk-quiet" href="/shop/product.html?id=${id}" target="_blank" aria-label="View listing, ${escapeHtml(name)}">View listing</a></li>`).join('')}</ul>` : ''}`;
    }

    root.addEventListener('click', (event) => {
        if (!state || (state === 'preparing' && event.target.closest('[data-bulk="back"]'))) return;
        event.preventDefault();
        event.stopPropagation();
    }, true);
    root.addEventListener('click', (event) => {
        const id = event.target.closest('[data-edit]')?.dataset.edit;
        if (id) edit(id);
        if (event.target.closest('[data-bulk="confirm"]')) post();
    });

    // The seller left while it was getting ready
    const cancel = () => { if (state === 'preparing') stop(); };

    return { draw, drawResults, cancel };
}

// Bulk upload: the seller opens each item, fixes its photos, fills in what's missing and ticks that it's right
import { kindOf, LIMITS, needs, noTo, sourceOf, yesTo } from '../core/bulkItem.js';
import { escapeHtml } from '../core/escapeHtml.js';
import { CATEGORY_FIELDS, sizeOptions } from '../core/listingShape.js';
import { initPhotoDrag } from './bulkDrag.js';
import { countPhotos, holdOrDrag, itemName, NEW, newItem } from './bulkGroup.js';

const LOOSE = 'loose'; // Where photos that aren't in an item are

const WARNING = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 3 2 21h20zM12 10v5M12 18v.5"/></svg>';
const TICK = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="m7 12 4 4 6-8"/></svg>';
const LEFT = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12H4M11 5l-7 7 7 7"/></svg>';

const SCREEN = `
    <div class="bulk-main">
    <div class="bulk-one-top"><button type="button" class="bulk-back" data-do="close">${LEFT}All items</button><span></span></div>
    <div class="bulk-done" hidden></div>
    <h2 class="bulk-count" tabindex="-1"></h2>
    <p>Your work saves as you go. Open an item to check it.</p>
    <div class="bulk-list"></div>
    <section class="bulk-loose" data-drop="${LOOSE}" data-name="photos that aren't in an item" hidden>
        <h3></h3>
        <div class="bulk-strip" data-strip="${LOOSE}"></div>
        <div class="bulk-picked"><p role="status"></p><div></div></div>
    </section>
    <div class="bulk-one-next"><button type="button" class="btn btn-primary" data-do="next"></button></div>
    </div>
    <div class="bulk-look" hidden></div>
    <aside class="bulk-side" aria-label="Totals and shipping"></aside>`;

const phone = matchMedia('(max-width: 640px)');

// The one-item form already has these lists, in the same words
const choices = (id) => document.getElementById(id).innerHTML;

// The category's own name is just "Sneakers"
const WHOSE = { men: "men's ", women: "women's " };
const SOURCES = { catalog: 'From catalog', tag: 'Read from tag', ai: 'AI suggestion' };
const PILLS = { found: 'Found, add details', maybe: 'Is this it?', review: '⚠ Needs review' };

// What we know about the item, above its photos
function note(item, coverUrl) {
    const { match, answer, why } = item;
    const box = (icon, title, text) => `<div class="bulk-about" tabindex="-1">${icon}<div><b>${title}</b> ${text}</div></div>`;
    const kind = kindOf(item);
    if (kind === 'found') {
        return box(TICK, answer === 'yes' ? 'You confirmed this product' : `Matched by style code ${escapeHtml(match.sku)}`,
            'We filled in the details. Check them, then add the condition and price. <button type="button" class="bulk-quiet" data-do="no">Not this product?</button>');
    }
    if (kind === 'maybe') {
        return `<div class="bulk-about bulk-maybe" tabindex="-1">
            <b>Is this it?</b> It looks like a match, but we couldn't read a style code to prove it. Similar colors are easy to mix up.
            <div class="bulk-compare">
                <figure><img src="${escapeHtml(coverUrl)}" alt=""><figcaption>Your photo</figcaption></figure>
                <figure>${match.image ? `<img src="${escapeHtml(match.image)}" alt="" data-catalog>` : NO_PICTURE}<figcaption>Catalog photo</figcaption></figure>
                <div><p><b>${escapeHtml(match.facts.title)}</b> Style code ${escapeHtml(match.sku)}</p>
                <button type="button" class="btn btn-primary" data-do="yes">Yes, that's it</button><button type="button" class="btn btn-secondary" data-do="no">No, it isn't</button></div>
            </div>
        </div>`;
    }
    if (answer === 'no') {
        return box(WARNING, `You said this isn't ${escapeHtml(match.facts.title || match.sku)}`,
            'Fill in the details below before you post. <button type="button" class="bulk-quiet" data-do="yes">It is this product</button>');
    }
    if (match) return box(WARNING, "The style code photo isn't in this item anymore", `So we can't be sure it's still ${escapeHtml(match.facts.title || match.sku)}. Check the details before you post.`);
    if (why) return box(WARNING, "We couldn't match this item", `${escapeHtml(why)} Check what we suggested and fill in the rest before you post.`);
    return box(WARNING, 'You made this item yourself', "We haven't looked it up, so fill in the details below before you post.");
}
const NO_PICTURE = '<span class="bulk-no-picture">No photo</span>';

const field = (id, name, label, control, wide) => `<div${wide ? ' class="bulk-wide"' : ''}><label for="bulk-${name}-${id}">${label}<i data-source="${name}"></i></label>${control}</div>`;

function form(item, optionalOpen) {
    const { id, category } = item;
    const input = (name, extra) => `<input id="bulk-${name}-${id}" data-field="${name}" ${extra}>`;
    const select = (name, options) => `<select id="bulk-${name}-${id}" data-field="${name}">${options}</select>`;
    const sizes = sizeOptions(category);
    const sizeLabel = CATEGORY_FIELDS[category.split('-')[1]]?.sizeLabel ?? 'Size';
    const size = !category ? field(id, 'size', 'Size', `<select id="bulk-size-${id}" disabled><option>Category first</option></select>`)
        : sizes.length ? field(id, 'size', sizeLabel, select('size', `<option value="">Select</option>${sizes.map((one) => `<option>${one}</option>`).join('')}`)
            + `<label class="bulk-check"><input type="checkbox" id="bulk-sizeOk-${id}" data-field="sizeOk"> This ${WHOSE[category.split('-')[0]] ?? ''}${sizeLabel.toLowerCase()} is right</label>`) : '';
    return `
        <div class="bulk-fields">
            ${field(id, 'title', 'Title', input('title', `maxlength="${LIMITS.title}" autocomplete="off"`), true)}
            ${field(id, 'brand', 'Brand', input('brand', `maxlength="${LIMITS.brand}" autocomplete="off" placeholder="Type a brand"`))}
            ${field(id, 'category', 'Category', select('category', choices('category').replace('Select a category', 'Select')))}
            ${size}
            ${field(id, 'condition', 'Condition', select('condition', choices('condition')))}
            ${field(id, 'price', 'Your price', input('price', 'type="number" min="0.01" step="0.01" inputmode="decimal" placeholder="$0"'))}
            ${field(id, 'quantity', 'How many?', input('quantity', `type="number" min="1" step="1" inputmode="numeric" aria-describedby="bulk-same-${id}"`) + `<p class="bulk-hint" id="bulk-same-${id}">Only count items that are exactly the same, including size, color and condition.</p>`)}
            ${field(id, 'description', 'Description', `<textarea id="bulk-description-${id}" data-field="description" maxlength="${LIMITS.description}" aria-describedby="bulk-hint-${id}"></textarea><p class="bulk-hint" id="bulk-hint-${id}">Add any flaws and what's included, like the box.</p>`, true)}
        </div>
        <details class="bulk-optional"${optionalOpen ? ' open' : ''}>
            <summary><b>Optional</b><span>Color, shipping</span></summary>
            <div class="bulk-fields">
                ${field(id, 'color', 'Color', select('color', choices('color')))}
                ${field(id, 'ship', 'Shipping', select('ship', '<option value="">Same as the batch</option><option value="prepaid">Hexxo prepaid label</option><option value="own">Ship it yourself</option>'))}
            </div>
        </details>
        ${kindOf(item) === 'review' ? `<label class="bulk-check"><input type="checkbox" id="bulk-checked-${id}" data-field="checked"> I checked these details and they match my item</label>` : ''}`;
}

/**
 * @param {HTMLElement} root
 * @param {{unsorted:()=>string[], looseCount:()=>number, items:()=>Object[], urlOf:(id:string)=>string, newId:()=>string, swap:(change:()=>void)=>void,
 *   arrange:(unsorted:string[], items:Object[], deleted?:string[])=>void, edited:()=>void, redraw:(focus:()=>void)=>void, toast:(text:string, undo?:()=>void)=>void,
 *   drawSide:()=>void, posted:()=>boolean}} desk
 *   edited: something in an item changed. redraw: draw whichever screen is showing, then focus
 * @returns {{enter:(id?:string)=>void, draw:()=>void, refresh:()=>void, sync:()=>void, settle:()=>void, bring:(id:string)=>void}}
 */
export function createReviewScreen(root, { unsorted, looseCount, items, urlOf, newId, swap, arrange, edited, redraw, toast, drawSide, posted }) {
    root.innerHTML = SCREEN;
    const find = (selector) => root.querySelector(selector);
    const list = find('.bulk-list');
    const cardOf = (id) => list.querySelector(`[data-item="${id}"]`);
    let open = ''; // the open item's id
    let optionalOpen = false;
    let selected = []; // Photos tapped, all in the same place
    let combining = false;
    let justMoved; // A timer, running for a moment after the page moves

    const photos = (ids, hasCover) => ids.map((id, i) => `<button type="button" class="bulk-photo${hasCover && !i ? ' bulk-first' : ''}" id="bulk-pick-${id}" data-pick="${id}" aria-label="Photo ${i + 1}${hasCover && !i ? ', cover' : ''}"><img src="${escapeHtml(urlOf(id))}" alt=""></button>`).join('');
    // The other items, as small buttons
    const others = (own, name) => items().filter(({ id }) => id !== own)
        .map((item) => `<button type="button" data-${name}="${item.id}"><img src="${escapeHtml(urlOf(item.photoIds[0]))}" alt=""><span>${escapeHtml(itemName(item, items()))}</span></button>`).join('');

    // What can be done with the photos tapped
    function drawPicked() {
        root.querySelectorAll('[data-strip]').forEach((strip) => {
            const own = strip.dataset.strip, isItem = own !== LOOSE;
            const ids = [...strip.children].map((one) => one.dataset.pick);
            const count = selected.filter((id) => ids.includes(id)).length;
            [...strip.children].forEach((one) => one.setAttribute('aria-pressed', selected.includes(one.dataset.pick)));
            const [text, actions] = strip.nextElementSibling.children;
            strip.nextElementSibling.classList.toggle('bulk-picking', !!count);
            text.textContent = count ? `${countPhotos(count)} selected`
                : !isItem ? `${holdOrDrag} onto an item, or tap the ones that go together.`
                : `${ids.length > 1 ? `${holdOrDrag} to change the order. The first one is your cover. ` : ''}Wrong photo? Tap it.`;
            const button = (attribute, label) => `<button type="button" class="btn btn-secondary" ${attribute}>${label}</button>`;
            const rest = others(own, 'move');
            const html = !count ? '' : `
                ${isItem ? button(`data-move="${LOOSE}"`, 'Take out') : ''}
                ${isItem && count === 1 && selected[0] !== ids[0] ? button('data-do="cover"', 'Make cover') : ''}
                ${isItem && count === ids.length ? '' : button(`data-move="${NEW}"`, 'New item')}
                <button type="button" class="bulk-quiet" data-do="delete">Delete</button>
                ${rest ? `<div class="bulk-others"><span>Or add to:</span>${rest}</div>` : ''}`;
            if (actions.drawn !== html) actions.innerHTML = actions.drawn = html; // Else the keyboard would lose its place
        });
    }

    function drawLoose() {
        const ids = unsorted(), strip = find('.bulk-loose .bulk-strip');
        if (ids.join() === [...strip.children].map((one) => one.dataset.pick).join()) return;
        drag.cancel(); // What was held may be gone
        find('.bulk-loose').hidden = !ids.length;
        find('.bulk-loose h3').textContent = `${countPhotos(ids.length)} ${ids.length === 1 ? "isn't" : "aren't"} in an item yet`;
        const focused = strip.contains(document.activeElement) && document.activeElement.id;
        strip.innerHTML = photos(ids);
        drawPicked();
        if (focused) document.getElementById(focused)?.focus({ preventScroll: true });
    }

    function card(item) {
        const isOpen = item.id === open;
        const box = document.createElement('article');
        box.className = 'bulk-item';
        box.dataset.item = item.id;
        box.classList.toggle('bulk-open-item', isOpen);
        if (!isOpen) {
            box.dataset.drop = item.id;
            box.dataset.name = itemName(item, items());
        }
        box.innerHTML = `
            <button type="button" class="bulk-row" id="bulk-row-${item.id}" data-do="toggle" aria-expanded="${isOpen}">
                <img alt=""><span><strong></strong><span class="bulk-need"></span></span><span class="bulk-pill"></span><span class="bulk-chevron"></span>
            </button>
            ${isOpen ? `<div class="bulk-body">
                ${note(item, urlOf(item.photoIds[0]))}
                <div class="bulk-strip" data-strip="${item.id}" data-sort>${photos(item.photoIds, true)}</div>
                <div class="bulk-picked"><p role="status"></p><div></div></div>
                ${form(item, optionalOpen)}
                <div class="bulk-foot"><button type="button" class="btn btn-secondary" id="bulk-combine-${item.id}" data-do="combining" aria-expanded="${combining}"${items().length > 1 ? '' : ' hidden'}>Combine items</button><button type="button" class="bulk-quiet" data-do="remove">Remove item</button><button type="button" class="btn btn-primary" data-do="next"></button></div>
                ${combining && items().length > 1 ? `<div class="bulk-combine"><b>Which item belongs with this one?</b><div class="bulk-others">${others(item.id, 'combine')}</div></div>` : ''}
            </div>` : ''}`;
        const cover = box.querySelector('.bulk-row img');
        cover.src = urlOf(item.photoIds[0]);
        cover.style.viewTransitionName = `bulk-photo-${item.photoIds[0]}`;
        box.querySelectorAll('[data-field]').forEach((control) => {
            const value = item[control.dataset.field];
            control.type === 'checkbox' ? control.checked = value : control.value = value ?? '';
        });
        return box;
    }

    function draw() {
        const focused = document.activeElement.id;
        drag.cancel();
        if (open && !items().some(({ id }) => id === open)) {
            open = '';
            if (history.state?.item) history.back(); // Its own step in the history is over too
        }
        root.classList.toggle('bulk-one', !!open);
        list.replaceChildren(...items().map(card));
        drawLoose();
        // Another tab may have deleted some, or moved them apart
        const stripOf = (id) => find(`[data-pick="${id}"]`)?.parentElement;
        selected = selected.filter(stripOf);
        selected = selected.filter((id, i, all) => stripOf(id) === stripOf(all[0]));
        refresh();
        drawPicked();
        if (focused && list.contains(document.getElementById(focused))) document.getElementById(focused).focus({ preventScroll: true });
    }

    // Only the words around the form, so what the seller is typing in stays put
    function refresh() {
        const all = items();
        drawLoose();
        find('.bulk-count').textContent = posted() ? `${all.length} left to finish` : `${all.length} item${all.length === 1 ? '' : 's'} from your photos`;
        find('.bulk-main').classList.toggle('bulk-none', !all.length); // Everything is posted
        find('.bulk-one-top span').textContent = `${all.findIndex(({ id }) => id === open) + 1} of ${all.length}`;
        all.forEach((item) => {
            const box = cardOf(item.id), missing = needs(item);
            if (!box) return; // Not drawn yet: swap runs later
            box.querySelector('strong').textContent = itemName(item, all);
            box.querySelector('.bulk-need').textContent = missing.length ? `Still needs: ${missing.join(', ')}` : 'Everything is filled in';
            const pill = box.querySelector('.bulk-pill');
            pill.textContent = missing.length ? PILLS[kindOf(item)] : 'Ready to post';
            pill.classList.toggle('bulk-ready', !missing.length);
            box.querySelectorAll('[data-source]').forEach((label) => { label.textContent = SOURCES[sourceOf(item, label.dataset.source)] ?? ''; });
            const sizeOk = box.querySelector('[data-field="sizeOk"]');
            if (sizeOk) {
                sizeOk.checked = item.sizeOk;
                sizeOk.parentElement.hidden = sourceOf(item, 'size') !== 'tag';
            }
        });
        root.querySelectorAll('[data-do="next"]').forEach((button) => { button.textContent = nextAfter(open) ? 'Next item' : 'Done'; });
        drawSide();
    }

    // The next one that still needs something, going round to the top
    function nextAfter(id) {
        const all = items(), at = all.findIndex((item) => item.id === id);
        return [...all.slice(at + 1), ...all.slice(0, Math.max(at, 0))].find((item) => needs(item).length)?.id;
    }

    // The second tap of a double tap would land on whatever has moved under the finger
    function settle() {
        clearTimeout(justMoved);
        justMoved = setTimeout(() => { justMoved = null; }, 400);
    }
    document.addEventListener('click', (event) => {
        if (!justMoved) return;
        event.preventDefault();
        event.stopPropagation();
    }, true);

    // Closing one shifts the page, so the one that matters is brought back into view
    function show(id) {
        const was = open;
        open = id;
        selected = [];
        combining = false;
        settle();
        swap(() => {
            draw();
            bring(id || was, id ? 'start' : 'nearest');
        });
    }
    function bring(id, block = 'start') {
        const box = cardOf(id);
        if (!box) return find('.bulk-count').focus();
        box.scrollIntoView({ block });
        box.querySelector('.bulk-row').focus({ preventScroll: true });
    }

    // On a phone an open item fills the screen, so it gets its own step for the Back button
    function go(id) {
        settle();
        if (!id) return history.state?.item ? history.back() : show('');
        if (history.state?.item) history.replaceState({ bulk: true, item: id }, '');
        else if (phone.matches) history.pushState({ bulk: true, item: id }, '');
        show(id);
    }

    // Back or Forward was pressed
    function sync() {
        const id = history.state?.item ?? '';
        if (id && !items().some((item) => item.id === id)) return history.back(); // It was removed
        if (id !== open) show(id);
    }
    // Turned upright with an item open
    phone.addEventListener('change', () => {
        if (phone.matches && open && !root.hidden && !history.state?.item) history.pushState({ bulk: true, item: open }, '');
    });

    // id: the item to open
    function enter(id) {
        optionalOpen = false;
        if (id && phone.matches) history.pushState({ bulk: true, item: id }, '');
        open = id ?? history.state?.item ?? (phone.matches ? '' : nextAfter('') ?? '');
        draw();
    }

    // Every photo move goes through here. Items are changed in place, so Undo puts the
    // photos back and keeps whatever was typed since.
    const place = (loose, piles, deleted) => arrange(loose, piles.map(([item, photoIds]) => Object.assign(item, { photoIds })), deleted);
    const pilesNow = () => items().map((item) => [item, item.photoIds]);
    function rearrange(loose, piles, text, { opens = open, deleted } = {}) {
        const before = [unsorted(), pilesNow()], was = open;
        const left = piles.filter(([, photoIds]) => photoIds.length); // An item with no photos is gone
        selected = [];
        combining = false;
        settle();
        place(loose, left, deleted);
        toast(text, () => {
            place(...before);
            redraw(() => cardOf(was)?.querySelector('.bulk-row').focus({ preventScroll: true }));
        });
        if (!left.length) return; // arrange went back to grouping
        const next = left.some(([{ id }]) => id === opens) ? opens : '';
        if (next !== open) return go(next);
        swap(() => {
            draw();
            // The button pressed is gone, so the keyboard would start over at the top of the page
            if (document.activeElement === document.body) (cardOf(open)?.querySelector('.bulk-row') ?? find('.bulk-count')).focus({ preventScroll: true });
        });
    }

    // opens: go to the item they went to, or stay here
    function move(chosen, target, opens) {
        const all = items(), loose = unsorted();
        const from = all.find(({ photoIds }) => photoIds.includes(chosen[0]));
        const ids = chosen.filter((id) => (from ? from.photoIds : loose).includes(id));
        const to = all.find(({ id }) => id === target);
        if (!ids.length || (!to && target !== NEW && target !== LOOSE)) return;
        if (target === LOOSE && looseCount() + ids.length > LIMITS.unsorted) return toast(`You can have up to ${LIMITS.unsorted} photos that aren't in an item.`);
        if (target !== LOOSE && (to?.photoIds.length ?? 0) + ids.length > LIMITS.photosPerItem) return toast(`An item can have up to ${LIMITS.photosPerItem} photos.`);
        if (target === NEW && all.length >= LIMITS.items) return toast(`You can have up to ${LIMITS.items} items waiting. Post or remove some first.`);
        if (target === NEW && from?.photoIds.length === ids.length) return toast('These are already an item of their own.');
        const without = (list) => list.filter((id) => !ids.includes(id));
        const piles = all.map((item) => [item, item === to ? [...item.photoIds, ...ids] : without(item.photoIds)]);
        if (target === LOOSE) return rearrange([...loose, ...ids], piles, `${countPhotos(ids.length)} taken out.`);
        const made = to ?? newItem(newId(), ids);
        if (!to) piles.push([made, ids]);
        rearrange(without(loose), piles, to ? `Added to ${itemName(to, all)}.` : 'New item made.', { opens: opens ? made.id : open });
    }

    function order(item, photoIds) {
        const text = photoIds[0] === item.photoIds[0] ? 'Order changed.' : 'Cover changed.';
        rearrange(unsorted(), pilesNow().map((pile) => (pile[0] === item ? [item, photoIds] : pile)), text);
    }

    function deletePhotos(ids) {
        const without = (list) => list.filter((id) => !ids.includes(id));
        rearrange(without(unsorted()), pilesNow().map(([item, photoIds]) => [item, without(photoIds)]), `${countPhotos(ids.length)} deleted.`, { deleted: ids });
    }

    // The other one's photos join this one, which keeps its details
    function combine(item, other) {
        if (item.photoIds.length + other.photoIds.length > LIMITS.photosPerItem) return toast(`An item can have up to ${LIMITS.photosPerItem} photos.`);
        const piles = pilesNow().filter(([one]) => one !== other).map((pile) => (pile[0] === item ? [item, [...item.photoIds, ...other.photoIds]] : pile));
        rearrange(unsorted(), piles, 'Items combined.');
    }

    function remove(item) {
        if (looseCount() + item.photoIds.length > LIMITS.unsorted) return toast(`You can have up to ${LIMITS.unsorted} photos that aren't in an item.`);
        rearrange([...unsorted(), ...item.photoIds], pilesNow().filter(([one]) => one !== item), 'Item removed. Its photos are kept.', { opens: '' });
    }

    // The seller's answer to "Is this it?"
    function answer(item, changes, text) {
        const before = { ...item };
        const showIt = () => {
            draw();
            const shown = cardOf(item.id)?.querySelector('.bulk-about') ?? find('.bulk-count');
            shown.focus({ preventScroll: true });
            shown.scrollIntoView({ block: 'nearest' }); // It is shorter now, so it may be above the screen
        };
        Object.assign(item, changes);
        const after = { ...item };
        settle();
        edited();
        swap(showIt);
        toast(text, () => {
            // Not what was typed since. The size goes with its category.
            const isSame = (name) => item[name] === after[name];
            const back = Object.keys(changes).filter((name) => (/^size/.test(name) ? isSame('category') : isSame(name)));
            back.forEach((name) => { item[name] = before[name]; });
            edited();
            redraw(showIt);
        });
    }

    const drag = initPhotoDrag(root, {
        urlOf,
        picked: (id) => (selected.includes(id) ? [...selected] : [id]),
        targets: (id) => [
            ...items().filter(({ photoIds }) => !photoIds.includes(id)).map((item) => ({ id: item.id, name: itemName(item, items()), url: urlOf(item.photoIds[0]) })),
            { id: NEW, name: 'New item' },
        ],
        onDrop: (ids, target) => move(ids, target, false),
        onSort: (photoIds) => order(items().find(({ id }) => id === open), photoIds),
    });

    root.addEventListener('click', (event) => {
        const button = event.target.closest('button');
        if (!button) return;
        const { pick, move: target, combine: other, do: action } = button.dataset;
        const id = button.closest('[data-item]')?.dataset.item ?? open;
        const item = items().find((one) => one.id === id);
        if (pick) {
            const here = [...button.parentElement.children].map((one) => one.dataset.pick);
            selected = selected.includes(pick) ? selected.filter((one) => one !== pick) : [...selected.filter((one) => here.includes(one)), pick];
            drawPicked();
        }
        if (target) move(selected, target, true);
        if (other) combine(item, items().find((one) => one.id === other));
        if (action === 'cover') order(item, [selected[0], ...item.photoIds.filter((one) => one !== selected[0])]);
        if (action === 'delete') deletePhotos(selected);
        if (action === 'combining') {
            combining = !combining;
            draw();
        }
        if (action === 'toggle') go(id === open ? '' : id);
        if (action === 'close') go('');
        if (action === 'next') go(nextAfter(open) ?? '');
        if (action === 'remove') remove(item);
        if (action === 'yes') answer(item, yesTo(item), 'Product confirmed.');
        if (action === 'no') answer(item, noTo(item), 'Match removed. Fill in the details yourself.');
    });

    root.addEventListener('input', ({ target }) => {
        const name = target.dataset.field;
        const item = items().find(({ id }) => id === target.closest('[data-item]')?.dataset.item);
        if (!name || !item) return;
        // Changed in place: an undo from before this keeps what was typed since
        if (name === 'checked' || name === 'sizeOk') item[name] = target.checked;
        else if (name === 'price') item.price = target.value !== '' && target.valueAsNumber >= 0 ? target.valueAsNumber : null;
        else if (name === 'quantity') item.quantity = Number.isSafeInteger(target.valueAsNumber) && target.valueAsNumber >= 1 ? target.valueAsNumber : null;
        else item[name] = target.value;
        if (name === 'size') item.sizeOk = true; // They picked it themselves
        if (name === 'category') {
            item.size = ''; // The same number can be a different size there
            draw(); // Each category has its own sizes
        }
        edited();
        refresh();
    });
    // The catalog's pictures are on someone else's site
    root.addEventListener('error', ({ target }) => { if (target.matches('[data-catalog]')) target.outerHTML = NO_PICTURE; }, true);
    root.addEventListener('toggle', (event) => { if (event.target.matches('.bulk-optional')) optionalOpen = event.target.open; }, true);

    return { enter, draw, refresh, sync, settle, bring };
}

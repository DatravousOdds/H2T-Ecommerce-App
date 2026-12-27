// Bulk upload: the seller opens each item, fills in what's missing and ticks that it's right
import { LIMITS, needs } from '../core/bulkItem.js';
import { escapeHtml } from '../core/escapeHtml.js';
import { CATEGORY_FIELDS, sizeOptions } from '../core/listingShape.js';
import { countPhotos, itemName } from './bulkGroup.js';

const WARNING = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 3 2 21h20zM12 10v5M12 18v.5"/></svg>';
const LEFT = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12H4M11 5l-7 7 7 7"/></svg>';

const SCREEN = `
    <div class="bulk-one-top"><button type="button" class="bulk-back" data-do="close">${LEFT}All items</button><span></span></div>
    <h2 tabindex="-1"></h2>
    <p>Your work saves as you go. Open an item to check it.</p>
    <p class="bulk-loose" hidden><span></span> <button type="button" class="btn btn-secondary" data-bulk="group">Group them</button></p>
    <div class="bulk-list"></div>
    <div class="bulk-one-next"><button type="button" class="btn" data-do="next"></button></div>`;

const phone = matchMedia('(max-width: 640px)');

// The one-item form already has these lists, in the same words
const choices = (id) => document.getElementById(id).innerHTML;

const field = (id, name, label, control, wide) => `<div${wide ? ' class="bulk-wide"' : ''}><label for="bulk-${name}-${id}">${label}</label>${control}</div>`;

function form({ id, category }, optionalOpen) {
    const input = (name, extra) => `<input id="bulk-${name}-${id}" data-field="${name}" ${extra}>`;
    const select = (name, options) => `<select id="bulk-${name}-${id}" data-field="${name}">${options}</select>`;
    const sizes = sizeOptions(category);
    const sizeLabel = CATEGORY_FIELDS[category.split('-')[1]]?.sizeLabel ?? 'Size';
    const size = !category ? field(id, 'size', 'Size', `<select id="bulk-size-${id}" disabled><option>Category first</option></select>`)
        : sizes.length ? field(id, 'size', sizeLabel, select('size', `<option value="">Select</option>${sizes.map((one) => `<option>${one}</option>`).join('')}`)) : '';
    return `
        <div class="bulk-fields">
            ${field(id, 'title', 'Title', input('title', `maxlength="${LIMITS.title}" autocomplete="off"`), true)}
            ${field(id, 'brand', 'Brand', input('brand', `maxlength="${LIMITS.brand}" autocomplete="off" placeholder="Type a brand"`))}
            ${field(id, 'category', 'Category', select('category', choices('category').replace('Select a category', 'Select')))}
            ${size}
            ${field(id, 'condition', 'Condition', select('condition', choices('condition')))}
            ${field(id, 'price', 'Your price', input('price', 'type="number" min="0.01" step="0.01" inputmode="decimal" placeholder="$0"'))}
            ${field(id, 'description', 'Description', `<textarea id="bulk-description-${id}" data-field="description" maxlength="${LIMITS.description}" aria-describedby="bulk-hint-${id}"></textarea><p class="bulk-hint" id="bulk-hint-${id}">Add any flaws and what's included, like the box.</p>`, true)}
        </div>
        <details class="bulk-optional"${optionalOpen ? ' open' : ''}>
            <summary><b>Optional</b><span>Color</span></summary>
            <div class="bulk-fields">${field(id, 'color', 'Color', select('color', choices('color')))}</div>
        </details>
        <label class="bulk-check"><input type="checkbox" id="bulk-checked-${id}" data-field="checked"> I checked these details and they match my item</label>`;
}

/**
 * @param {HTMLElement} root
 * @param {{unsorted:()=>string[], looseCount:()=>number, items:()=>Object[], urlOf:(id:string)=>string, swap:(change:()=>void)=>void,
 *   arrange:(unsorted:string[], items:Object[])=>void, edited:()=>void, toast:(text:string, undo?:()=>void)=>void}} desk
 *   edited: something in an item changed
 * @returns {{enter:()=>void, draw:()=>void, refresh:()=>void, sync:()=>void}}
 */
export function createReviewScreen(root, { unsorted, looseCount, items, urlOf, swap, arrange, edited, toast }) {
    root.innerHTML = SCREEN;
    const find = (selector) => root.querySelector(selector);
    const list = find('.bulk-list');
    const cardOf = (id) => list.querySelector(`[data-item="${id}"]`);
    let open = ''; // the open item's id
    let optionalOpen = false;
    let justMoved; // A timer, running for a moment after the page moves

    function card(item) {
        const isOpen = item.id === open;
        const box = document.createElement('article');
        box.className = 'bulk-item';
        box.dataset.item = item.id;
        box.classList.toggle('bulk-open-item', isOpen);
        box.innerHTML = `
            <button type="button" class="bulk-row" id="bulk-row-${item.id}" data-do="toggle" aria-expanded="${isOpen}">
                <img alt=""><span><strong></strong><span class="bulk-need"></span></span><span class="bulk-pill"></span><span class="bulk-chevron"></span>
            </button>
            ${isOpen ? `<div class="bulk-body">
                <div class="bulk-note-review">${WARNING}<div><b>You made this item yourself</b> We haven't looked it up, so fill in the details below before you post.</div></div>
                <div class="bulk-strip">${item.photoIds.map((id, i) => `<span><img src="${escapeHtml(urlOf(id))}" alt="Photo ${i + 1}">${i ? '' : '<b>Cover</b>'}</span>`).join('')}</div>
                ${form(item, optionalOpen)}
                <div class="bulk-foot"><button type="button" class="btn btn-secondary" data-do="remove">Remove item</button><button type="button" class="btn" data-do="next"></button></div>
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
        if (open && !items().some(({ id }) => id === open)) {
            open = '';
            if (history.state?.item) history.back(); // Its own step in the history is over too
        }
        root.classList.toggle('bulk-one', !!open);
        list.replaceChildren(...items().map(card));
        refresh();
        if (focused && list.contains(document.getElementById(focused))) document.getElementById(focused).focus({ preventScroll: true });
    }

    // Only the words around the form, so what the seller is typing in stays put
    function refresh() {
        const all = items(), loose = unsorted().length;
        find('h2').textContent = `${all.length} item${all.length === 1 ? '' : 's'} from your photos`;
        find('.bulk-loose').hidden = !loose;
        find('.bulk-loose span').textContent = `${countPhotos(loose)} ${loose === 1 ? "isn't" : "aren't"} in an item yet.`;
        find('.bulk-one-top span').textContent = `${all.findIndex(({ id }) => id === open) + 1} of ${all.length}`;
        all.forEach((item) => {
            const box = cardOf(item.id), missing = needs(item);
            if (!box) return; // Not drawn yet: swap runs later
            box.querySelector('strong').textContent = itemName(item, all);
            box.querySelector('.bulk-need').textContent = missing.length ? `Still needs: ${missing.join(', ')}` : 'Everything is filled in';
            const pill = box.querySelector('.bulk-pill');
            pill.textContent = missing.length ? '⚠ Needs review' : 'Ready to post';
            pill.classList.toggle('bulk-ready', !missing.length);
        });
        const current = all.find(({ id }) => id === open);
        root.querySelectorAll('[data-do="next"]').forEach((button) => {
            button.textContent = nextAfter(open) ? 'Next item' : 'Done';
            const isRed = !!current && !needs(current).length; // Red once there is nothing left to do here
            button.classList.toggle('btn-primary', isRed);
            button.classList.toggle('btn-secondary', !isRed);
        });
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
        settle();
        swap(() => {
            draw();
            const box = cardOf(id || was);
            if (!box) return find('h2').focus();
            box.scrollIntoView({ block: id ? 'start' : 'nearest' });
            box.querySelector('.bulk-row').focus({ preventScroll: true });
        });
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

    function enter() {
        optionalOpen = false;
        open = history.state?.item ?? (phone.matches ? '' : nextAfter('') ?? '');
        draw();
    }

    function remove(item) {
        if (looseCount() + item.photoIds.length > LIMITS.unsorted) return toast(`You can have up to ${LIMITS.unsorted} photos that aren't in an item.`);
        const at = items().indexOf(item);
        const rest = items().filter((one) => one !== item);
        arrange([...unsorted(), ...item.photoIds], rest);
        if (!rest.length) return toast('Item removed. Its photos are kept.');
        go('');
        toast('Item removed. Its photos are kept.', () => {
            const now = items();
            arrange(unsorted().filter((id) => !item.photoIds.includes(id)), [...now.slice(0, at), item, ...now.slice(at)]);
            swap(() => {
                draw();
                cardOf(item.id).querySelector('.bulk-row').focus({ preventScroll: true });
            });
        });
    }

    root.addEventListener('click', (event) => {
        const action = event.target.closest('[data-do]')?.dataset.do;
        if (!action) return;
        const id = event.target.closest('[data-item]')?.dataset.item ?? open;
        if (action === 'toggle') go(id === open ? '' : id);
        if (action === 'close') go('');
        if (action === 'next') go(nextAfter(open) ?? '');
        if (action === 'remove') remove(items().find((item) => item.id === id));
    });

    root.addEventListener('input', ({ target }) => {
        const name = target.dataset.field;
        const item = items().find(({ id }) => id === target.closest('[data-item]')?.dataset.item);
        if (!name || !item) return;
        // Changed in place: an undo from before this keeps what was typed since
        if (name === 'checked') item.checked = target.checked;
        else if (name === 'price') item.price = target.value !== '' && target.valueAsNumber >= 0 ? target.valueAsNumber : null;
        else item[name] = target.value;
        delete item.filled[name]; // It's the seller's own now
        if (name === 'category') {
            if (!sizeOptions(item.category).includes(item.size)) item.size = '';
            draw(); // Each category has its own sizes
        }
        edited();
        refresh();
    });
    root.addEventListener('toggle', (event) => { if (event.target.matches('.bulk-optional')) optionalOpen = event.target.open; }, true);

    return { enter, draw, refresh, sync };
}

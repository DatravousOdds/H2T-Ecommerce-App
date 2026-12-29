// Bulk upload: the seller puts photos that belong together into items by hand
import { LIMITS } from '../core/bulkItem.js';
import { initPhotoDrag } from './bulkDrag.js';

export const NEW = '+';
export const holdOrDrag = matchMedia('(pointer: coarse)').matches ? 'Hold and drag a photo' : 'Drag a photo';

const SCREEN = `
    <h2 tabindex="-1">Which photos go together?</h2>
    <p>Tap every photo of one item, then press the red button. Repeat for each item. <strong hidden>Missed one? ${holdOrDrag} onto its item.</strong></p>
    <section class="bulk-items"><h3></h3><div class="bulk-piles"></div></section>
    <section class="bulk-left"><h3></h3><div class="bulk-grid"></div></section>
    <div class="bulk-choice">
        <b role="status"></b>
        <button type="button" class="bulk-clear">Clear</button>
        <button type="button" class="btn btn-primary">Make this an item</button>
        <button type="button" class="btn" data-bulk="review"></button>
    </div>`;

export const countPhotos = (count) => `${count} photo${count === 1 ? '' : 's'}`;
export const itemName = (item, items) => item.title.trim() || `Item ${items.indexOf(item) + 1}`;

// Nothing about it is known yet, so it needs the seller's review before posting
export const newItem = (id, photoIds) => ({
    id, photoIds, title: '', brand: '', category: '', color: '', size: '', condition: '', price: null, quantity: 1, description: '',
    ship: '', answer: null, sizeOk: false, checked: false, match: null, filled: {}, why: '',
});

/**
 * @param {HTMLElement} root
 * @param {{unsorted:()=>string[], looseCount:()=>number, items:()=>Object[], urlOf:(id:string)=>string, newId:()=>string, swap:(change:()=>void)=>void,
 *   arrange:(unsorted:string[], items:Object[])=>void, toast:(text:string, undo?:()=>void)=>void}} desk
 * @returns {{draw:()=>void}}
 */
export function createGroupScreen(root, { unsorted, looseCount, items, urlOf, newId, swap, arrange, toast }) {
    root.innerHTML = SCREEN;
    const find = (selector) => root.querySelector(selector);
    const [piles, grid, choice, clear, make, done] = ['.bulk-piles', '.bulk-grid', '.bulk-choice b', '.bulk-clear', '.btn-primary', '[data-bulk="review"]'].map(find);
    let selected = []; // In the order tapped: the first one becomes the cover
    let justChanged; // A timer, running for a moment after each change

    function picture(id) {
        const image = Object.assign(new Image(), { src: urlOf(id), alt: '' });
        image.style.viewTransitionName = `bulk-photo-${id}`; // So it glides to its new place
        return image;
    }

    function pile(item) {
        const name = itemName(item, items());
        const box = document.createElement('div');
        box.className = 'bulk-pile-box';
        box.dataset.drop = item.id;
        box.dataset.name = name;
        box.innerHTML = '<div class="bulk-pile-photos"></div><b></b><small></small><button type="button" class="btn btn-secondary"></button>';
        box.firstChild.append(...item.photoIds.slice(0, 4).map(picture));
        box.querySelector('b').textContent = name;
        box.querySelector('small').textContent = countPhotos(item.photoIds.length);
        return box;
    }

    function draw() {
        const left = unsorted(), all = items();
        const focused = document.activeElement.dataset.pick;
        drag.cancel(); // What was held may be gone
        selected = selected.filter((id) => left.includes(id));
        find('p strong').hidden = find('.bulk-items').hidden = !all.length;
        find('.bulk-items h3').textContent = `Your items (${all.length})`;
        piles.replaceChildren(...all.map(pile));
        find('.bulk-left').hidden = !left.length;
        find('.bulk-left h3').textContent = `${countPhotos(left.length)} left`;
        grid.replaceChildren(...left.map((id, i) => {
            const photo = document.createElement('button');
            photo.type = 'button';
            photo.className = 'bulk-photo';
            photo.dataset.pick = id;
            photo.setAttribute('aria-label', `Photo ${i + 1}`);
            photo.append(picture(id));
            return photo;
        }));
        drawChoice();
        if (focused) grid.querySelector(`[data-pick="${focused}"]`)?.focus({ preventScroll: true });
    }

    function drawChoice() {
        const count = selected.length, left = unsorted().length, all = items();
        grid.childNodes.forEach((photo) => photo.setAttribute('aria-pressed', selected.includes(photo.dataset.pick)));
        piles.childNodes.forEach((box) => {
            const button = box.querySelector('button');
            button.textContent = count ? '+ Add here' : 'Ungroup';
            button.setAttribute('aria-label', count ? `Add selected photos to ${box.dataset.name}` : `Ungroup ${box.dataset.name}`);
        });
        const text = count > LIMITS.photosPerItem ? `Up to ${LIMITS.photosPerItem} photos per item`
            : count ? `${countPhotos(count)} selected`
            : !left ? 'All photos are sorted'
            : all.length ? "Tap the next item's photos" : 'Tap photos of the same item';
        if (choice.textContent !== text) choice.textContent = text;
        clear.hidden = make.hidden = !count;
        make.disabled = count > LIMITS.photosPerItem;
        done.hidden = count || !all.length;
        done.textContent = left ? "I'm done" : 'Add details';
        done.classList.toggle('btn-primary', !left);
        done.classList.toggle('btn-secondary', !!left);
    }

    // Every change goes through here, and can be undone until the next one
    function change(nextUnsorted, nextItems, text, focus) {
        const before = [unsorted(), items()];
        const redraw = (...arrangement) => {
            arrange(...arrangement); // Now, not in swap: that runs later, when this could be out of date
            clearTimeout(justChanged);
            justChanged = setTimeout(() => { justChanged = null; }, 500);
            swap(() => {
                draw();
                (focus() ?? find('h2')).focus({ preventScroll: true });
            });
        };
        redraw(nextUnsorted, nextItems);
        toast(text, () => redraw(...before));
    }

    function move(chosen, target) {
        const all = items(), left = unsorted();
        const ids = chosen.filter((id) => left.includes(id)); // Another tab, or a first click, may have moved them
        if (!ids.length) return;
        const item = target === NEW ? null : all.find(({ id }) => id === target);
        if (target !== NEW && !item) return;
        if (ids.length + (item?.photoIds.length ?? 0) > LIMITS.photosPerItem) return toast(`An item can have up to ${LIMITS.photosPerItem} photos.`);
        if (!item && all.length >= LIMITS.items) return toast(`You can have up to ${LIMITS.items} items waiting. Post or ungroup some first.`);
        const changed = item ? { ...item, photoIds: [...item.photoIds, ...ids] } : newItem(newId(), ids);
        const next = item ? all.map((one) => (one === item ? changed : one)) : [...all, changed];
        const name = itemName(changed, next);
        selected = selected.filter((id) => !ids.includes(id));
        change(left.filter((id) => !ids.includes(id)), next, item ? `Added to ${name}.` : `${name} made.`, () => {
            const box = piles.querySelector(`[data-drop="${changed.id}"]`);
            box?.classList.add('bulk-got');
            box?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            return grid.firstChild;
        });
    }

    function ungroup(id) {
        const item = items().find((one) => one.id === id);
        const next = [...unsorted(), ...item.photoIds];
        if (looseCount() + item.photoIds.length > LIMITS.unsorted) return toast(`You can have up to ${LIMITS.unsorted} photos that aren't in an item.`);
        change(next, items().filter((one) => one !== item), 'Photos put back.', () => grid.querySelector(`[data-pick="${item.photoIds[0]}"]`) ?? grid.firstChild);
    }

    root.addEventListener('click', (event) => {
        const photo = event.target.closest('[data-pick]')?.dataset.pick;
        if (photo) {
            selected = selected.includes(photo) ? selected.filter((id) => id !== photo) : [...selected, photo];
            return drawChoice();
        }
        const button = event.target.closest('button');
        if (button === done && justChanged) return event.stopPropagation(); // A double click on "Make this an item" ends here
        const box = button?.closest('[data-drop]')?.dataset.drop;
        if (box && selected.length) move(selected, box);
        else if (box && !justChanged) ungroup(box); // A double click on "+ Add here" ends on this button
        if (button === make) move(selected, NEW);
        if (button === clear) {
            selected = [];
            drawChoice();
            grid.firstChild.focus({ preventScroll: true });
        }
    });

    const drag = initPhotoDrag(root, {
        urlOf,
        picked: (id) => (selected.includes(id) ? [...selected] : [id]),
        targets: () => [
            ...items().map((item) => ({ id: item.id, name: itemName(item, items()), url: urlOf(item.photoIds[0]) })),
            { id: NEW, name: 'New item' },
        ],
        onDrop: move,
    });

    return { draw };
}

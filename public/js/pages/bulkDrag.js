// Drag a photo onto an item, or to a new place among its own. Pointer events, because the browser's own drag and
// drop doesn't work with a finger. Everything it does can also be done by tapping.
const HOLD = 260; // A finger has to rest this long first, or it's a scroll

/**
 * Photos are the elements in root with data-pick="photo id"; places to drop are those with data-drop="id".
 * Photos inside an element with data-sort can be put in a different order; the first has the class bulk-first.
 * @param {HTMLElement} root
 * @param {{urlOf:(id:string)=>string, picked:(id:string)=>string[], targets:(id:string)=>{id:string, name:string, url?:string}[],
 *   onDrop:(ids:string[], target:string)=>void, onSort?:(ids:string[])=>void}} host  picked says which photos go along with the one held
 * @returns {{cancel:()=>void}}
 */
export function initPhotoDrag(root, { urlOf, picked, targets, onDrop, onSort }) {
    let held = null;
    let muted = false;

    const box = (className) => Object.assign(document.createElement('div'), { className });
    const image = (url) => Object.assign(new Image(), { src: url, alt: '' });

    // Slid into place with CSS order, so the finger never loses the element it's holding
    function arrange(order) {
        if (order.join() === held.order.join()) return;
        const photos = order.map((id) => held.strip.querySelector(`[data-pick="${id}"]`));
        const before = photos.map((one) => [one.offsetLeft, one.offsetTop]);
        held.order = order;
        photos.forEach((one, i) => {
            one.style.order = i;
            one.classList.toggle('bulk-first', !i);
        });
        if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        photos.forEach((one, i) => {
            const x = before[i][0] - one.offsetLeft, y = before[i][1] - one.offsetTop;
            if (x || y) one.animate([{ transform: `translate(${x}px, ${y}px)` }, {}], { duration: 180, easing: 'ease-out' });
        });
    }

    function sort() {
        const { x, y, strip, order, start, ids, id, onDock } = held;
        const area = strip.getBoundingClientRect(), left = x - area.x, top = y - area.y;
        // Over the panel or an item, or well outside: letting go here doesn't change the order
        if (held.over || onDock || left < -30 || top < -30 || left > area.width + 30 || top > area.height + 30) return arrange(start);
        const hit = [...strip.children].find((one) => left >= one.offsetLeft && left <= one.offsetLeft + one.offsetWidth && top >= one.offsetTop && top <= one.offsetTop + one.offsetHeight)?.dataset.pick;
        if (!hit || ids.includes(hit)) return;
        const rest = order.filter((one) => !ids.includes(one));
        const at = rest.indexOf(hit) + (order.indexOf(hit) > order.indexOf(id) ? 1 : 0);
        arrange([...rest.slice(0, at), ...start.filter((one) => ids.includes(one)), ...rest.slice(at)]);
    }

    function lift() {
        held.ids = picked(held.id);
        const photo = root.querySelector(`[data-pick="${held.id}"]`);
        held.from = photo.closest('[data-drop]')?.dataset.drop;
        held.strip = photo.closest('[data-sort]');
        held.start = held.order = held.strip && [...held.strip.children].map((one) => one.dataset.pick);
        held.hint = held.strip ? 'Or drop into another item' : 'Drop into';
        held.ids.forEach((id) => root.querySelector(`[data-pick="${id}"]`)?.classList.add('bulk-lifted'));
        document.body.classList.add('bulk-dragging');

        held.ghost = box('bulk-ghost');
        held.ghost.append(image(urlOf(held.id)));
        if (held.ids.length > 1) held.ghost.append(Object.assign(document.createElement('b'), { textContent: held.ids.length }));

        // Every item within reach, however far the page is scrolled
        held.dock = box('bulk-dock');
        held.dock.append(Object.assign(document.createElement('p'), { textContent: held.hint }), box('bulk-dock-items'));
        held.dock.lastChild.append(...targets(held.id).map(({ id, name, url }) => {
            const place = box('bulk-dock-item');
            place.dataset.drop = id;
            place.dataset.name = name;
            place.append(url ? image(url) : Object.assign(box('bulk-dock-new'), { textContent: '+' }), Object.assign(document.createElement('span'), { textContent: name }));
            return place;
        }));
        document.body.append(held.dock, held.ghost);
        if (held.strip) {
            held.strip.classList.add('bulk-sorting');
            // At the bottom when that covers less of the photos being put in order
            const area = held.strip.getBoundingClientRect(), tall = held.dock.offsetHeight + 20;
            held.dock.classList.toggle('bulk-low', Math.max(0, area.bottom - innerHeight + tall) < Math.max(0, tall - area.top));
        }
        navigator.vibrate?.(12);
        follow();
    }

    function follow() {
        const { x, y, touch, ghost, dock } = held;
        ghost.style.transform = `translate(${x - 46}px, ${y - (touch ? 88 : 46)}px)`; // Above a finger, not under it
        // Until it moves, the panel may simply have opened under the finger
        const under = document.elementFromPoint(x, y);
        held.onDock = dock.contains(under);
        const place = held.moved ? under?.closest('[data-drop]') : null;
        const over = place?.dataset.drop === held.from ? null : place;
        const wasOver = held.over;
        held.over = over;
        if (held.strip && held.moved) {
            sort();
            ghost.classList.toggle('bulk-ghost-first', !over && !held.onDock && held.ids.includes(held.order[0]));
        }
        if (over == wasOver) return;
        wasOver?.classList.remove('bulk-target');
        over?.classList.add('bulk-target');
        ghost.classList.toggle('bulk-small', !!over);
        dock.firstChild.textContent = over ? `Drop into ${over.dataset.name}` : held.hint;
    }

    function end(cancelled) {
        if (!held) return;
        const { id, timer, ghost, dock, ids, over, moved, strip, start, order } = held;
        const sorted = !cancelled && !over && strip && order.join() !== start.join();
        if (strip && !sorted) arrange(start);
        held = null;
        clearTimeout(timer);
        if (!ghost) return;
        ghost.remove();
        dock.remove();
        strip?.classList.remove('bulk-sorting');
        over?.classList.remove('bulk-target');
        document.body.classList.remove('bulk-dragging');
        root.querySelectorAll('.bulk-lifted').forEach((one) => one.classList.remove('bulk-lifted'));
        // Held but never moved is a slow tap. Not every phone sends a click after one, so send it here.
        if (!moved && !cancelled) root.querySelector(`[data-pick="${id}"]`)?.click();
        muted = true; // Letting go can also count as a click
        if (over && !cancelled) onDrop(ids, over.dataset.drop);
        if (sorted) onSort(order);
    }

    root.addEventListener('pointerdown', (event) => {
        const photo = event.target.closest('[data-pick]');
        if (!photo || event.button || !event.isPrimary) return;
        const touch = event.pointerType !== 'mouse';
        held = { id: photo.dataset.pick, x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY, touch };
        if (touch) held.timer = setTimeout(lift, HOLD);
    });
    addEventListener('pointermove', (event) => {
        if (!held || !event.isPrimary) return;
        held.x = event.clientX;
        held.y = event.clientY;
        const far = Math.hypot(held.x - held.startX, held.y - held.startY) > 7;
        if (held.ghost) {
            held.moved ||= far;
            follow();
        } else if (far) {
            held.moved = true;
            held.touch ? end(true) : lift();
        }
    });
    const letGo = (cancelled) => {
        end(cancelled);
        setTimeout(() => { muted = false; }, 60);
    };
    addEventListener('pointerup', (event) => { if (event.isPrimary) letGo(); });
    addEventListener('pointercancel', () => letGo(true));
    addEventListener('keydown', (event) => { if (event.key === 'Escape') end(true); });
    root.addEventListener('touchmove', (event) => { if (held?.ghost) event.preventDefault(); }, { passive: false });
    root.addEventListener('contextmenu', (event) => { if (held?.touch) event.preventDefault(); });
    root.addEventListener('dragstart', (event) => event.preventDefault());
    addEventListener('click', (event) => {
        if (!muted) return;
        event.stopPropagation();
        event.preventDefault();
    }, true);

    return { cancel: () => end(true) };
}

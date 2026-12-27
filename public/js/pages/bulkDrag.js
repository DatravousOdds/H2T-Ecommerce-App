// Drag a photo onto an item. Pointer events, because the browser's own drag and
// drop doesn't work with a finger. Everything it does can also be done by tapping.
const HOLD = 260; // A finger has to rest this long first, or it's a scroll

/**
 * Photos are the elements in root with data-pick="photo id"; places to drop are those with data-drop="id".
 * @param {HTMLElement} root
 * @param {{urlOf:(id:string)=>string, picked:(id:string)=>string[], targets:()=>{id:string, name:string, url?:string}[],
 *   onDrop:(ids:string[], target:string)=>void}} host  picked says which photos go along with the one held
 * @returns {{cancel:()=>void}}
 */
export function initPhotoDrag(root, { urlOf, picked, targets, onDrop }) {
    let held = null;
    let muted = false;

    const box = (className) => Object.assign(document.createElement('div'), { className });
    const image = (url) => Object.assign(new Image(), { src: url, alt: '' });

    function lift() {
        held.ids = picked(held.id);
        held.ids.forEach((id) => root.querySelector(`[data-pick="${id}"]`)?.classList.add('bulk-lifted'));
        document.body.classList.add('bulk-dragging');

        held.ghost = box('bulk-ghost');
        held.ghost.append(image(urlOf(held.id)));
        if (held.ids.length > 1) held.ghost.append(Object.assign(document.createElement('b'), { textContent: held.ids.length }));

        // Every item within reach, however far the page is scrolled
        held.dock = box('bulk-dock');
        held.dock.append(Object.assign(document.createElement('p'), { textContent: 'Drop into' }), box('bulk-dock-items'));
        held.dock.lastChild.append(...targets().map(({ id, name, url }) => {
            const place = box('bulk-dock-item');
            place.dataset.drop = id;
            place.dataset.name = name;
            place.append(url ? image(url) : Object.assign(box('bulk-dock-new'), { textContent: '+' }), Object.assign(document.createElement('span'), { textContent: name }));
            return place;
        }));
        document.body.append(held.dock, held.ghost);
        navigator.vibrate?.(12);
        follow();
    }

    function follow() {
        const { x, y, touch, ghost, dock } = held;
        ghost.style.transform = `translate(${x - 46}px, ${y - (touch ? 88 : 46)}px)`; // Above a finger, not under it
        // Until it moves, the panel may simply have opened under the finger
        const over = held.moved ? document.elementFromPoint(x, y)?.closest('[data-drop]') : null;
        if (over == held.over) return;
        held.over?.classList.remove('bulk-target');
        over?.classList.add('bulk-target');
        held.over = over;
        ghost.classList.toggle('bulk-small', !!over);
        dock.firstChild.textContent = over ? `Drop into ${over.dataset.name}` : 'Drop into';
    }

    function end(cancelled) {
        if (!held) return;
        const { id, timer, ghost, dock, ids, over, moved } = held;
        held = null;
        clearTimeout(timer);
        if (!ghost) return;
        ghost.remove();
        dock.remove();
        over?.classList.remove('bulk-target');
        document.body.classList.remove('bulk-dragging');
        root.querySelectorAll('.bulk-lifted').forEach((one) => one.classList.remove('bulk-lifted'));
        // Held but never moved is a slow tap. Not every phone sends a click after one, so send it here.
        if (!moved && !cancelled) root.querySelector(`[data-pick="${id}"]`)?.click();
        muted = true; // Letting go can also count as a click
        if (over && !cancelled) onDrop(ids, over.dataset.drop);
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

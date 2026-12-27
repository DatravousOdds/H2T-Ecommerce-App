// Bulk upload on the listing page: the card that opens it, adding photos, and saving.
// Putting photos into items is in bulkGroup.js, filling in their details in bulkReview.js, and posting them in bulkPost.js.
// seller.js loads this last, so nothing here can stop the one-item form.
import { auth, collection, db, doc } from '../api/firebase-client.js';
import { LIMITS, needs } from '../core/bulkItem.js';
import { photoProblem, shrinkPhoto } from '../core/photoFiles.js';
import { createGroupScreen } from './bulkGroup.js';
import { createPostScreen } from './bulkPost.js';
import { createReviewScreen } from './bulkReview.js';
import { createBatchSide } from './bulkSide.js';

const SAVE_DELAY = 800;
const UPLOADS_AT_ONCE = 4; // the server refuses a 9th
const UPLOAD_TRIES = 3;
const HASHES = { add: '#bulk', group: '#bulk-group', review: '#bulk-review', post: '#bulk-post' }; // Each screen's address
const TOAST_MS = 6000;

const PICTURES = ['dunk.jpg', 'blackTee.jpg', 'jordan.jpg', 'tag.svg', 'kaws.jpg'];
const pictures = (names) => names.map((name) => `<img src="/images/bulk/${name}" alt="">`).join('');

const CARD = `
    <span class="bulk-pile" aria-hidden="true">${pictures(PICTURES.slice(0, 4))}</span>
    <span class="bulk-card-text"><strong>Selling more than one thing?</strong> <span>Add all your photos at once. We'll sort them into listings.</span></span>
    <span class="bulk-card-go"><span>Bulk upload</span><svg width="44" height="44" viewBox="-10 -10 44 44" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12h16M13 5l7 7-7 7"/></svg></span>`;

const SCREEN = `
    <button type="button" class="bulk-back"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12H4M11 5l-7 7 7 7"/></svg><span></span></button>
    <p class="bulk-message" role="alert"></p>
    <input type="file" class="bulk-input" multiple accept="image/*" hidden>
    <div class="bulk-start">
        <p class="bulk-waiting" hidden><span></span> <button type="button" class="btn btn-secondary" data-bulk="group">See your items</button></p>
        <div class="bulk-drop">
            <div class="bulk-drop-text">
                <h2 tabindex="-1">Drop all your photos in at once</h2>
                <p>We'll sort them into items, look each one up, and fill in what we find. You check it and set your prices.</p>
                <button type="button" class="btn btn-primary" data-bulk="add">Add photos</button>
            </div>
            <div class="bulk-fan" aria-hidden="true">${pictures(PICTURES)}</div>
        </div>
        <div class="bulk-promo"></div>
        <ul class="bulk-facts">
            <li><strong>${LIMITS.unsorted} photos</strong> Up to 10 items, ${LIMITS.photosPerItem} photos each</li>
            <li><strong>Shoot the tag</strong> A size tag or box label gives the surest match</li>
            <li><strong>3 free batches a month</strong> Resets on the 1st</li>
        </ul>
        <p class="bulk-note">Google's AI reads your photos to group them and find the product. Please keep faces and addresses out of them.</p>
    </div>
    <div class="bulk-added" hidden>
        <h2 tabindex="-1"></h2>
        <p>Any order is fine. We'll work out what goes together.</p>
        <div class="bulk-tray"><button type="button" class="bulk-more" data-bulk="add"><span aria-hidden="true">+</span>Add more</button></div>
        <div class="bulk-bar">
            <button type="button" class="btn btn-secondary" data-bulk="clear">Start over</button>
            <p role="status"></p>
            <button type="button" class="btn btn-primary" data-bulk="group">Sort my photos</button>
        </div>
    </div>
    <div class="bulk-group" hidden></div>
    <div class="bulk-review" hidden></div>
    <div class="bulk-toast" role="status"><span></span><button type="button" hidden>Undo</button></div>`;

// Throws when no answer came back, or only part of one. Some refusals, like one for a file that is too big, aren't JSON.
let seller;
async function request(path, options = {}) {
    seller ??= auth.currentUser.uid;
    // Logging in from another tab changes who this one speaks for
    if (auth.currentUser.uid !== seller) return { ok: false, status: 400, message: 'You switched accounts. Refresh the page to keep going.' };
    const token = await auth.currentUser.getIdToken(); // Asked for each time: one lasts an hour
    const response = await fetch(path, { ...options, headers: { Authorization: `Bearer ${token}`, ...options.headers } });
    const answer = await response.json().catch((error) => {
        if (response.ok) throw error;
        return {};
    });
    return { ...answer, ok: response.ok, status: response.status };
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @param {(again?:boolean)=>Promise<boolean>} ensureContact  saves the name and phone in #seller-contact, or says what is missing */
export async function initBulkUpload(ensureContact) {
    const first = await request('/api/bulk');
    if (!first.ok || !first.desk) return; // Bulk upload is switched off

    const form = document.querySelector('.listing-layout');
    const promo = document.getElementById('zeroFeePromo');
    const promoHome = document.createComment('promo');
    const contact = document.getElementById('seller-contact');
    const contactHome = document.createComment('contact');

    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'bulk-card';
    card.innerHTML = CARD;
    const root = document.createElement('div');
    root.className = 'bulk';
    root.hidden = true;
    root.innerHTML = SCREEN;
    form.before(card, root);

    const find = (selector) => root.querySelector(selector);
    const [input, start, added, tray, more, message, group, review, toast] = ['.bulk-input', '.bulk-start', '.bulk-added', '.bulk-tray', '.bulk-more', '.bulk-message', '.bulk-group', '.bulk-review', '.bulk-toast'].map(find);
    const say = (text) => { message.textContent = text; };

    // ---- The desk: what the server keeps for this seller ----

    // Every photo here, by id. state: waiting, sending, done or failed. kept: the server has it on the desk.
    // deleted: by the seller, and only here for Undo.
    const all = new Map();
    let rev, ship, items; // An item holds only its photos' ids
    let photos; // Those not in an item
    read(first.desk);
    let changed = false; // something the server hasn't been sent
    let pending = null; // sent, not answered
    let sending = null; // the save on its way
    let posting = false; // The server changes the desk then, so nothing is saved or edited here
    let results = null; // What the last posting did, until the seller leaves
    let refused = false; // the last save was turned down, so what's on screen isn't saved
    let failures = 0;
    let timer = null;

    function saveSoon() {
        changed = true;
        // An unanswered save picks this up when it's done. A timer already running isn't restarted:
        // photos that keep finishing would put the save off until the last one.
        if (pending || timer || posting) return;
        timer = setTimeout(save, SAVE_DELAY);
    }

    function save() {
        timer = null;
        if (!sending && (pending || changed)) sending = sendDesk().finally(() => { sending = null; });
        return sending;
    }
    // True once the server has everything on screen. False when it couldn't be saved, or another tab changed it.
    async function saveAll() {
        const before = adopted;
        while (changed || pending) {
            clearTimeout(timer);
            await save();
            if (failures || refused) return false;
        }
        return !refused && adopted === before;
    }

    async function sendDesk() {
        if (!pending) {
            const unsorted = photos.filter(({ state }) => state === 'done').map(({ id }) => id);
            // Only what a seller may change
            const plain = items.map(({ match, filled, why, ...item }) => item);
            pending = { ids: new Set([...unsorted, ...items.flatMap(({ photoIds }) => photoIds)]), body: JSON.stringify({ rev, ship, unsorted, items: plain }) };
            changed = false;
        }
        const answer = await request('/api/bulk', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: pending.body }).catch(() => null);

        if (answer?.ok || answer?.status === 400 || answer?.status === 409) {
            if (failures) say('');
            failures = 0;
            const { ids } = pending;
            pending = null;
            refused = answer.status === 400;
            if (answer.ok) {
                rev = answer.desk.rev;
                all.forEach((photo) => { if (ids.has(photo.id)) photo.kept = true; });
            } else {
                const isPosted = results?.failed.some(({ id, isUnsure }) => isUnsure && !answer.desk?.items.some((item) => item.id === id));
                if (answer.desk) adopt(answer.desk);
                say(answer.status === 409 && isPosted ? 'Some of your items were already posted. Check My listings.' : answer.message);
            }
            if (changed) saveSoon();
        } else {
            // It may have been saved with only the answer lost, so exactly the same is sent again.
            // Newer changes sent now would look like they came from another tab.
            failures++;
            say("We can't save right now. We'll keep trying, so leave this page open.");
            timer = setTimeout(save, Math.min(30000, 1000 * 2 ** failures));
        }
        draw();
    }

    // The desk as the server has it. Links to the photos stay out of the items: sent
    // back, they would take a full desk over the server's size limit.
    function read(desk) {
        const known = ({ id, url }) => {
            if (!all.has(id)) newPhoto({ id, url, state: 'done' });
            all.get(id).kept = true;
            return all.get(id);
        };
        ({ rev, ship } = desk);
        photos = desk.unsorted.map(known);
        items = desk.items.map(({ photos: its, ...item }) => {
            its.forEach(known);
            return item;
        });
    }

    // The server's desk, plus photos added here that it doesn't have
    let adopted = 0;
    function take(desk) {
        adopted++;
        const mine = [...all.values()].filter((photo) => !photo.kept && !photo.deleted);
        const there = new Set([...desk.unsorted, ...desk.items.flatMap((item) => item.photos)].map(({ id }) => id));
        read(desk);
        photos.push(...mine.filter((photo) => !there.has(photo.id)));
        all.forEach((photo) => { if (!there.has(photo.id) && !mine.includes(photo)) forget(photo); });
        changed = photos.some(({ state, kept }) => state === 'done' && !kept);
        hideToast(); // Undo would bring back what was here before
    }
    // Another tab got there first
    function adopt(desk) {
        take(desk);
        if (viewNow() !== view) return showScreen();
        redraw();
    }
    function redraw() {
        if (view === 'group') groupScreen.draw();
        if (view === 'review') reviewScreen.draw();
        if (view === 'post') side.draw();
    }

    // ---- Photos ----

    function newPhoto(photo) {
        const tile = document.createElement('div');
        tile.className = 'bulk-tile';
        tile.innerHTML = `<img alt="" hidden><button type="button" class="bulk-retry" hidden>Try again</button><button type="button" class="bulk-x"><span aria-hidden="true">×</span></button>`;
        photo.tile = tile;
        all.set(photo.id, photo);
        tile.querySelector('.bulk-x').addEventListener('click', () => remove(photo));
        tile.querySelector('.bulk-retry').addEventListener('click', () => {
            photo.state = 'waiting';
            say('');
            draw();
            uploadNext();
        });
        return photo;
    }

    // Firestore's own ids: short enough for checkout, and they work on a phone over plain http
    const newId = () => doc(collection(db, 'listings')).id;

    function add(files) {
        const problems = [];
        let picked = files.filter((file) => {
            const problem = photoProblem([file]);
            if (problem) problems.push(problem);
            return !problem;
        });
        const room = LIMITS.unsorted - photos.length;
        if (picked.length > room) problems.push(`You can add up to ${LIMITS.unsorted} photos at a time, so we left out ${picked.length - room}.`);
        picked = picked.slice(0, Math.max(0, room));
        hideToast();
        say([...new Set(problems)].join(' '));
        photos.push(...picked.map((file) => newPhoto({ id: newId(), file, name: file.name, state: 'waiting', kept: false })));
        draw();
        for (let i = 0; i < UPLOADS_AT_ONCE; i++) uploadNext();
    }

    let uploading = 0;
    async function uploadNext() {
        const photo = photos.find(({ state }) => state === 'waiting');
        if (!photo || uploading >= UPLOADS_AT_ONCE) return;
        uploading++;
        photo.state = 'sending';
        draw();
        const problem = await upload(photo);
        uploading--;
        if (photos.includes(photo)) {
            photo.state = problem ? 'failed' : 'done';
            if (problem) say(problem);
            else {
                photo.file = null;
                saveSoon();
                if (view === 'group') groupScreen.draw();
                if (view === 'review') reviewScreen.refresh();
            }
            draw();
        }
        uploadNext();
    }

    // Returns what went wrong, or ''. The server ignores a photo it already has, so sending one twice is safe.
    async function upload(photo) {
        try {
            if (!photo.url) {
                photo.file = await shrinkPhoto(photo.file);
                photo.url = URL.createObjectURL(photo.file);
                draw();
            }
        } catch (error) {
            console.error(`Failed to open "${photo.name}":`, error);
            return `We couldn't open "${photo.name}". Try again, or save it as a JPG first.`;
        }
        for (let tries = 1; photos.includes(photo); tries++) {
            const answer = await request(`/api/bulk/photos/${photo.id}`, { method: 'PUT', body: photo.file }).catch(() => null);
            if (answer?.ok) return '';
            if (answer?.status === 400) return answer.message;
            if (answer?.status === 413) return `"${photo.name}" is too large.`;
            if (tries === UPLOAD_TRIES) return `"${photo.name}" didn't upload. Check your connection and try again.`;
            await wait(1000 * 2 ** tries);
        }
        return '';
    }

    function forget(photo) {
        all.delete(photo.id);
        photo.tile.remove();
        if (photo.url?.startsWith('blob:')) URL.revokeObjectURL(photo.url);
    }

    function remove(photo) {
        const next = photo.tile.nextElementSibling;
        photos = photos.filter((other) => other !== photo);
        forget(photo);
        if (photo.state === 'done') saveSoon();
        draw();
        if (photos.length) (next.querySelector('.bulk-x') ?? next).focus();
    }

    // ---- The screen ----

    // Old and new screens blend, and the card grows into the photo panel
    function swap(change) {
        if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return change();
        const { ready, finished } = document.startViewTransition(change);
        [ready, finished].forEach((step) => step.catch(() => {})); // Skipped when another one starts
    }

    function draw() {
        [...tray.children].forEach((tile) => { if (tile !== more && !photos.some((photo) => photo.tile === tile)) tile.remove(); });
        photos.forEach(({ tile, url, state }, i) => {
            if (tray.children[i] !== tile) tray.insertBefore(tile, tray.children[i]);
            const image = tile.querySelector('img');
            if (url && image.getAttribute('src') !== url) image.src = url;
            image.hidden = !url;
            tile.dataset.state = state;
            tile.querySelector('.bulk-retry').hidden = state !== 'failed';
            tile.querySelector('.bulk-retry').setAttribute('aria-label', `Try photo ${i + 1} again`);
            tile.querySelector('.bulk-x').setAttribute('aria-label', `Remove photo ${i + 1}`);
        });
        const count = (state) => photos.filter((photo) => photo.state === state).length;
        const done = count('done'), failed = count('failed');
        find('.bulk-added h2').textContent = `${photos.length} of ${LIMITS.unsorted} photos added`;
        const status = done + failed < photos.length ? `Uploading: ${done} of ${photos.length} done`
            : failed ? `${failed} ${failed === 1 ? "photo didn't" : "photos didn't"} upload`
            : changed || pending ? 'Saving…'
            : refused ? 'Not saved' : 'All photos saved';
        const statusLine = find('.bulk-bar [role="status"]');
        if (statusLine.textContent !== status) statusLine.textContent = status;
        more.hidden = photos.length >= LIMITS.unsorted;
        find('.bulk-bar [data-bulk="group"]').disabled = done < photos.length;
        find('.bulk-waiting').hidden = !items.length;
        find('.bulk-waiting span').textContent = `You have ${items.length} item${items.length === 1 ? '' : 's'} waiting.`;
        if (view === 'group' || view === 'review' || view === 'post') return;
        if (added.hidden === !photos.length) return;
        const show = () => {
            start.hidden = photos.length > 0;
            added.hidden = !photos.length;
            if (!root.hidden) find(photos.length ? '.bulk-added h2' : '.bulk-start h2').focus(); // What had it is hidden now
        };
        root.hidden ? show() : swap(show);
    }

    let toastTimer;
    let offer = null; // The Undo that can still be pressed
    function hideToast() {
        clearTimeout(toastTimer);
        offer = null;
        toast.className = 'bulk-toast';
        toast.firstChild.textContent = '';
        toast.lastChild.hidden = true;
    }
    function showToast(text, undo) {
        clearTimeout(toastTimer);
        if (undo) offer = { text, undo };
        const waiting = undo ? null : offer; // A message that changed nothing comes and goes, then Undo is back
        toast.classList.add('bulk-shown');
        toast.firstChild.textContent = text;
        toast.lastChild.hidden = !undo;
        toast.lastChild.onclick = () => {
            hideToast();
            undo();
        };
        toastTimer = setTimeout(() => (waiting ? showToast(waiting.text, waiting.undo) : hideToast()), waiting ? TOAST_MS / 2 : TOAST_MS);
    }

    const desk = {
        // One still uploading isn't on the server yet, so it can't go into an item
        unsorted: () => photos.filter(({ state }) => state === 'done').map(({ id }) => id),
        looseCount: () => photos.length, // Those still uploading take up room too
        items: () => items,
        urlOf: (id) => all.get(id)?.url,
        newId,
        swap,
        arrange(unsorted, nextItems, deleted = []) {
            const inItems = new Set(nextItems.flatMap(({ photoIds }) => photoIds));
            // Undo's list is from earlier: a photo that finished uploading since then isn't on it, and stays
            photos = [...new Set([...unsorted.map((id) => all.get(id)), ...photos])].filter(({ id }) => !inItems.has(id) && !deleted.includes(id));
            // Another tab's change must not bring a deleted photo back, nor drop one that was undone
            [...unsorted, ...inItems].forEach((id) => { all.get(id).deleted = false; });
            deleted.forEach((id) => { all.get(id).deleted = true; });
            items = nextItems;
            saveSoon();
            draw();
            if (viewNow() !== view) showScreen(); // The last item was removed
        },
        edited: saveSoon,
        redraw: (focus) => swap(() => { redraw(); focusTop(); focus(); }),
        toast: showToast,
        ship: () => ship, // How the whole batch ships, unless an item says otherwise
        setShip(next) {
            ship = next;
            saveSoon();
        },
        request,
        drawSide: () => side.draw(),
        sideDrawn: () => { if (view === 'post') postScreen.draw(); },
        bar: () => (view === 'post' ? 'post' : results && !items.length ? 'done' : 'review'),
        posted: () => !!results?.live.length,
        labelCents: (item) => side.labelCents(item),
        ensureContact,
        edit(id) {
            opens = id;
            leavePost();
        },
        // Nothing may change on this page until finishPosting
        async startPosting(isLeft) {
            changed = true; // Even with nothing to save: the server then says if another tab changed what's shown here
            if (!await saveAll() || isLeft()) return false;
            posting = true;
            return true;
        },
        // desk: the server's newest, if it sent one
        finishPosting(live, failed, desk) {
            posting = false;
            results = { live: [...(results?.live ?? []), ...live], failed };
            if (desk) take(desk);
            if (changed) saveSoon(); // A photo that finished uploading meanwhile
            if (view === 'post') leavePost();
        },
    };
    const groupScreen = createGroupScreen(group, desk);
    const reviewScreen = createReviewScreen(review, desk);
    const side = createBatchSide(find('.bulk-side'), desk);
    const postScreen = createPostScreen(review, desk); // After side, which has its button
    let opens; // The item to open on the review screen

    function leavePost() {
        if (asked() !== 'post') return showScreen(); // Back was pressed a moment ago
        if (history.state?.bulk) return history.back();
        history.replaceState(null, '', HASHES.review);
        showScreen();
    }

    // Which screen the address asks for, or the one before it when there is nothing to show there
    const asked = () => Object.keys(HASHES).find((name) => HASHES[name] === location.hash) ?? 'form';
    const viewNow = () => {
        let next = asked();
        if (next === 'post' && !items.some((item) => !needs(item).length)) next = 'review';
        if (next === 'review' && !items.length && !results) next = 'group';
        if (next === 'group' && !items.length && !photos.some(({ state }) => state === 'done')) next = 'add';
        return next;
    };
    let view = 'form';
    // On a phone an open item hides the heading
    const focusTop = () => [...root.querySelectorAll(':scope > :not([hidden]) :is(h2, .bulk-open-item .bulk-row)')]
        .find((one) => one.offsetParent)?.focus({ preventScroll: true });
    function showScreen() {
        if (posting) return asked() === 'post' || history.forward(); // Back was pressed: stay until it's done
        const next = viewNow();
        // Leave an address with nothing to show, or the link back would seem dead
        if (next !== asked()) history.state?.bulk ? history.back() : history.replaceState(null, '', HASHES[next]);
        if (next === view) return next === 'review' && reviewScreen.sync();
        view = next;
        postScreen.cancel();
        if (view !== 'review' && view !== 'post') results = null;
        hideToast();
        if (!failures && !refused) say('');
        swap(() => {
            const open = view !== 'form';
            root.hidden = !open;
            card.hidden = form.hidden = open;
            document.body.classList.toggle('bulk-open', open);
            history.scrollRestoration = open ? 'manual' : 'auto'; // Else Back scrolls past what just happened
            group.hidden = view !== 'group';
            const isItems = view === 'review' || view === 'post';
            review.hidden = !isItems;
            find('.bulk-main').hidden = view === 'post';
            find('.bulk-look').hidden = view !== 'post';
            start.hidden = view === 'group' || isItems || photos.length > 0;
            added.hidden = view === 'group' || isItems || !photos.length;
            find('.bulk-back span').textContent = { group: 'Add more photos', review: items.length ? 'Back to grouping' : 'Add more photos', post: 'Back to your items' }[view] ?? 'List one item instead';
            // There is one promo banner, and seller.js fills it in wherever it is
            if (open && !promoHome.isConnected) promo.replaceWith(promoHome);
            if (open) find(isItems ? '.bulk-side-promo' : '.bulk-promo').append(promo);
            else promoHome.replaceWith(promo);
            document.dispatchEvent(new Event('change')); // The banner's words depend on where it is
            // So is the box for the seller's name and phone
            if (view === 'post' && !contactHome.isConnected) contact.replaceWith(contactHome);
            if (view === 'post') find('.bulk-look-contact').append(contact);
            else contactHome.replaceWith(contact);
            if (view === 'group') groupScreen.draw();
            if (view === 'review') {
                postScreen.drawResults(results);
                reviewScreen.enter(opens);
            }
            if (view === 'post') {
                review.classList.remove('bulk-one');
                reviewScreen.settle(); // The post button is where the last one was, so a double tap would post
                side.askAgain();
                side.draw();
            }
            scrollTo(0, 0);
            open ? focusTop() : card.focus({ preventScroll: true });
            if (opens) reviewScreen.bring(opens);
            opens = undefined;
        });
    }

    // Each screen has its own address, so the phone's Back button goes back one and a refresh stays put
    function go(hash) {
        if (location.hash === hash) return; // A double tap
        history.pushState({ bulk: true }, '', hash);
        showScreen();
    }
    card.addEventListener('click', () => go(HASHES.add));
    find('.bulk-back').addEventListener('click', () => {
        if (history.state?.bulk) return history.go(history.state.item ? -2 : -1); // An open item is a step of its own
        // Opened by its address, so the screen before it isn't in the history
        history.replaceState(null, '', { group: HASHES.add, review: HASHES.group, post: HASHES.review }[view] ?? location.pathname + location.search);
        showScreen();
    });
    addEventListener('popstate', showScreen);

    root.addEventListener('click', (event) => {
        const action = event.target.closest('[data-bulk]')?.dataset.bulk;
        if (action === 'add') input.click();
        if (action === 'group') go(HASHES.group);
        if (action === 'review') go(HASHES.review);
        if (action === 'post') go(HASHES.post);
        if (action === 'back') leavePost();
        if (action === 'add-screen') go(HASHES.add);
        if (action === 'clear' && confirm(photos.length === 1 ? 'Remove this photo?' : `Remove all ${photos.length} photos?`)) {
            photos.forEach(forget);
            photos = [];
            say('');
            saveSoon();
            draw();
        }
    });
    input.addEventListener('change', () => {
        const files = [...input.files];
        input.value = ''; // So the same photo can be picked again
        if (files.length) add(files);
    });

    // Anywhere on the page: a photo dropped beside the panel would open in place of it
    const holdsFiles = (event) => view === 'add' && event.dataTransfer?.types.includes('Files');
    addEventListener('dragover', (event) => {
        if (!holdsFiles(event)) return;
        event.preventDefault();
        root.classList.add('bulk-over');
    });
    addEventListener('dragleave', (event) => { if (!event.relatedTarget) root.classList.remove('bulk-over'); });
    addEventListener('drop', (event) => {
        if (!holdsFiles(event)) return;
        event.preventDefault();
        root.classList.remove('bulk-over');
        add([...event.dataTransfer.files]);
    });

    // Phones often close a page without asking first
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden || !timer) return;
        clearTimeout(timer);
        save();
    });
    addEventListener('beforeunload', (event) => {
        if (changed || pending || refused || posting || photos.some(({ state }) => state === 'waiting' || state === 'sending')) event.preventDefault();
    });

    draw();
    showScreen();
}

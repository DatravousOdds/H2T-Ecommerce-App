// Bulk upload on the listing page: the card that opens it, adding photos, and saving.
// Watching them being sorted is in bulkScan.js, putting them into items by hand in bulkGroup.js,
// filling in their details in bulkReview.js, and posting them in bulkPost.js.
// seller.js loads this last, so nothing here can stop the one-item form.
import { auth, collection, db, doc } from '../api/firebase-client.js';
import { LIMITS, needs } from '../core/bulkItem.js';
import { photoProblem, shrinkPhoto } from '../core/photoFiles.js';
import { createGroupScreen } from './bulkGroup.js';
import { createPostScreen } from './bulkPost.js';
import { createReviewScreen } from './bulkReview.js';
import { createScanScreen } from './bulkScan.js';
import { createBatchSide } from './bulkSide.js';

const SAVE_DELAY = 800;
const UPLOADS_AT_ONCE = 4; // the server refuses a 9th
const PHOTO_QUALITY = 0.85; // what the server saves at, so sending more only takes longer
const UPLOAD_TRIES = 3;
const HASHES = { add: '#bulk', group: '#bulk-group', review: '#bulk-review', post: '#bulk-post', saved: '#bulk-saved' }; // Each screen's address
const TOAST_MS = 6000;
const UNDO_KEPT_MS = 30 * 60 * 1000; // shorter than the server's JUST_ACTIVE_MS
const ASK_EVERY = 2000; // whether the sorting is done
const REVEAL_MS = 4000;
const TIME_LIMIT = 20000; // Else a request that is never answered would hold up the screen for good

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
    <p class="bulk-waiting" hidden><span></span> <button type="button" class="btn btn-secondary" data-bulk="group">See your items</button></p>
    <div class="bulk-start">
        <div class="bulk-drop">
            <div class="bulk-drop-text">
                <h2 tabindex="-1"></h2>
                <p></p>
                <button type="button" class="btn btn-primary"></button>
            </div>
            <div class="bulk-fan" aria-hidden="true">${pictures(PICTURES)}</div>
        </div>
        <div class="bulk-promo"></div>
        <ul class="bulk-facts">
            <li><strong>${LIMITS.unsorted} photos</strong> Up to 10 items, ${LIMITS.photosPerItem} photos each</li>
            <li><strong>Shoot the tag</strong> A size tag or box label gives the surest match</li>
            <li class="bulk-free"><strong></strong> <span></span></li>
        </ul>
        <p class="bulk-note">Google's AI reads your photos to group them and find the product. Please keep faces and addresses out of them.</p>
    </div>
    <div class="bulk-added" hidden>
        <h2 tabindex="-1"></h2>
        <p></p>
        <div class="bulk-tray"><button type="button" class="bulk-more" data-bulk="add"><span aria-hidden="true">+</span>Add more</button></div>
        <div class="bulk-bar">
            <button type="button" class="btn btn-secondary" data-bulk="clear">Start over</button>
            <p role="status"></p>
            <button type="button" class="btn btn-primary" data-bulk="sort">Sort my photos</button>
        </div>
        <button type="button" class="bulk-hand" data-bulk="group">Group them myself</button>
    </div>
    <div class="bulk-scan" hidden></div>
    <div class="bulk-failed" hidden><h2 tabindex="-1">Automatic sorting didn't work this time</h2> Your photos are safe, and this didn't use a free batch. Try again, or group them yourself. <button type="button" class="btn btn-secondary" data-bulk="sort">Try again</button></div>
    <div class="bulk-group" hidden></div>
    <div class="bulk-review" hidden></div>
    <div class="bulk-saved" hidden>
        <h2 tabindex="-1"></h2>
        <p></p>
        <a class="btn btn-primary" href="/profile?tab=selling&subtab=products&view=draft-products">Go to my drafts</a>
        <button type="button" class="btn btn-secondary" data-bulk="leave">Keep working</button>
    </div>
    <div class="bulk-toast" role="status"><span></span><button type="button" hidden>Undo</button></div>`;

// Not in the page's own <head>, where the form would wait for it. Put where it would be there, as later styles win.
const styles = document.createElement('link');
styles.rel = 'stylesheet';
styles.href = '/css/pages/bulkUpload.css';
const stylesReady = new Promise((resolve) => { styles.onload = styles.onerror = resolve; });
document.querySelector('link[href$="seller.css"]').after(styles);

// Throws when no answer came back, or only part of one. Some refusals, like one for a file that is too big, aren't JSON.
let seller;
async function request(path, options = {}) {
    if (!auth.currentUser) return { ok: false, status: 401, message: "You're logged out. Log in, then refresh this page." };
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
export async function initBulkUpload(ensureContact, rememberBrand) {
    const first = await request('/api/bulk', { signal: AbortSignal.timeout?.(TIME_LIMIT) }).catch(() => null);
    await stylesReady;
    const form = document.querySelector('.listing-layout');
    if (!first?.desk) {
        // Not just switched off: someone who came for their items must not think they are gone
        if (location.hash.startsWith('#bulk') && !first?.ok && first?.status !== 404) {
            form.insertAdjacentHTML('beforebegin', '<div class="bulk" style="padding-bottom: 0"><p class="bulk-message" role="alert">We couldn\'t open your bulk upload. Refresh the page to try again.</p></div>');
        }
        return;
    }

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
    const [input, start, added, tray, more, message, scan, group, review, toast] = ['.bulk-input', '.bulk-start', '.bulk-added', '.bulk-tray', '.bulk-more', '.bulk-message', '.bulk-scan', '.bulk-group', '.bulk-review', '.bulk-toast'].map(find);
    const say = (text) => { message.textContent = text; };

    // ---- The desk: what the server keeps for this seller ----

    // Every photo here, by id. state: waiting, sending, done or failed. kept: the server has it on the desk.
    // deleted: by the seller, and only here for Undo.
    const all = new Map();
    let rev, ship, items; // An item holds only its photos' ids
    let photos; // Those not in an item
    let sortFailed, freeLeft, moreOn, keptUntil;
    read(first.desk);
    let sorting = ''; // 'on' while the server sorts, then 'found' while what it found is shown. Nothing is saved then.
    let hadItems = [], hadFree = 0; // As it was before the sort
    let starting = false; // asking the server to sort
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
        sortFailed = false; // They carried on, and the server forgets it with the next save too
        // An unanswered save picks this up when it's done. A timer already running isn't restarted:
        // photos that keep finishing would put the save off until the last one.
        if (pending || timer || posting || sorting) return;
        timer = setTimeout(save, document.hidden ? 0 : SAVE_DELAY); // The page may be about to close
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
        const { body } = pending;
        const answer = await request('/api/bulk', {
            method: 'PUT', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout?.(TIME_LIMIT),
            keepalive: document.hidden && body.length < 20000, // Still sent if the page closes. Browsers refuse it over 64 KB, and a letter can take 3 bytes.
        }).catch(() => null);

        if (answer?.ok || answer?.status === 400 || answer?.status === 409) {
            if (failures) say('');
            failures = 0;
            const { ids } = pending;
            pending = null;
            refused = answer.status === 400;
            if (answer.ok) {
                ({ rev, keptUntil } = answer.desk);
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
            say(answer?.status === 401 ? "You're logged out. Log in from another tab and leave this page open, or your last changes will be lost."
                : "We can't save right now. We'll keep trying, so leave this page open.");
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
        ({ rev, ship, sortFailed, freeLeft, moreOn, keptUntil } = desk);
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
        drawTray();
    }
    // Another tab got there first
    function adopt(desk) {
        if (desk.sorting) return watchSort(desk);
        take(desk);
        if (viewNow() !== view) return showScreen();
        redraw();
    }
    function redraw() {
        if (view === 'group') groupScreen.draw();
        if (view === 'review') reviewScreen.draw();
        if (view === 'post') side.draw();
        if (view === 'saved') drawSaved();
    }

    // ---- Finish later ----

    async function finishLater(button) {
        if (photos.some(({ state }) => state === 'waiting' || state === 'sending')) return say('Some photos are still uploading. Try again in a moment.');
        const lost = photos.filter(({ state }) => state === 'failed').length;
        if (lost) {
            go(HASHES.add); // Where they can be tried again or removed
            return say(`${lost} photo${lost === 1 ? '' : 's'} didn't upload. Try again or remove ${lost === 1 ? 'it' : 'them'} before you go.`);
        }
        changed = true; // Even with nothing to save: the server then says if another tab changed or posted these
        button.textContent = 'Saving…';
        const isSaved = await saveAll(); // If not, it has said why
        button.textContent = 'Finish later';
        if (isSaved && view === 'review' && asked() === 'review') go(HASHES.saved);
    }
    // The browser's Forward button can ask for that screen too
    const isAllSaved = () => !changed && !pending && !failures && !refused && photos.every(({ state }) => state === 'done');
    function drawSaved() {
        const one = items.length === 1;
        find('.bulk-saved h2').textContent = `${items.length} item${one ? '' : 's'} saved`;
        find('.bulk-saved p').textContent = `Buyers can't see ${one ? 'it' : 'them'} yet. Finish by ${keptUntil}, or we'll delete ${one ? 'it' : 'them'}. Any change you make gives you 30 more days.`;
    }

    // ---- Sorting ----

    function remember() {
        hadItems = items.map(({ id }) => id);
        hadFree = freeLeft;
    }

    async function startSort() {
        const pressed = document.activeElement;
        starting = root.inert = true; // What is sent must be what is sorted
        say('');
        draw();
        // The server sorts what it has, so it needs everything first. Asked even with nothing
        // to save, because it then says why an earlier save was refused.
        changed = true;
        const isSaved = await saveAll();
        remember();
        let answer = isSaved && await ask('/api/bulk/sort', { method: 'POST' });
        // No answer doesn't mean it didn't start
        const isUnsure = isSaved && isLost(answer);
        if (isUnsure) answer = await ask('/api/bulk');
        starting = root.inert = false;
        if (answer?.desk?.sorting) return watchSort(answer.desk);
        if (isUnsure && answer?.desk?.rev > rev) return endSort(answer.desk); // Over already
        if (isSaved) {
            if (answer?.desk) take(answer.desk);
            say(answer?.message ?? (answer?.desk ? "We couldn't start sorting. Please try again." : "We can't reach Hexxo right now. Check your connection and try again."));
            redraw();
        }
        showScreen(); // Back may have been pressed meanwhile
        draw();
        pressed.focus();
    }

    const ask = (path, options) => request(path, { ...options, signal: AbortSignal.timeout?.(TIME_LIMIT) }).catch(() => null);
    // As opposed to refused, like after logging in as someone else: asking again won't change that
    const isLost = (answer) => !answer || (!answer.ok && answer.status >= 500);

    async function watchSort(desk) {
        const isWatching = sorting === 'on';
        take(desk);
        sorting = 'on';
        remember();
        scanScreen.read(desk.unsorted.map(({ id }) => id));
        showScreen();
        if (isWatching) return;
        for (let lost = 0; sorting === 'on';) {
            await wait(ASK_EVERY);
            const answer = await ask('/api/bulk');
            if (sorting !== 'on') return;
            if (!isLost(answer) && !answer.desk) return say(answer.message ?? 'Something went wrong. Refresh this page.');
            if (isLost(answer)) {
                if (++lost === 3) say("We can't reach Hexxo right now. Your photos are still being sorted, so we'll keep checking.");
            } else {
                if (lost >= 3) say('');
                lost = 0;
                // An older answer can be from before this sort
                if (!answer.desk.sorting && answer.desk.rev >= rev) endSort(answer.desk);
            }
        }
    }

    function endSort(desk) {
        take(desk);
        say('');
        // Without a batch used, they were made by hand in another tab
        const found = freeLeft < hadFree ? items.filter(({ id }) => !hadItems.includes(id)) : [];
        if (found.length && view === 'scan') {
            sorting = 'found';
            swap(() => scanScreen.reveal(found, desk.unsorted.map(({ id }) => id)));
            wait(REVEAL_MS).then(leaveScan);
        } else {
            sorting = '';
            // Its own steps in the history, so Back goes to grouping, then to adding
            if (asked() !== 'form' && (found.length || sortFailed)) step(HASHES.group);
            showScreen();
        }
        if (changed) saveSoon(); // A photo that finished uploading meanwhile
    }

    function leaveScan() {
        if (sorting !== 'found') return;
        sorting = '';
        if (changed) saveSoon();
        if (asked() === 'add') step(HASHES.group);
        if (asked() !== 'form') step(HASHES.review);
        showScreen();
    }

    async function stopSort() {
        if (sorting === 'found') return leaveScan();
        const answer = await ask('/api/bulk/sort', { method: 'DELETE' });
        if (sorting !== 'on') return; // It finished first
        if (!answer?.desk) return say(answer?.message ?? "We couldn't cancel. Check your connection and try again.");
        endSort(answer.desk);
        if (answer.cancelled) showToast("Sorting cancelled. Your photos are still here, and this didn't use a free batch.");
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
                photo.file = await shrinkPhoto(photo.file, PHOTO_QUALITY);
                if (!photos.includes(photo)) return ''; // Removed meanwhile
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

    // The words and photos on the adding screen, whether or not it shows
    function drawTray() {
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
        const sort = find('.bulk-bar [data-bulk="sort"]'), hand = find('.bulk-hand');
        sort.textContent = starting ? 'Starting…' : 'Sort my photos';
        sort.disabled = hand.disabled = done < photos.length;
        // With no free batch left, grouping by hand is the way on
        sort.hidden = !freeLeft;
        hand.className = freeLeft ? 'bulk-hand' : 'bulk-hand btn btn-primary';
        const place = freeLeft ? added : find('.bulk-bar');
        if (hand.parentElement !== place) place.append(hand);
        find('.bulk-added > p').textContent = freeLeft ? "Any order is fine. We'll work out what goes together."
            : `You've used your free batches this month. You get more on ${moreOn}. You can still group these yourself.`;
        const [title, text, button] = find('.bulk-drop-text').children;
        title.textContent = freeLeft ? 'Drop all your photos in at once' : "You've used your free batches this month";
        text.textContent = freeLeft ? "We'll sort them into items, look each one up, and fill in what we find. You check it and set your prices."
            : `You get more on ${moreOn}. You can still list items one at a time, with no limit.`;
        button.textContent = freeLeft ? 'Add photos' : 'List one item';
        button.dataset.bulk = freeLeft ? 'add' : 'leave';
        find('.bulk-free strong').textContent = `${freeLeft} free batch${freeLeft === 1 ? '' : 'es'} left`;
        find('.bulk-free span').textContent = `Resets on ${moreOn}`;
        drawNotes();
    }

    function draw() {
        drawTray();
        if (view !== 'form' && view !== 'add') return;
        if (added.hidden === !photos.length) return;
        const show = () => {
            start.hidden = photos.length > 0;
            added.hidden = !photos.length;
            if (!root.hidden) find(photos.length ? '.bulk-added h2' : '.bulk-start h2').focus(); // What had it is hidden now
        };
        root.hidden ? show() : swap(show);
    }

    // Above the screen that is showing
    function drawNotes() {
        find('.bulk-waiting').hidden = view !== 'add' || !items.length;
        find('.bulk-waiting span').textContent = `You have ${items.length} item${items.length === 1 ? '' : 's'} waiting.`;
        find('.bulk-failed').hidden = !['add', 'group'].includes(view) || !sortFailed || !photos.length;
        find('.bulk-back').hidden = view === 'saved' || (view === 'scan' && asked() !== 'add'); // It has its own button, or would only go back to this same screen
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
    function showToast(text, undo, since = Date.now()) {
        clearTimeout(toastTimer);
        if (undo) offer = { text, undo, since };
        const waiting = undo ? null : offer; // A message that changed nothing comes and goes, then Undo is back
        toast.classList.add('bulk-shown');
        toast.firstChild.textContent = text;
        toast.lastChild.hidden = !undo;
        toast.lastChild.onclick = () => {
            hideToast();
            // Timers stop while a phone or laptop sleeps, and by now the photos may be deleted
            if (Date.now() - since > UNDO_KEPT_MS) return showToast("It's too late to undo that.");
            undo();
        };
        const end = () => {
            if (undo && toast.matches(':hover, :focus-within')) toastTimer = setTimeout(end, TOAST_MS); // They're about to press it
            else waiting ? showToast(waiting.text, waiting.undo, waiting.since) : hideToast();
        };
        toastTimer = setTimeout(end, waiting ? TOAST_MS / 2 : TOAST_MS);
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
            live.forEach(({ id }) => rememberBrand(items.find((item) => item.id === id)?.brand)); // Before take() drops them
            results = { live: [...(results?.live ?? []), ...live], failed };
            if (desk) take(desk);
            if (changed) saveSoon(); // A photo that finished uploading meanwhile
            if (view === 'post') leavePost();
        },
    };
    const scanScreen = createScanScreen(scan, desk);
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
        if (sorting && next !== 'form') return 'scan'; // It has no address of its own
        if (next === 'saved' && !(items.length && isAllSaved())) next = 'review';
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
        if (starting) return; // startSort shows it when it's done
        if (posting) return asked() === 'post' || history.forward(); // Back was pressed: stay until it's done
        const next = viewNow();
        // Leave an address with nothing to show, or the link back would seem dead
        if (next !== asked() && next !== 'scan') history.state?.bulk ? history.back() : history.replaceState(null, '', HASHES[next]);
        if (next === view) {
            drawNotes();
            return next === 'review' && reviewScreen.sync();
        }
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
            scan.hidden = view !== 'scan';
            group.hidden = view !== 'group';
            const isItems = view === 'review' || view === 'post';
            review.hidden = !isItems;
            find('.bulk-main').hidden = view === 'post';
            find('.bulk-look').hidden = view !== 'post';
            find('.bulk-saved').hidden = view !== 'saved';
            if (view === 'saved') drawSaved();
            const isAdding = view === 'add' || view === 'form';
            start.hidden = !isAdding || photos.length > 0;
            added.hidden = !isAdding || !photos.length;
            drawNotes();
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
    function step(hash) {
        if (location.hash !== hash) history.pushState({ bulk: true }, '', hash);
    }
    function go(hash) {
        if (location.hash === hash) return; // A double tap
        step(hash);
        showScreen();
    }
    card.addEventListener('click', () => go(HASHES.add));
    find('.bulk-back').addEventListener('click', () => {
        if (history.state?.bulk) return history.go(history.state.item ? -2 : -1); // An open item is a step of its own
        // Opened by its address, so the screen before it isn't in the history
        history.replaceState(null, '', { group: HASHES.add, review: HASHES.group, post: HASHES.review, saved: HASHES.review }[view] ?? location.pathname + location.search);
        showScreen();
    });
    addEventListener('popstate', showScreen);
    // Brought back from the browser's memory, it may be about items posted since
    addEventListener('pageshow', ({ persisted }) => { if (persisted && view === 'saved') location.reload(); });

    root.addEventListener('click', (event) => {
        const pressed = event.target.closest('[data-bulk]'), action = pressed?.dataset.bulk;
        if (action === 'add') input.click();
        if (action === 'sort') startSort();
        if (action === 'stop') stopSort();
        if (action === 'leave') find('.bulk-back').click();
        if (action === 'group') go(HASHES.group);
        if (action === 'review') go(HASHES.review);
        if (action === 'post') go(HASHES.post);
        if (action === 'later') finishLater(pressed);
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
    const holdsFiles = (event) => view === 'add' && (freeLeft || photos.length) && event.dataTransfer?.types.includes('Files');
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
    first.desk.sorting ? watchSort(first.desk) : showScreen();
}

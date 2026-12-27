// Bulk upload on the listing page: the card that opens it, and adding photos.
// seller.js loads this last, so nothing here can stop the one-item form.
import { auth, collection, db, doc } from '../api/firebase-client.js';
import { LIMITS } from '../core/bulkItem.js';
import { photoProblem, shrinkPhoto } from '../core/photoFiles.js';

const SAVE_DELAY = 800;
const UPLOADS_AT_ONCE = 4; // the server refuses a 9th
const UPLOAD_TRIES = 3;
const HASH = '#bulk';

const PICTURES = ['dunk.jpg', 'blackTee.jpg', 'jordan.jpg', 'tag.svg', 'kaws.jpg'];
const pictures = (names) => names.map((name) => `<img src="/images/bulk/${name}" alt="">`).join('');

const CARD = `
    <span class="bulk-pile" aria-hidden="true">${pictures(PICTURES.slice(0, 4))}</span>
    <span class="bulk-card-text"><strong>Selling more than one thing?</strong> <span>Add all your photos at once. We'll sort them into listings.</span></span>
    <span class="bulk-card-go"><span>Bulk upload</span><svg width="44" height="44" viewBox="-10 -10 44 44" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12h16M13 5l7 7-7 7"/></svg></span>`;

const SCREEN = `
    <button type="button" class="bulk-back"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12H4M11 5l-7 7 7 7"/></svg>List one item instead</button>
    <p class="bulk-message" role="alert"></p>
    <input type="file" class="bulk-input" multiple accept="image/*" hidden>
    <div class="bulk-start">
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
        </div>
    </div>`;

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

export async function initBulkUpload() {
    const first = await request('/api/bulk');
    if (!first.ok || !first.desk) return; // Bulk upload is switched off

    const form = document.querySelector('.listing-layout');
    const promo = document.getElementById('zeroFeePromo');
    const promoHome = document.createComment('promo');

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
    const [input, start, added, tray, more, message] = ['.bulk-input', '.bulk-start', '.bulk-added', '.bulk-tray', '.bulk-more', '.bulk-message'].map(find);
    const say = (text) => { message.textContent = text; };

    // ---- The desk: what the server keeps for this seller ----

    let { rev, ship, items } = first.desk;
    // state: waiting, sending, done or failed. kept: the server has it on the desk.
    let photos = first.desk.unsorted.map(fromServer);
    let changed = false; // something the server hasn't been sent
    let pending = null; // sent, not answered
    let sending = false;
    let refused = false; // the last save was turned down, so what's on screen isn't saved
    let failures = 0;
    let timer = null;

    function saveSoon() {
        changed = true;
        // An unanswered save picks this up when it's done. A timer already running isn't restarted:
        // photos that keep finishing would put the save off until the last one.
        if (pending || timer) return;
        timer = setTimeout(save, SAVE_DELAY);
    }

    async function save() {
        timer = null;
        if (sending || !(pending || changed)) return;
        if (!pending) {
            const unsorted = photos.filter(({ state }) => state === 'done').map(({ id }) => id);
            // Links to the photos would take a full desk over the server's size limit
            const plain = items.map(({ photos: _photos, match, filled, why, ...item }) => item);
            pending = { ids: new Set(unsorted), body: JSON.stringify({ rev, ship, unsorted, items: plain }) };
            changed = false;
        }
        sending = true;
        const answer = await request('/api/bulk', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: pending.body }).catch(() => null);
        sending = false;

        if (answer?.ok || answer?.status === 400 || answer?.status === 409) {
            if (failures) say('');
            failures = 0;
            const { ids } = pending;
            pending = null;
            refused = answer.status === 400;
            if (answer.ok) {
                rev = answer.desk.rev;
                photos.forEach((photo) => { if (ids.has(photo.id)) photo.kept = true; });
            } else {
                if (answer.desk) adopt(answer.desk);
                say(answer.message);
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

    // Another tab got there first: show its desk, plus photos added here that it doesn't have
    function adopt(desk) {
        ({ rev, ship, items } = desk);
        const there = new Set([...desk.unsorted, ...items.flatMap((item) => item.photos)].map(({ id }) => id));
        const mine = photos.filter((photo) => !photo.kept && !there.has(photo.id));
        const known = new Map(photos.map((photo) => [photo.id, photo]));
        photos.forEach(({ tile }) => tile.remove()); // draw() puts them back in the new order
        photos = [...desk.unsorted.map((photo) => known.get(photo.id) ?? fromServer(photo)), ...mine];
        photos.forEach((photo) => { if (there.has(photo.id)) photo.kept = true; });
        changed = mine.some(({ state }) => state === 'done');
    }

    // ---- Photos ----

    function fromServer({ id, url }) {
        return newPhoto({ id, url, state: 'done', kept: true });
    }

    function newPhoto(photo) {
        const tile = document.createElement('div');
        tile.className = 'bulk-tile';
        tile.innerHTML = `<img alt="" hidden><button type="button" class="bulk-retry" hidden>Try again</button><button type="button" class="bulk-x"><span aria-hidden="true">×</span></button>`;
        photo.tile = tile;
        tile.querySelector('.bulk-x').addEventListener('click', () => remove(photo));
        tile.querySelector('.bulk-retry').addEventListener('click', () => {
            photo.state = 'waiting';
            say('');
            draw();
            uploadNext();
        });
        return photo;
    }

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
        say([...new Set(problems)].join(' '));
        // Firestore's own ids: short enough for checkout, and they work on a phone over plain http
        photos.push(...picked.map((file) => newPhoto({ id: doc(collection(db, 'listings')).id, file, name: file.name, state: 'waiting', kept: false })));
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
        photos.forEach(({ tile, url, state }, i) => {
            if (tile.parentNode !== tray) more.before(tile);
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
        if (added.hidden === !photos.length) return;
        const show = () => {
            start.hidden = photos.length > 0;
            added.hidden = !photos.length;
            if (!root.hidden) find(photos.length ? '.bulk-added h2' : '.bulk-start h2').focus(); // What had it is hidden now
        };
        root.hidden ? show() : swap(show);
    }

    let openedHere = false;
    function showScreen() {
        const open = location.hash === HASH;
        if (open === !root.hidden) return;
        swap(() => {
            root.hidden = !open;
            card.hidden = form.hidden = open;
            document.body.classList.toggle('bulk-open', open);
            // There is one promo banner, and seller.js fills it in wherever it is
            if (open) {
                promo.replaceWith(promoHome);
                find('.bulk-promo').append(promo);
            } else {
                promoHome.replaceWith(promo);
            }
            scrollTo(0, 0);
            (open ? find(photos.length ? '.bulk-added h2' : '.bulk-start h2') : card).focus({ preventScroll: true });
        });
    }

    // In the address, so the phone's Back button returns to the form and a refresh stays here
    card.addEventListener('click', () => {
        openedHere = true;
        location.hash = HASH;
    });
    find('.bulk-back').addEventListener('click', () => {
        if (openedHere) return history.back();
        history.replaceState(null, '', location.pathname + location.search);
        showScreen();
    });
    addEventListener('hashchange', showScreen);

    root.addEventListener('click', (event) => {
        const action = event.target.closest('[data-bulk]')?.dataset.bulk;
        if (action === 'add') input.click();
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
    const holdsFiles = (event) => !root.hidden && event.dataTransfer?.types.includes('Files');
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

    addEventListener('beforeunload', (event) => {
        if (changed || pending || refused || photos.some(({ state }) => state === 'waiting' || state === 'sending')) event.preventDefault();
    });

    draw();
    showScreen();
}

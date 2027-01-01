// Run with node scripts/checkProductDetails.cjs (uses the existing Playwright dev dependency).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const html = read('public/shop/product.html').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace('</body>', '<script type="module" src="/js/pages/product.js"></script></body>');

(async () => {
    const browser = await (process.argv.includes("--webkit") ? webkit : chromium).launch({ headless: true });
    try {
        const page = await browser.newPage();
        page.setDefaultTimeout(12000);
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        let product, reads, salesRequests, salesFixture;
        async function openProduct(data) {
            product = data;
            reads = salesRequests = 0;
            await page.goto('http://product.test/shop/product.html?id=test', { waitUntil: 'domcontentloaded' });
            await page.locator('#productDetailsWrapper.is-loading').waitFor({ state: 'hidden' });
        }
        // Serve the actual markup and local CSS without Firebase, production writes or CDN dependencies.
        await page.route('**/*', async (route) => {
            const url = new URL(route.request().url());
            if (url.origin !== 'http://product.test') return route.abort();
            if (url.pathname === '/shop/product.html') return route.fulfill({ contentType: 'text/html', body: html });
            const js = body => route.fulfill({contentType: 'text/javascript', body});
            if (url.pathname === '/js/api/firebase-client.js') return js(`
                export const db={}, doc=()=>{}, where=()=>{}, query=()=>{}, collection=()=>{},
                    deleteDoc=()=>{}, addDoc=()=>{}, orderBy=()=>{}, limit=()=>{},
                    onSnapshot=(_ref, next)=>{ window.stockChanged=data=>next({data:()=>data}); return ()=>{ window.stopped=true; }; },
                    getCountFromServer=()=>new Promise(()=>{}), getDocs=()=>new Promise(()=>{});
                export async function getDoc() {
                    const data = await (await fetch('/fixture')).json();
                    return {exists:()=>!!data, data:()=>data};
                }`);
            if (url.pathname === '/fixture') {
                reads++;
                return route.fulfill({json: product && {productName:'Test shoe', userId:'seller', status:'active',
                    images:[{url:'/images/default-avatar.svg'}, {url:'/images/shield-logo.svg'}], ...product}});
            }
            if (url.pathname === '/js/auth/auth.js') return js('export const checkUserStatus=()=>new Promise(resolve=>window.resolveUser=resolve)');
            if (url.pathname === '/js/components/cartDrawer.js') return js('export async function initCartDrawer() {}');
            if (url.pathname === '/js/core/global.js') return js(`
                export { released as isReleaseLive } from '/js/core/inventory.mjs';
                export const formatFirebaseDate=()=>{}, addToCart=()=>{}, createCartItemInFirebase=()=>{},
                    getUserProfile=()=>new Promise(()=>{}), updateResultsCount=()=>{}, handleFavoriteClick=()=>{},
                    getCartItems=()=>[], renderProductSkeletons=()=>{}, renderRatingStars=()=>{},
                    getPriceMomentum=()=>({}), revealImageWhenLoaded=(img,done)=>img.complete?done():['load','error'].forEach(e=>img.addEventListener(e,done,{once:true}));`);
            if (url.pathname.endsWith('/sales-history')) {
                salesRequests++;
                return salesFixture ? route.fulfill({json: salesFixture}) : new Promise(()=>{});
            }
            if (url.pathname.endsWith('/offer-summary')) return route.fulfill({json:{highest:0,lowest:0}});
            if (url.pathname.endsWith('/offers')) return route.fulfill({json:{offers:[]}});
            if (url.pathname.endsWith('/offers/mine')) return route.fulfill({json:{}});
            const file = path.join(root, 'public', url.pathname);
            if (file.startsWith(path.join(root, 'public') + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
                return route.fulfill({ path: file });
            }
            return route.fulfill({ status: 404, body: '' });
        });
        for (const width of [320, 390, 1440]) {
            await page.setViewportSize({ width, height: 900 });
            for (const [name, data, expected] of [
                ['already authenticated', { authenticated: true, listingPrice: 200 }, 'Authenticated by Hexxo'],
                ['price eligible', { listingPrice: 150 }, 'Hexxo Tier 1 authentication included'],
                ['brand eligible', { listingPrice: 50, category: 'sneakers', brand: 'Nike' }, 'Hexxo Tier 1 authentication included'],
                ['ineligible', { listingPrice: 149, category: 'accessories', brand: 'Other' }, 'Not authenticated by Hexxo']
            ]) {
                await openProduct(data);
                assert.equal(await page.locator('#authDetailTitle').textContent(), expected);
                const none = name === 'ineligible';
                assert.equal(await page.locator('#authNote').isVisible(), none);
                assert.equal(await page.locator('#authBadge').isVisible(), !none);
                assert.equal(await page.locator('#authDetail').evaluate((el) => el.open), none);
                assert.equal(await page.locator('#detail-product').textContent(), 'No description provided.');
                assert.match(await page.locator('#detailShippingCarrier').textContent(), /carrier of choice/);
                if (none) {
                    assert.match(await page.locator('#authDetailText').textContent(), /Buyer Protection still applies/);
                    await page.locator('#authDetail > summary').click();
                    await page.locator('#authNote').click();
                    assert.equal(await page.locator('#authDetail').evaluate((el) => el.open), true);
                }
                for (const summary of await page.locator('.details-container summary').all()) {
                    const before = await summary.evaluate((el) => el.parentElement.open);
                    await summary.focus();
                    await page.keyboard.press('Enter');
                    assert.equal(await summary.evaluate((el) => el.parentElement.open), !before);
                    await page.keyboard.press('Space');
                    assert.equal(await summary.evaluate((el) => el.parentElement.open), before);
                }
                assert.ok(await page.locator('.details-container').evaluate((el) =>
                    el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth), `${name} panels overflow at ${width}px`);
                console.log(`PASS ${name} at ${width}px`);
            }
        }
        await page.setViewportSize({width:390,height:844});
        await openProduct({listingPrice:100});
        await page.locator('.photo-slide:first-child:not(.skeleton)').waitFor();
        assert.equal(await page.locator('.skeleton-item:visible').count(), 0);
        assert.equal(await page.locator('.prod-price').textContent(), '$100.00');
        assert.equal(await page.locator('#productActions').evaluate(el=>el.inert), true);
        const photoAt = index => page.waitForFunction(i => {
            const track = document.getElementById('photoTrack');
            return Math.abs(track.scrollLeft - i * track.clientWidth) < 2;
        }, index);
        const next = page.locator('#nextImgBtn');
        await next.click();
        await photoAt(1);
        await next.click();
        await photoAt(0);
        // A swipe moves the row without showImage(), and the arrows must carry on from there.
        await page.locator('#photoTrack').evaluate(el => el.scrollTo({left: el.clientWidth, behavior: 'instant'}));
        await page.waitForTimeout(300);
        await next.click();
        await photoAt(0);
        await page.evaluate(()=>window.resolveUser({userId:'seller'}));
        await page.locator('#editListingBtn').waitFor();
        assert.equal(await page.locator('#buyBtn').isVisible(), false);
        assert.equal(reads, 1);
        assert.equal(salesRequests, 1);
        console.log('PASS mobile listing and gallery while auth, seller, sales and related products are pending');
        const eight = Array.from({length: 8}, (_, i) => ({url: `/images/shield-logo.svg?${i}`}));
        await openProduct({listingPrice:100, images: eight});
        const counter = text => page.locator('#photoCounter', {hasText: text}).waitFor();
        await counter('1 / 8');
        const pageTop = await page.evaluate(() => scrollY);
        // Looping back lands on the last photo without rushing past the others.
        assert.equal(await page.evaluate(() => {
            document.getElementById('prevImgBtn').click();
            const track = document.getElementById('photoTrack');
            return Math.round(track.scrollLeft / track.clientWidth);
        }), 7);
        await counter('8 / 8');
        await page.waitForFunction(() => {
            const strip = document.querySelector('.s-img-group').getBoundingClientRect();
            const thumb = document.querySelector('.s-img-col[aria-current]').getBoundingClientRect();
            return thumb.left >= strip.left - 1 && thumb.right <= strip.right + 1;
        });
        assert.equal(await page.evaluate(() => scrollY), pageTop, 'following the photo must not scroll the page');
        await page.getByRole('button', {name: 'Show photo 7 of 8'}).focus();
        await page.keyboard.press('Enter');
        await counter('7 / 8');
        assert.equal(await page.locator('.s-img-col[aria-current]').count(), 1);
        await openProduct({listingPrice:100, images:[{url:'/images/shield-logo.svg'}]});
        assert.equal(await page.locator('#photoCounter').isVisible(), false);
        console.log('PASS counter and thumbnails follow the photo');
        let mainPhoto, others;
        await page.route('**/photo-*.svg', route => {
            if (route.request().url().endsWith('photo-0.svg')) { mainPhoto = route; return; }
            others++;
            return route.fulfill({ path: path.join(root, 'public/images/shield-logo.svg') });
        });
        const waitingOnMain = async () => {
            mainPhoto = null;
            others = 0;
            await openProduct({listingPrice:100, images: [0, 1, 2].map(i => ({url: `/photo-${i}.svg`}))});
            await page.waitForTimeout(300);
            assert.ok(mainPhoto, 'main photo is requested');
            assert.equal(others, 0, 'the other photos wait for the main one');
        };
        const allLoaded = () => page.waitForFunction(() => !document.querySelector('.single-pro-image img[data-src], .photo-slide:not(:first-child).skeleton, .s-img-col:not(:first-child).skeleton'));
        await waitingOnMain();
        await mainPhoto.fulfill({ path: path.join(root, 'public/images/shield-logo.svg') });
        await allLoaded();
        await waitingOnMain();
        await mainPhoto.abort();
        await allLoaded();
        await waitingOnMain();
        await page.locator('#nextImgBtn').click();
        await allLoaded();
        await mainPhoto.abort();
        // Safari reports a cached photo as complete the moment its src is set.
        await page.addInitScript(() => {
            const { get } = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'complete');
            Object.defineProperty(HTMLImageElement.prototype, 'complete', {
                get() { return this.src.includes('/cached-') || get.call(this); }
            });
        });
        await openProduct({listingPrice:100, images: ['/cached-0.svg', '/photo-1.svg', '/photo-2.svg'].map(url => ({url}))});
        await allLoaded();
        console.log('PASS main photo loads first and cannot hold back the others');
        await openProduct({listingPrice:100, images:[{url:'/images/shield-logo.svg'}, {url:'/images/default-avatar.svg', isPrimary:true}]});
        for (const photos of ['.photo-slide img', '.s-img']) {
            assert.equal(await page.locator(photos).first().getAttribute('src'), '/images/default-avatar.svg');
        }
        assert.ok(await page.locator('#photoTrack').evaluate(el => Math.abs(el.clientWidth - el.clientHeight) < 2), 'photo frame is square');
        console.log('PASS main photo comes first in a square frame');
        let unblock;
        const stalled = new Promise(resolve => { unblock = resolve; });
        await page.route('**/fixture', async route => {
            await stalled;
            await route.fulfill({ json: null });
        }, { times: 1 });
        await page.goto('http://product.test/shop/product.html?id=test', { waitUntil: 'domcontentloaded' });
        const delay = page.locator('.listing-delay');
        assert.equal(await delay.isVisible(), false);
        await delay.evaluate(el => el.getAnimations().forEach(animation => animation.finish()));
        await delay.getByRole('link', {name:'Try again'}).waitFor();
        assert.equal(await delay.locator('a').evaluate(el => el.href), page.url());
        unblock();
        await page.getByRole('button',{name:'Try again'}).waitFor();
        assert.equal(await page.locator('.skeleton-item:visible').count(), 0);
        console.log('PASS missing listing recovery');
        await openProduct({listingPrice:100,quantity:0});
        await page.evaluate(()=>window.resolveUser(null));
        await page.getByText('Currently unavailable',{exact:true}).waitFor();
        assert.equal(await page.locator('#buyBtn').isVisible(), false);
        console.log('PASS unavailable stock disables purchase');
        const held = {status:'active', listingPrice:100, quantity:1, reservedQuantity:1};
        await openProduct(held);
        await page.evaluate(()=>window.resolveUser(null));
        await page.getByText('Currently unavailable',{exact:true}).waitFor();
        await page.evaluate(item=>window.stockChanged(item), held);
        await page.getByText(/Someone is checking out/).waitFor();
        assert.equal(await page.locator('#buyBtn').count(), 0);
        await page.evaluate(item=>window.stockChanged({...item, quantity:0, reservedQuantity:0}), held);
        await page.getByText('Currently unavailable',{exact:true}).waitFor();
        await page.evaluate(item=>window.stockChanged({...item, reservedQuantity:0}), held);
        await page.locator('#buyBtn').waitFor();
        assert.equal(await page.getByText(/Currently unavailable|Someone is/).count(), 0);
        assert.equal(await page.evaluate(()=>window.stopped), true);
        console.log('PASS held item says why and comes back by itself');
        await page.route('**/api/products/*/offer', route => {
            offersSent.push(route.request().postDataJSON().offerAmount);
            return offersSent.length === 1 ? route.abort() : route.fulfill({json: {}});
        });
        const offersSent = [];
        await openProduct({listingPrice:160});
        await page.evaluate(()=>window.resolveUser({userId:'buyer'}));
        const offerSheet = page.locator('#offerModal'), sentSheet = page.locator('#offerSent');
        const openOffer = () => page.locator('#productActions:not([inert]) #offerBtn').click();
        const sheetTop = () => offerSheet.evaluate(el => el.getBoundingClientRect().top);
        await openOffer();
        const scrolled = await page.evaluate(() => scrollY);
        assert.ok(scrolled > 0, 'the page must be scrolled for the jump check to mean anything');
        const early = await sheetTop();
        await offerSheet.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
        assert.ok(early > await sheetTop(), 'sheet slides up');
        assert.equal(await page.evaluate(() => scrollY), scrolled, 'opening keeps the scroll position');
        await page.mouse.click(195, 20);
        assert.equal(await offerSheet.isVisible(), true, 'sheet stays on screen while it slides away');
        await offerSheet.waitFor({state:'hidden'});
        await openOffer();
        await page.keyboard.press('Escape');
        await offerSheet.waitFor({state:'hidden'});
        await openOffer();
        await page.locator('.offer-suggestion').first().click();
        assert.equal(await page.locator('#sendOfferBtn').textContent(), 'Send offer · $144.00');
        await page.setViewportSize({width:320,height:568});
        assert.ok(await page.locator('#offerBody').evaluate(el => el.scrollHeight <= el.clientHeight), 'Send button must not cover the note on a small phone');
        await page.setViewportSize({width:390,height:844});
        assert.equal(await offerSheet.locator('.product-size').count(), 0, 'no "Size: undefined"');
        assert.equal(await page.locator('.offer-suggestion[aria-pressed=true]').count(), 1);
        for (const [amount, text] of [['160', 'Same as the asking price'], ['200', '$40.00 above asking']]) {
            await page.locator('#offerInput').fill(amount);
            assert.equal(await page.locator('#offerHelp').textContent(), text);
            assert.equal(await page.locator('#sendOfferBtn').isEnabled(), true, 'offers at or above asking can be sent');
        }
        await page.locator('#offerInput').fill('100.556');
        assert.equal(await page.locator('.offer-suggestion[aria-pressed=true]').count(), 0);
        assert.equal(await page.locator('#sendOfferBtn').textContent(), 'Send offer · $100.56');
        await page.locator('#sendOfferBtn').click();
        await page.locator('.offer-help.error', {hasText: 'Check your connection'}).waitFor();
        await page.locator('#sendOfferBtn').click();
        await sentSheet.waitFor();
        await offerSheet.waitFor({state:'hidden'});
        await sentSheet.locator('.modal-close').click();
        await sentSheet.waitFor({state:'hidden'});
        assert.equal(await page.evaluate(() => document.body.style.overflow), '');
        assert.deepEqual(offersSent, [100.56, 100.56], 'sends exactly the amount shown');
        assert.equal(await page.locator('body > [inert]').count(), 0, 'closing gives the page back');
        console.log('PASS mobile offer sheet slides, closes and sends');
        const untrusted = '<img src=x onerror="window.injected=true">';
        await openProduct({listingPrice:100, shipping:{service_name:untrusted}, description:untrusted});
        await page.evaluate(()=>window.resolveUser(null));
        await page.locator('#productActions:not([inert]) #buyBtn').waitFor();
        assert.deepEqual(errors, []);
        assert.equal(await page.locator('#detailShippingCarrier img, #detail-product img').count(), 0);
        assert.match(await page.locator('#detailShippingCarrier').textContent(), /<img/);
        assert.equal(await page.locator('#detail-product').textContent(), untrusted);
        console.log('PASS prepaid carrier and description remain plain text');
        await page.emulateMedia({ reducedMotion: 'reduce' });
        assert.equal(await page.locator('.detail-trigger i').first().evaluate((el) => getComputedStyle(el).transitionDuration), '0s');
        assert.equal(await page.locator('a[href="/terms#s8"]').count(), 1);
        assert.match(read('public/static/terms.html'), /id="s8"/);
        console.log('PASS reduced motion and Buyer Protection link');
        const staleListingStats = {listingPrice: 100, averageSalePrice: 999, lastSalePrice: 999};
        salesFixture = [10, 100, 110, 40, 130, 140].map((price, i) => ({createdAt: i + 1, price})).reverse();
        await openProduct(staleListingStats);
        await page.locator('#averageSalesPrice', {hasText: '$'}).waitFor();
        assert.equal(await page.locator('#averageSalesPrice').textContent(), '$88.33');
        assert.equal(await page.locator('#marketValue').textContent(), '$110.00', 'ValueAt is the middle of the last 5 sales');
        assert.equal(await page.locator('#lastSalePrice').textContent(), '$140.00');
        salesFixture = [{createdAt: 2, price: 140}, {createdAt: 1, price: 100}];
        await openProduct(staleListingStats);
        await page.locator('#marketValue', {hasText: '$'}).waitFor();
        assert.equal(await page.locator('#marketValue').textContent(), '$120.00', 'two middle sales meet halfway');
        salesFixture = [];
        await openProduct(staleListingStats);
        await page.locator('#averageSalesPrice', {hasText: '$0.00'}).waitFor();
        assert.equal(await page.locator('#marketValue').textContent(), '$0.00');
        assert.equal(await page.locator('#lastSalePrice').textContent(), '$0.00');
        console.log('PASS sale stats come from the sales list, not numbers saved on the listing');
    } finally {
        await browser.close();
    }
})().catch((error) => { console.error(error); process.exitCode = 1; });

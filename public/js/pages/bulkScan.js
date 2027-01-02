// Bulk upload: what the seller watches while their photos are sorted, then what was found
import { kindOf } from '../core/bulkItem.js';
import { countPhotos } from './bulkGroup.js';

const SCREEN = `
    <div class="bulk-scan-top">
        <div aria-live="polite"><h2 tabindex="-1"></h2><p></p></div>
        <button type="button" class="btn btn-secondary" data-bulk="stop"></button>
    </div>
    <div class="bulk-scan-field"></div>`;

const FOUND = { found: 'Found by style code', maybe: 'Looks close, needs your OK', review: 'Needs your review' };

/**
 * @param {HTMLElement} root
 * @param {{urlOf:(id:string)=>string}} desk
 * @returns {{read:(ids:string[])=>void, reveal:(items:Object[], loose:string[])=>void}}
 */
export function createScanScreen(root, { urlOf }) {
    root.innerHTML = SCREEN;
    const [title, text, button, field] = ['h2', 'p', 'button', '.bulk-scan-field'].map((selector) => root.querySelector(selector));

    function say(heading, words, action) {
        title.textContent = heading;
        text.textContent = words;
        button.textContent = action;
        const isNext = action !== 'Cancel'; // The way on is red, the way out isn't
        button.classList.toggle('btn-primary', isNext);
        button.classList.toggle('btn-secondary', !isNext);
    }

    function pictures(ids) {
        return ids.map((id, i) => {
            const photo = document.createElement('span');
            photo.className = 'bulk-scan-photo';
            photo.style.setProperty('--d', `${(0.3 + (i / ids.length) * 2).toFixed(2)}s`); // As the light reaches it
            const image = Object.assign(new Image(), { src: urlOf(id), alt: '' });
            image.style.viewTransitionName = `bulk-photo-${id}`; // So it glides into its item
            photo.append(image);
            return photo;
        });
    }

    function box(ids, name, words) {
        const one = document.createElement('div');
        one.className = 'bulk-scan-item';
        one.innerHTML = '<div></div><b></b><small></small>';
        one.firstChild.append(...pictures(ids));
        one.querySelector('b').textContent = name;
        one.querySelector('small').textContent = words;
        return one;
    }

    return {
        read(ids) {
            say('Reading your photos', "Looking for shapes, tags and style codes. This can take a minute or two. You can leave, and we'll keep going.", 'Cancel');
            const beam = Object.assign(document.createElement('div'), { className: 'bulk-beam' });
            const grid = Object.assign(document.createElement('div'), { className: 'bulk-scan-grid' });
            grid.append(...pictures(ids));
            field.replaceChildren(grid, beam);
        },
        reveal(items, loose) {
            say(`We found ${items.length} item${items.length === 1 ? '' : 's'}`, 'Next, check each one and set your prices.', 'See your items');
            const found = Object.assign(document.createElement('div'), { className: 'bulk-scan-items' });
            found.append(...items.map((item, i) => box(item.photoIds, item.title.trim() || `Item ${i + 1}`, FOUND[kindOf(item)])));
            if (loose.length) {
                const rest = box(loose, `${countPhotos(loose.length)} left over`, 'You can place these');
                rest.classList.add('bulk-scan-loose');
                found.append(rest);
            }
            field.replaceChildren(found);
        },
    };
}

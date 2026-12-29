// The rules for one bulk upload item. The page and the server both run these, so
// "ready" can't mean two things. An item's kind is worked out, never stored.
import { CATEGORIES, CONDITIONS, sizeOptions } from './listingShape.js';

// The most a seller's desk can hold: 10 items left over, plus 10 from the next batch
export const LIMITS = { unsorted: 40, items: 20, photosPerItem: 8, title: 80, brand: 60, description: 1000 };

// "found":  a style code was read off a tag photo still in this item, or the seller said yes
// "maybe":  it looks like a product, and the seller hasn't answered "Is this it?"
// "review": everything else, so an item we know nothing about always needs the seller's tick
export function kindOf({ match, answer, photoIds }) {
    if (!match || answer === 'no') return 'review';
    if (answer === 'yes' || photoIds.includes(match.proof)) return 'found';
    return match.proof ? 'review' : 'maybe';
}

// Where a value came from: "catalog", "tag", "ai", or '' once the seller has written their own.
// `filled` keeps what was suggested, { title: { from, value } }, so this is never out of date.
export function sourceOf({ match, answer, filled, ...item }, field) {
    const value = item[field], suggested = filled[field]?.value === value ? filled[field].from : '';
    if (!value) return '';
    if (answer === 'no') return suggested === 'catalog' ? '' : suggested;
    if (answer === 'yes' && match?.facts[field] === value && suggested !== 'tag') {
        // The size is still the one on the tag. The kind of item is the AI's, unless the catalog corrected it.
        return field === 'size' ? 'tag' : field === 'category' && suggested ? suggested : 'catalog';
    }
    return suggested;
}

// A size belongs to its category: a men's 10 isn't a women's 10. So the tag's size is read again
// for the new one, and a size the seller picked is asked for again.
const resize = (item, size) => ({ size: item.size && !sourceOf(item, 'size') ? '' : size, sizeOk: false });

// What changes when the seller says "Yes, that's it". Anything they wrote themselves stays.
export function yesTo(item) {
    const { size, ...facts } = item.match.facts;
    const changes = Object.fromEntries(Object.entries(facts).filter(([field, value]) => value && (!item[field] || sourceOf(item, field))));
    if (changes.category && changes.category !== item.category) Object.assign(changes, resize(item, size));
    return { ...changes, answer: 'yes', checked: false };
}

// What changes when it's the wrong product: the catalog's details go, and what the AI saw comes back
export function noTo(item) {
    const changes = { answer: 'no', checked: false };
    const seen = (field) => (item.filled[field]?.from !== 'catalog' && item.filled[field]?.value) || '';
    Object.keys(item.match.facts).filter((field) => sourceOf(item, field) === 'catalog').forEach((field) => { changes[field] = seen(field); });
    if ('category' in changes) Object.assign(changes, resize(item, changes.category && seen('size')));
    return changes;
}

// What the item still needs, in words. An empty list means it is ready to post.
export function needs(item) {
    const kind = kindOf(item);
    const sizes = sizeOptions(item.category);
    const missing = [
        [kind === 'maybe', 'confirm the product'],
        [!item.title.trim(), 'title'],
        [!item.brand.trim(), 'brand'],
        [!CATEGORIES.includes(item.category), 'category'],
        [sizes.length && !sizes.includes(item.size), item.category === 'unisex-collectibles' ? 'type' : 'size'],
        [sizes.includes(item.size) && sourceOf(item, 'size') === 'tag' && !item.sizeOk, 'confirm size'],
        [!CONDITIONS.includes(item.condition), 'condition'],
        [!(Number.isFinite(item.price) && item.price >= 0.01), 'price'],
        [!(Number.isSafeInteger(item.quantity) && item.quantity >= 1), 'quantity'],
        [!item.description.trim(), 'description'],
        [!item.photoIds.length, 'a photo'],
        [kind === 'review' && !item.checked, 'your review'],
    ];
    return missing.filter(([isMissing]) => isMissing).map(([, words]) => words);
}

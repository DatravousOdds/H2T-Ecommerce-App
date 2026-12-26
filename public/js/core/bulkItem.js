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
        [sizes.includes(item.size) && item.filled.size === 'tag' && !item.sizeOk, 'confirm size'],
        [!CONDITIONS.includes(item.condition), 'condition'],
        [!(Number.isFinite(item.price) && item.price >= 0.01), 'price'],
        [!item.description.trim(), 'description'],
        [!item.photoIds.length, 'a photo'],
        [kind === 'review' && !item.checked, 'your review'],
    ];
    return missing.filter(([isMissing]) => isMissing).map(([, words]) => words);
}

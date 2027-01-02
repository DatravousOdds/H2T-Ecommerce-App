// What a listing can be: its colors, sizes and usual package. No page or Firebase code
// here, so any page or the server can import it.

// Kept in sync with the color values men.js filters listings by.
export const colors = [
    { name: "Black",  value: "black" },
    { name: "White",  value: "white" },
    { name: "Multi",  value: "multi" },
    { name: "Blue",   value: "blue" },
    { name: "Grey",   value: "grey" },
    { name: "Red",    value: "red" },
    { name: "Yellow", value: "yellow" },
    { name: "Brown",  value: "brown" },
    { name: "Pink",   value: "pink" },
    { name: "Purple", value: "purple" },
    { name: "Green",  value: "green" },
    { name: "Orange", value: "orange" },
];

// Inches and pounds, by category without the men-/women- part.
export const CATEGORY_DEFAULTS = {
    'sneakers':    { length: 14, width: 10, height: 6,  weight: 2.5 },
    'shoes':       { length: 14, width: 10, height: 6,  weight: 3.0 },
    'apparel':     { length: 14, width: 12, height: 4,  weight: 1.5 },
    'bags':        { length: 14, width: 12, height: 6,  weight: 3.0 },
    't-shirts':    { length: 12, width: 9,  height: 2,  weight: 0.5 },
    'hoodies':     { length: 14, width: 12, height: 4,  weight: 1.5 },
    'pants':       { length: 14, width: 10, height: 3,  weight: 1.0 },
    'jackets':     { length: 16, width: 14, height: 5,  weight: 2.0 },
    'hats':        { length: 12, width: 10, height: 6,  weight: 0.5 },
    'accessories': { length: 8,  width: 6,  height: 2,  weight: 0.25 },
    'collectibles': { length: 6, width: 4,  height: 1,  weight: 0.2 },
    'other':       { length: 12, width: 9,  height: 4,  weight: 1.0 },
};

// 'men-sneakers' is packed as 'sneakers'
export const packageKind = (category) => category.split('-')[1] ?? 'other';

// What a carrier needs to know about where a prepaid package leaves from
export const isCompleteShipFrom = (shipping) => ['address', 'city', 'state', 'zipCode', 'country'].every(field => shipping?.[field]);

// The question sent to ShipStation for a price. The buyer isn't known yet, so it is
// priced to Kansas City, the middle of the US.
export function rateRequest({ length, width, height, weight, category }, fromPostalCode) {
    return {
        fromPostalCode, toState: 'MO', toCountry: 'US', toPostalCode: '64101',
        weight: { value: parseFloat(weight), units: 'pounds' },
        dimensions: { units: 'inches', length: parseFloat(length), width: parseFloat(width), height: parseFloat(height) },
        // "other" is too ambiguous a category to commit to a package type --
        // every other category ships in a box, so declaring it gets a more
        // accurate rate instead of ShipStation guessing from dimensions alone.
        ...(category !== 'other' && { packageCode: 'package' }),
    };
}

function createSneakerFields(sizeRange) {
    return [
        { type: "dropdown", name: "size", options: [...sizeRange]},
        { type: "text", name: "sku", options: []}
    ]
}

const kidsRange = Array.from({ length: 12 }, (_, i) => {
    if (i < 7) {
      return 10.5 + i * 0.5;
    }
    return 1 + (i - 7) * 0.5;
});

const mensRange = Array.from({length:17 }, (_,i) => {
    if (i > 12) {
      return i;
    }
    return 6 + i * 0.5;
})

const womenRange = Array.from({length: 17}, (_,i) => {
    return 4 + i * 0.5;
});

export const CATEGORY_FIELDS = {
    "women-sneakers":
    {
        fields: createSneakerFields(womenRange)
    },
    "men-sneakers":
    {
        fields: createSneakerFields(mensRange)
    },
    "kids-sneakers":
    {
        fields: createSneakerFields(kidsRange)
    },
    "men-shoes": {
        fields: createSneakerFields(mensRange)
    },
    "women-shoes": {
        fields: createSneakerFields(womenRange)
    },
    "women-bags": {
        fields: []
    },
    "apparel": {
        fields: [{ type: "dropdown", name:"size", options: ["XXS","XS", "S","M","L","XL","XXL"] }]
    },
    "hats": {
        fields: [{ type: "dropdown", name:"size", options: ['XS','S','M','L','XL','XXL'] }]
    },
    "accessories": {
        fields: [{ type: "dropdown", name:"size", options: ['OS','S/M','L/XL'] }]
    },
    "collectibles": {
        sizeLabel: "Type",
        fields: [{ type: "dropdown", name:"size", options: [
            "Trading Cards", "Vinyl Figures", "Hype Merch", "Plushies",
            "Enamel Pins", "Gaming Gear", "Comic Books", "Skate Decks"
        ] }]
    },
    "other": {
        fields: []
    }
}

// What a seller can list under, matching the form's own <option>s. Kids' sneakers
// are left out: only old listings still use them.
export const CATEGORIES = [
    'men-sneakers', 'men-apparel', 'men-shoes', 'men-hats', 'men-accessories',
    'women-sneakers', 'women-apparel', 'women-shoes', 'women-bags', 'women-accessories',
    'unisex-accessories', 'unisex-collectibles', 'other',
];

export const CONDITIONS = ['new', 'like new', 'good', 'fair', 'poor'];

// [] when the category has no size, like bags
export function sizeOptions(category) {
    if (!CATEGORIES.includes(category)) return [];
    const { fields } = CATEGORY_FIELDS[category] ?? CATEGORY_FIELDS[category.split('-')[1]];
    return (fields.find(field => field.name === 'size')?.options ?? []).map(String);
}

// Both the checkout quote and the saved order carry the server's rounded credit.
export function welcomePrice(originalPrice, welcomeCents) {
    const original = Math.round(Number(originalPrice) * 100);
    const dollars = cents => '$' + (cents / 100).toFixed(2);
    return {
        item: `<s>${dollars(original)}</s> <strong>${dollars(original - welcomeCents)}</strong>`,
        saving: `<span>5% welcome discount applied</span><strong>−${dollars(welcomeCents)}</strong>`
    };
}

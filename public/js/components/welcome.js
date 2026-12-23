import { seenWelcome, rememberWelcome, wireSignup } from './welcomeSignup.js';

const host = document.querySelector('#welcome-offer');
const root = host.attachShadow({ mode: 'open' });
root.append(host.querySelector('template').content);
const modal = root.querySelector('dialog');
const form = root.querySelector('form');

function showOffer() {
    if (seenWelcome()) return;
    if (document.hidden || document.querySelector('dialog[open], .modal.show, #cartDrawer.is-open') ||
        document.activeElement?.matches('input, textarea, [contenteditable=true]')) {
        setTimeout(showOffer, 2000);
        return;
    }
    modal.showModal();
}

setTimeout(showOffer, 60000);
modal.addEventListener('close', () => rememberWelcome(false));
modal.addEventListener('click', event => {
    if (event.target === modal || event.target.closest('.close,.skip,section button')) modal.close();
});

wireSignup(form, form.querySelector('[role=alert]'), () => {
    form.hidden = true;
    modal.querySelector('section').hidden = false;
    if (modal.open) modal.querySelector('section button').focus();
});

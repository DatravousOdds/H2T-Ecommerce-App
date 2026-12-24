const key = 'hexxo.welcome';

export function seenWelcome() {
    try { return localStorage.getItem(key) || sessionStorage.getItem(key); }
    catch { return false; }
}

export function rememberWelcome(subscribed) {
    try {
        if (subscribed) localStorage.setItem(key, 'subscribed');
        else sessionStorage.setItem(key, 'dismissed');
    } catch { /* Storage is optional. */ }
}

export function wireSignup(form, message, onSuccess) {
    const submit = form.querySelector('button[type=submit], button.submit');
    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (submit.disabled) return;
        const label = submit.textContent;
        submit.disabled = true;
        submit.textContent = 'Sending…';
        message.textContent = '';
        message.classList.remove('hidden');
        try {
            const response = await fetch('/api/welcome', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: form.querySelector('input').value.trim() })
            });
            const result = await response.json();
            if (!response.ok || !result.success) {
                message.textContent = result.message || 'Please try again.';
                return;
            }
            rememberWelcome(true);
            form.reset();
            onSuccess();
        } catch {
            message.textContent = 'Unable to send your code. Please try again.';
        } finally {
            submit.disabled = false;
            submit.textContent = label;
        }
    });
}

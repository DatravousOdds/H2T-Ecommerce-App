import { wireSignup } from './welcomeSignup.js';

const createNewsletter = () => {
    const newsletter = document.getElementById('newsletter');
    if (!newsletter) return;

    newsletter.innerHTML = `
    <div class="newstext">
          <!-- change later, look at planning sheet -->
          <h4>Sign Up for Newsletter</h4>
          <!-- change later, look at planning sheet -->
          <p>
            Get new listing alerts and <span>5% off your first order.</span>
          </p>
          <p class="signup-text hidden" role="status"></p>
    </div>
    <form class="form">
          <input type="email" placeholder="  Your email address" required />
          <button type="submit" class="normal">Sign Up</button>
    </form>

    `;

    const form = newsletter.querySelector('.form');
    const message = newsletter.querySelector('.signup-text');
    wireSignup(form, message, () => {
        form.classList.add('hidden');
        message.textContent = 'Check your inbox for your first-order code!';
    });
};

createNewsletter();

import { checkUserStatus } from "../auth/auth.js";
import { escapeHtml } from "../core/escapeHtml.js";

const sessionParams = new URLSearchParams(window.location.search);
const orderId = sessionParams.get("orderId");
const cardEl = document.getElementById("certificate-card");

function formatDate(timestampMs) {
    if (!timestampMs) return "--";
    return new Date(timestampMs).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}

function displayError(message) {
    cardEl.innerHTML = `
        <div class="certificate-error">
            <p>${escapeHtml(message)}</p>
        </div>
    `;
}

function displayCertificate(data) {
    cardEl.innerHTML = `
        <div class="certificate-seal"><i class="fa-solid fa-shield-halved"></i></div>
        <h1 class="certificate-title">Certificate of Authenticity</h1>
        <p class="certificate-subtitle">Issued by the Hexxo Authentication Team</p>

        <p class="certificate-item-name">${escapeHtml(data.itemName)}</p>
        ${data.itemBrand ? `<p class="certificate-item-brand">${escapeHtml(data.itemBrand)}</p>` : ""}

        <dl class="certificate-fields">
            <div class="certificate-field">
                <dt>Order ID</dt>
                <dd>${escapeHtml(data.orderId)}</dd>
            </div>
            <div class="certificate-field">
                <dt>Authenticated On</dt>
                <dd>${formatDate(data.authenticatedAt)}</dd>
            </div>
        </dl>

        <div class="certificate-qr" id="certificate-qr"></div>
        <p class="certificate-qr-hint">Scan to reopen this certificate -- use the scan icon in the site's search bar.</p>

        <div class="certificate-actions">
            <button type="button" class="certificate-print-btn" onclick="window.print()">Print Certificate</button>
        </div>
    `;

    // Encodes this certificate's own URL -- js/components/qrScanner.js
    // (the site-wide scan button in the nav search bar) decodes it and
    // navigates straight back here.
    if (window.QRCode) {
        new QRCode(document.getElementById("certificate-qr"), {
            text: `${window.location.origin}/certificate.html?orderId=${data.orderId}`,
            width: 128,
            height: 128,
        });
    }
}

async function init() {
    const currentUser = await checkUserStatus();

    if (!currentUser) {
        window.location.href = "/login";
        return;
    }

    if (!orderId) {
        displayError("No order specified.");
        return;
    }

    try {
        const response = await fetch(`/api/orders/${orderId}/authentication-certificate`, {
            headers: { "Authorization": `Bearer ${currentUser.idToken}` }
        });

        const result = await response.json();

        if (!response.ok) {
            displayError(result.message || "We couldn't load this certificate.");
            return;
        }

        displayCertificate(result.data);
    } catch (error) {
        console.error("Failed to load certificate:", error);
        displayError("We couldn't load this certificate. Please try again.");
    }
}

init();

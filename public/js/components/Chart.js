import { checkUserStatus } from "../auth/auth.js";
import { collection, db, getDocs, query, where } from "../api/firebase-client.js";
import { isPaidOrder, salePrice } from "../core/paidOrder.js";

function lastSixMonthBuckets() {
  const buckets = [];
  const now = new Date();
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    buckets.push({ label: d.toLocaleDateString("en-US", { month: "short" }), year: d.getFullYear(), month: d.getMonth() });
  }
  return buckets;
}

// Initialize the chart using Chart.js
// Runs directly rather than waiting on DOMContentLoaded: this is a deferred
// module script, so the DOM is already parsed by the time it executes. Other
// module scripts loaded earlier in profile.html (overview.js, products.js,
// etc.) do slow sequential Firestore awaits at their top level, which delays
// this file's own execution -- past the point DOMContentLoaded actually
// fires. Listening for that event here meant it had already fired, so this
// callback silently never ran and the chart never rendered.
(async () => {
  const ctx = document.getElementById("salesChart").getContext("2d");
  const currentUser = await checkUserStatus();

  const ordersRef = collection(db, "orders");
  const q = query(ordersRef, where("sellerId", "==", currentUser.userId));
  const snapshot = await getDocs(q);
  const orders = snapshot.docs.map((d) => d.data()).filter(isPaidOrder);

  const buckets = lastSixMonthBuckets();
  const salesByMonth = buckets.map((bucket) =>
    orders
      .filter((o) => {
        const d = new Date(o.createdAt * 1000);
        return d.getFullYear() === bucket.year && d.getMonth() === bucket.month;
      })
      .reduce((sum, o) => sum + salePrice(o), 0)
  );

  // Fetch and format data
  const salesData = {
    labels: buckets.map((b) => b.label),
    datasets: [
      {
        label: "Sales",
        data: salesByMonth,
        borderColor: "#dc2626",
        backgroundColor: "rgba(220, 38, 38, 0.1)",
        borderWidth: 2,
        fill: true,
        tension: 0.4,
      },
    ],
  };

  const config = {
    type: "line",
    data: salesData,
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        tooltip: {
          callbacks: {
            label: (context) => `Revenue: $${context.raw.toLocaleString()}`,
          },
        },
        legend: {
          display: false,
        },
      },
      scales: {
        y: {
          beginAtZero: true,
          ticks: {
            callback: (value) => `$${value.toLocaleString()}`,
          },
        },
      },
    },
  };

  new Chart(ctx, config);
})();

// Function to update chart with new data
function updateChart(newData) {
  if (salesChart) {
    salesChart.data.datasets[0].data = newData;
    salesChart.update();
  }
}
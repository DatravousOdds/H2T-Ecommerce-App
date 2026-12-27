// Analytics tab. Not named analytics.js because ad blockers block that name.
// One calendar decides the dates for the totals, both sales
// charts and Export. orders.js loads the orders and passes them in, again
// after every ship/deliver/cancel, so this file never queries Firestore.
import { isPaidOrder, saleDate, salePrice } from "../../../../core/paidOrder.js";
import {
  QUICK_RANGES, addDays, format, quickRange,
  ordersBetween, rangeLabel, chartPoints, groupByPoint,
} from "./salesDates.js";

const $ = (id) => document.getElementById(`analytics-${id}`);
const money = (value) => value.toLocaleString("en-US", { style: "currency", currency: "USD" });

let paidOrders = [];
const charts = {};

// What the page shows. customRange is only used when rangeKey is "custom".
let rangeKey = "month";
let customRange = null;

// What is being picked in the open calendar; lastDay is null after the first tap.
let firstDay = null;
let lastDay = null;
let shownMonth = null;

const currentRange = () => (rangeKey === "custom" ? customRange : quickRange(rangeKey, paidOrders));
const ordersShown = () => ordersBetween(paidOrders, ...currentRange());

/* ---------- Totals, charts, export ---------- */

export function renderAnalytics(orders) {
  paidOrders = orders.filter(isPaidOrder);
  $("dates-btn").disabled = false;
  render();
}

export function showAnalyticsUnavailable() {
  $("dates").textContent = "Unable to load your sales. Please reload the page.";
  document.querySelectorAll("#analytics .metrics-grid .stat-value").forEach((el) => {
    el.textContent = "Unavailable";
  });
}

function setStat(id, value) {
  $(id).querySelector(".stat-value").textContent = value;
}

function render() {
  const [start, end] = currentRange();
  const orders = ordersShown();
  const revenue = orders.reduce((sum, order) => sum + salePrice(order), 0);

  $("dates").textContent = rangeKey === "all" && !paidOrders.length ? "No sales yet" : rangeLabel(start, end);
  $("picked").textContent = QUICK_RANGES[rangeKey] || "Custom dates";
  $("export-btn").disabled = !orders.length;
  $("export-note").hidden = orders.length > 0;

  setStat("total-revenue", money(revenue));
  setStat("total-orders", orders.length.toLocaleString());
  setStat("average-order-value", orders.length ? money(revenue / orders.length) : "—");
  setStat("active-customers", new Set(orders.map((order) => order.buyerId).filter(Boolean)).size.toLocaleString());

  renderCharts(orders, start, end);
}

function renderCharts(orders, start, end) {
  // orders.js calls this while loading the Orders tab, so a blocked Chart.js
  // must not throw here: that would take Mark Shipped down with it.
  const canDraw = orders.length > 0 && Boolean(window.Chart);
  let message = ["No sales yet", "This fills in after your first paid order."];
  if (orders.length) message = ["Chart couldn't load", "Your totals above are still right. Try reloading the page."];
  else if (paidOrders.length) message = ["No sales in these dates", "Try picking more days."];

  const { points, unit } = chartPoints(start, end);
  document.querySelectorAll("#analytics .sales-chart").forEach((section) => {
    section.querySelector(".chart-tooltip").textContent = unit;
    section.querySelector(".chart-container").hidden = !canDraw;
    const empty = section.querySelector(".chart-empty");
    empty.hidden = canDraw;
    empty.querySelector("strong").textContent = message[0];
    empty.querySelector("span").textContent = message[1];
  });
  if (!canDraw) return;

  const groups = groupByPoint(orders, points);
  const labels = points.map((point) => point.label);
  charts.revenue ??= salesChart("revenueChart", "line", REVENUE_STYLE, money, (value) => `$${value.toLocaleString()}`);
  charts.orders ??= salesChart("orderTimelineBarChart", "bar", ORDERS_STYLE, (value) => `${value} ${value === 1 ? "order" : "orders"}`, (value) => value);
  showData(charts.revenue, labels, groups.map((group) => group.reduce((sum, order) => sum + salePrice(order), 0)));
  showData(charts.orders, labels, groups.map((group) => group.length));
}

// Reusing the chart, rather than building a new one, is what lets the old
// line and bars glide to the new numbers.
function showData(chart, labels, data) {
  chart.data.labels = labels;
  chart.data.datasets[0].data = data;
  chart.resize(); // its box may have just come back from hidden
  chart.update();
}

// Top-to-bottom fade. Chart.js asks for colors once before it has measured
// the chart, so that first time gets the plain top color.
const fade = (top, bottom) => ({ chart: { ctx, chartArea } }) => {
  if (!chartArea) return top;
  const gradient = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
  gradient.addColorStop(0, top);
  gradient.addColorStop(1, bottom);
  return gradient;
};

const REVENUE_STYLE = {
  borderColor: "#f30c1e",
  backgroundColor: fade("rgba(243, 12, 30, 0.38)", "rgba(243, 12, 30, 0)"),
  borderWidth: 3,
  borderCapStyle: "round",
  borderJoinStyle: "round",
  fill: true,
  cubicInterpolationMode: "monotone", // curves that never dip below $0
  pointRadius: 0,
  pointHoverRadius: 6,
  pointHoverBackgroundColor: "#f30c1e",
  pointHoverBorderColor: "#fff",
  pointHoverBorderWidth: 3,
};

const ORDERS_STYLE = {
  backgroundColor: fade("#070707", "#5b5b63"),
  hoverBackgroundColor: fade("#f30c1e", "#ff8a80"),
  borderRadius: 6,
  maxBarThickness: 36,
};

// Chart is the global from the Chart.js script tag in profile.html.
function salesChart(canvasId, type, style, tooltipText, axisText) {
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  return new Chart(document.getElementById(canvasId), {
    type,
    data: { labels: [], datasets: [{ data: [], ...style }] },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: calm ? false : { duration: 700, easing: "easeOutQuart" },
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          displayColors: false,
          backgroundColor: "#070707",
          padding: 12,
          cornerRadius: 8,
          bodyFont: { size: 14, weight: "bold" },
          callbacks: { label: (context) => tooltipText(context.raw) },
        },
      },
      scales: {
        x: { grid: { display: false }, border: { display: false }, ticks: { maxRotation: 0, autoSkipPadding: 14 } },
        y: {
          beginAtZero: true,
          grace: type === "line" ? "10%" : 0,
          grid: { color: "#f0f0f2" },
          border: { display: false },
          ticks: { precision: 0, maxTicksLimit: 6, callback: axisText },
        },
      },
    },
  });
}

// The charts are drawn while another tab is showing, so play them in when
// Analytics opens. selling.js has already shown the tab by this point.
document.querySelector('.nav-button[data-tab="analytics"]')?.addEventListener("click", () => {
  Object.values(charts).forEach((chart) => {
    if (!chart.canvas.offsetParent) return; // hidden: no sales in these dates
    chart.resize();
    chart.reset();
    chart.update();
  });
});

// Buyers can type their own email, and a spreadsheet runs any cell that starts
// like a formula, so those get a leading apostrophe.
const csvCell = (value) => `"${String(value).replace(/^[=+\-@\t\r]/, "'$&").replace(/"/g, '""')}"`;

function exportToCsv(orders) {
  const headers = ["Order ID", "Sale Date", "Buyer Email", "Item", "Brand", "Sale Price", "Status"];
  const rows = orders.map((o) => [
    o.id || "",
    saleDate(o).toLocaleDateString("en-US"),
    o.buyerEmail || "",
    o.item?.name || "",
    o.item?.brand || "",
    salePrice(o).toFixed(2),
    o.status || "",
  ]);

  const csvContent = [headers, ...rows]
    .map((row) => row.map(csvCell).join(","))
    .join("\n");

  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `orders-export-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/* ---------- Calendar ---------- */

const dayButton = (date) => $("days").querySelector(`[data-day="${date.getDate()}"]`);
const monthOf = (date, move = 0) => new Date(date.getFullYear(), date.getMonth() + move, 1);

function renderCalendar() {
  const today = addDays(new Date());
  const last = lastDay || firstDay;
  const [start, end] = currentRange();
  const unchanged = +firstDay === +start && +last === +end;

  $("month").textContent = format(shownMonth, { month: "long", year: "numeric" });
  $("next").disabled = monthOf(shownMonth, 1) > today;
  $("quick").innerHTML = Object.entries(QUICK_RANGES)
    .map(([key, name]) => `<button type="button" data-range="${key}" aria-pressed="${unchanged && key === rangeKey}">${name}</button>`)
    .join("");

  let html = "<span></span>".repeat(shownMonth.getDay());
  for (let date = shownMonth; date.getMonth() === shownMonth.getMonth(); date = addDays(date, 1)) {
    const isEnd = +date === +firstDay || +date === +last;
    const picked = date >= firstDay && date <= last;
    const classes = `${isEnd ? "is-end" : picked ? "is-between" : ""} ${+date === +today ? "is-today" : ""}`;
    const name = format(date, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
    html += `<button type="button" class="${classes}" data-day="${date.getDate()}" aria-label="${name}" aria-pressed="${picked}" ${date > today ? "disabled" : ""}>${date.getDate()}</button>`;
  }
  $("days").innerHTML = html;
  $("hint").textContent = lastDay ? rangeLabel(firstDay, lastDay) : "Now pick the last day";
}

function openCalendar() {
  [firstDay, lastDay] = currentRange();
  shownMonth = monthOf(lastDay);
  $("calendar").hidden = false;
  $("dates-btn").setAttribute("aria-expanded", "true");
  renderCalendar();
  ($("quick").querySelector('[aria-pressed="true"]') || dayButton(lastDay)).focus();
}

function closeCalendar({ returnFocus = true } = {}) {
  $("calendar").hidden = true;
  $("dates-btn").setAttribute("aria-expanded", "false");
  if (returnFocus) $("dates-btn").focus();
}

function pickDay(date) {
  if (lastDay) [firstDay, lastDay] = [date, null];
  else [firstDay, lastDay] = date < firstDay ? [date, firstDay] : [firstDay, date];
  renderCalendar();
  dayButton(date).focus();
}

function showPickedDates() {
  const picked = [firstDay, lastDay || firstDay];
  const [start, end] = currentRange();
  // Dates left as they were keep their quick range ("This month"), not "Custom dates".
  if (+picked[0] !== +start || +picked[1] !== +end) {
    rangeKey = "custom";
    customRange = picked;
  }
  closeCalendar();
  render();
}

function changeMonth(move) {
  shownMonth = monthOf(shownMonth, move);
  renderCalendar();
  // A button that turns itself off drops keyboard focus.
  if (move > 0 && $("next").disabled) $("prev").focus();
}

$("dates-btn").addEventListener("click", () => ($("calendar").hidden ? openCalendar() : closeCalendar()));
$("prev").addEventListener("click", () => changeMonth(-1));
$("next").addEventListener("click", () => changeMonth(1));
$("show").addEventListener("click", showPickedDates);
$("export-btn").addEventListener("click", () => exportToCsv(ordersShown()));

$("quick").addEventListener("click", (event) => {
  const { range } = event.target.dataset;
  if (!range) return;
  rangeKey = range;
  closeCalendar();
  render();
});

const dayFrom = (target) =>
  target.dataset.day && new Date(shownMonth.getFullYear(), shownMonth.getMonth(), Number(target.dataset.day));

$("days").addEventListener("click", (event) => {
  const date = dayFrom(event.target);
  if (date) pickDay(date);
});

$("days").addEventListener("keydown", (event) => {
  const move = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
  const from = dayFrom(event.target);
  if (!move || !from) return;
  event.preventDefault();
  const date = addDays(from, move);
  if (date > new Date()) return;
  shownMonth = monthOf(date);
  renderCalendar();
  dayButton(date).focus();
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("calendar").hidden) closeCalendar();
});
document.addEventListener("pointerdown", (event) => {
  if (!$("calendar").hidden && !event.target.closest(".analytics-actions")) closeCalendar({ returnFocus: false });
});

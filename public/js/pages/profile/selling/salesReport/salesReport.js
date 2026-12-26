// Analytics tab. Not named analytics.js because ad blockers block that name.
// One calendar decides the dates for the totals, both sales
// charts and Export. orders.js loads the orders and passes them in, again
// after every ship/deliver/cancel, so this file never queries Firestore.
import { isPaidOrder, salePrice } from "../../../../core/paidOrder.js";
import {
  QUICK_RANGES, addDays, format, orderDate, quickRange,
  ordersBetween, rangeLabel, chartPoints, groupByPoint,
} from "./salesDates.js";

const $ = (id) => document.getElementById(`analytics-${id}`);
const money = (value) => value.toLocaleString("en-US", { style: "currency", currency: "USD" });

let paidOrders = [];
let charts = [];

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
  charts.forEach((chart) => chart.destroy());
  charts = [];

  const { points, unit } = chartPoints(start, end);
  document.querySelectorAll("#analytics .sales-chart").forEach((section) => {
    section.querySelector(".chart-tooltip").textContent = unit;
    section.querySelector(".chart-container").hidden = !orders.length;
    const empty = section.querySelector(".chart-empty");
    empty.hidden = orders.length > 0;
    empty.querySelector("strong").textContent = paidOrders.length ? "No sales in these dates" : "No sales yet";
    empty.querySelector("span").textContent = paidOrders.length ? "Try picking more days." : "This fills in after your first paid order.";
  });
  if (!orders.length) return;

  const groups = groupByPoint(orders, points);
  const labels = points.map((point) => point.label);
  charts = [
    salesChart("revenueChart", "line", labels, groups.map((group) => group.reduce((sum, order) => sum + salePrice(order), 0)), {
      borderColor: "#dc2626",
      backgroundColor: "rgba(220, 38, 38, 0.1)",
      borderWidth: 2,
      fill: true,
      pointRadius: 3,
      pointBackgroundColor: "#dc2626",
    }, money, (value) => `$${value.toLocaleString()}`),
    salesChart("orderTimelineBarChart", "bar", labels, groups.map((group) => group.length), {
      backgroundColor: "#070707",
      borderRadius: 4,
      maxBarThickness: 44,
    }, (value) => `${value} ${value === 1 ? "order" : "orders"}`, (value) => value),
  ];
}

// Chart is the global from the Chart.js script tag in profile.html.
function salesChart(canvasId, type, labels, data, style, tooltipText, axisText) {
  return new Chart(document.getElementById(canvasId), {
    type,
    data: { labels, datasets: [{ data, ...style }] },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: { displayColors: false, callbacks: { label: (context) => tooltipText(context.raw) } },
      },
      scales: {
        x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkipPadding: 14 } },
        y: { beginAtZero: true, ticks: { precision: 0, maxTicksLimit: 6, callback: axisText } },
      },
    },
  });
}

function exportToCsv(orders) {
  const headers = ["Order ID", "Date", "Buyer Email", "Item", "Brand", "Sale Price", "Status"];
  const rows = orders.map((o) => [
    o.id || "",
    orderDate(o).toLocaleDateString("en-US"),
    o.buyerEmail || "",
    o.item?.name || "",
    o.item?.brand || "",
    salePrice(o).toFixed(2),
    o.status || "",
  ]);

  const csvContent = [headers, ...rows]
    .map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(","))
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

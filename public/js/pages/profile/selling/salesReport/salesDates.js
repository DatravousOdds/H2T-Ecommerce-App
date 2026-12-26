// Date math for the Analytics tab. No page code, so node can test it:
// node scripts/checkSalesDates.js
// Every date here is midnight, local time.

export const QUICK_RANGES = {
  today: "Today",
  week: "Last 7 days",
  month: "This month",
  year: "This year",
  all: "All time",
};

export const addDays = (date, days = 0) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

export const format = (date, options) => date.toLocaleDateString("en-US", options);

// createdAt is Stripe's seconds; the oldest orders used a Firestore Timestamp.
export function orderDate(order) {
  return typeof order.createdAt === "number"
    ? new Date(order.createdAt * 1000)
    : order.createdAt?.toDate?.() ?? new Date(NaN);
}

// First and last day (both included) of a quick range.
export function quickRange(key, orders, now = new Date()) {
  const today = addDays(now);
  if (key === "all") {
    const times = orders.map((order) => orderDate(order).getTime()).filter(Number.isFinite);
    return [times.length ? addDays(new Date(Math.min(...times))) : today, today];
  }
  const starts = {
    today,
    week: addDays(today, -6),
    month: new Date(now.getFullYear(), now.getMonth(), 1),
    year: new Date(now.getFullYear(), 0, 1),
  };
  return [starts[key], today];
}

export function ordersBetween(orders, start, end) {
  const stop = addDays(end, 1);
  return orders.filter((order) => {
    const date = orderDate(order);
    return date >= start && date < stop;
  });
}

export function rangeLabel(start, end) {
  const long = { month: "short", day: "numeric", year: "numeric" };
  if (+start === +end) return format(start, long);
  const sameYear = start.getFullYear() === end.getFullYear();
  return `${format(start, sameYear ? { month: "short", day: "numeric" } : long)} – ${format(end, long)}`;
}

// Splits the range into chart points: hours for one day, days up to about six
// weeks, months beyond that. Each point runs until the next one starts.
export function chartPoints(start, end) {
  const days = Math.round((end - start) / 86400000) + 1; // round: clock changes make 23/25h days
  const points = [];

  if (days === 1) {
    for (let hour = 0; hour < 24; hour += 3) {
      const from = new Date(start.getFullYear(), start.getMonth(), start.getDate(), hour);
      points.push({ from, label: from.toLocaleTimeString("en-US", { hour: "numeric" }) });
    }
    return { points, unit: "Every 3 hours" };
  }

  if (days <= 45) {
    for (let from = start; from <= end; from = addDays(from, 1)) {
      points.push({ from, label: format(from, { month: "short", day: "numeric" }) });
    }
    return { points, unit: "By day" };
  }

  const manyYears = start.getFullYear() !== end.getFullYear();
  for (let from = new Date(start.getFullYear(), start.getMonth(), 1); from <= end; from = new Date(from.getFullYear(), from.getMonth() + 1, 1)) {
    points.push({ from, label: format(from, manyYears ? { month: "short", year: "numeric" } : { month: "short" }) });
  }
  return { points, unit: "By month" };
}

// Puts each order in the chart point it belongs to.
export function groupByPoint(orders, points) {
  return points.map(({ from }, i) =>
    orders.filter((order) => {
      const date = orderDate(order);
      return date >= from && (!points[i + 1] || date < points[i + 1].from);
    })
  );
}

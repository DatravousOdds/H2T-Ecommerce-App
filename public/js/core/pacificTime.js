// Drops go live at midnight Pacific for everyone, and days on the release
// calendar are counted in Pacific time, wherever the seller or shopper is.
export const pacific = (date, options = {}, locale = "en-US") =>
  date.toLocaleDateString(locale, { timeZone: "America/Los_Angeles", ...options });

// The Pacific day a moment falls on, as "2027-01-09".
export const pacificDay = (date) => pacific(date, {}, "en-CA");

// The moment "2027-01-09" starts in Pacific time. Pacific is 7 hours behind UTC in
// summer and 8 in winter; the wrong guess in winter lands on the day before.
export function pacificMidnight(day) {
  const summer = new Date(`${day}T00:00:00-07:00`);
  return pacificDay(summer) === day ? summer : new Date(`${day}T00:00:00-08:00`);
}

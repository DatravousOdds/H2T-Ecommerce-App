import { countdownParts, countdownDigits } from "../core/releaseCards.js";

const still = window.matchMedia("(prefers-reduced-motion: reduce)");

// Roll one digit: the old one leaves upward while the new one rises into place.
function roll(cell, digit) {
  const old = cell.lastElementChild;
  if (old.textContent === digit) return;
  while (cell.children.length > 1) cell.firstElementChild.remove();
  if (still.matches) {
    old.textContent = digit;
    return;
  }
  const next = document.createElement("u");
  next.textContent = digit;
  cell.append(next);
  const motion = { duration: 420, easing: "cubic-bezier(.22,1,.36,1)", fill: "both" };
  next.animate([{ transform: "translateY(100%)", opacity: 0 }, { transform: "none", opacity: 1 }], motion);
  old.animate([{ transform: "none", opacity: 1 }, { transform: "translateY(-100%)", opacity: 0 }], motion)
    .onfinish = () => old.remove();
}

let redraw;

function update(countdown, onDrop) {
  const left = Number(countdown.dataset.dropAt) - Date.now();
  const units = countdown.querySelectorAll("b");
  countdownParts(left).forEach((value, i) => {
    // Going from 100 days to 99 drops a digit, so that unit is redrawn.
    if (units[i].children.length !== value.length) units[i].innerHTML = countdownDigits(value);
    else [...value].forEach((digit, j) => roll(units[i].children[j], digit));
  });
  if (left > 0 || countdown.dataset.done) return;

  countdown.dataset.done = "true";
  // Timers, because animations pause in hidden tabs.
  setTimeout(() => {
    countdown.parentElement.querySelector(".drop-label").hidden = true;
    countdown.outerHTML = '<p class="drop-out">Out now</p>';
  }, 800);
  // Drops land together at midnight, so they share one redraw.
  clearTimeout(redraw);
  redraw = setTimeout(onDrop, 3000);
}

// Keeps every countdown on the page running, including cards drawn later.
// `onDrop` runs once shortly after one or more reach zero.
export function startDropCountdowns(onDrop) {
  const tick = () => {
    document.querySelectorAll(".drop-count").forEach(countdown => update(countdown, onDrop));
    // Drops are on whole seconds, so waking just after each one skips none.
    setTimeout(tick, 1005 - (Date.now() % 1000));
  };
  tick();
}

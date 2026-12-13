import { forgetOffline, onOfflineChange, readOffline, unlockOffline } from "./offline-store.js";

import { mountDocuments } from "./offline-documents.js";
import { lockDocuments } from "./offline-document-store.js";

const form = document.querySelector("form");
const input = form.querySelector("input");
const submit = form.querySelector("button");
const message = document.querySelector("#schedule-status");
const error = document.querySelector("#schedule-error");
const schedule = document.querySelector("#schedule-heading");
const container = document.querySelector("#trips");
const tripId = location.pathname.split("/")[2];
let generation = 0;
let reconnecting = false;
let timer;

function add(parent, tag, text = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  parent.append(node);
  return node;
}

function lock() {
  generation++;
  clearTimeout(timer);
  container.replaceChildren();
  form.reset();
  submit.disabled = false;
  input.removeAttribute("aria-invalid");
  form.hidden = true;
  error.textContent = "";
  message.textContent = "";
}

async function start() {
  lock();
  if (reconnecting) return;
  const current = generation;
  try {
    const { records } = await readOffline();
    if (generation !== current) return;
    if (!records.length) {
      message.textContent = "No saved trips on this device.";
      return;
    }
    if (tripId && !records.some((record) => record.tripId === tripId)) {
      message.textContent = "This trip isn’t saved. Choose another saved trip after unlocking.";
    }
    form.hidden = false;
  } catch {
    message.textContent = "Device storage unavailable. Reconnect to view your trips.";
  }
}

// Copies saved with earlier readers can still contain a repeated meeting point.
function locationKey(value) {
  return value.trim().normalize().replace(/\s+/g, " ").toLowerCase();
}

function showLocation(parent, icon, label, value) {
  const row = add(parent, "div");
  row.className = "location";
  row.append(document.querySelector(icon).content.cloneNode(true));
  add(add(row, "p", label), "span", value);
}

function display(trips, selected) {
  container.replaceChildren();
  if (trips.length > 1 || !selected) {
    const nav = add(container, "nav");
    nav.setAttribute("aria-label", "Saved trips");
    for (const trip of trips) {
      const button = add(nav, "button", trip.name);
      button.setAttribute("aria-pressed", String(trip === selected));
      button.onclick = () => display(trips, trip);
    }
    if (!selected) nav.querySelector("button").focus();
  }
  const titleRow = add(container, "div");
  titleRow.className = "trip-heading";
  const heading = selected && add(titleRow, "h3", selected.name);
  add(titleRow, "button", "Lock trips").onclick = () => {
    void start();
    schedule.focus();
  };
  if (!selected) {
    message.textContent = "Choose a saved trip.";
    const nextExpiry = Math.min(...trips.map((trip) => trip.expires));
    timer = setTimeout(start, Math.max(0, nextExpiry - Date.now()));
    return;
  }
  message.textContent = "";
  const { savedAt, expires, timezone, days } = selected;
  const format = new Intl.DateTimeFormat("en", { timeZone: timezone, dateStyle: "medium", timeStyle: "short", hourCycle: "h23" });
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
  add(container, "p", "Last sync " + format.format(savedAt) + " · Expires " + format.format(expires) + " · " + timezone);
  if (!days.length) add(container, "p", "No days planned.");
  const dates = [];
  for (const { date, stops } of days) {
    const section = add(container, "section");
    dates.push({ date, label: add(section, "h4") });
    if (!stops.length) add(section, "p", "No activities planned.");
    for (const stop of stops) {
      const row = add(section, "article");
      add(row, "time", stop.time);
      const body = add(row, "div");
      const title = add(body, "strong", stop.title);
      if (stop.status === "CANCELLED") title.className = "cancelled";
      const status = { IN_PROGRESS: "In progress", CANCELLED: "Cancelled", DONE: "Done" }[stop.status];
      if (status) add(body, "p", status);
      const meeting = stop.meeting && locationKey(stop.meeting) !== locationKey(stop.place);
      if (stop.place) showLocation(body, "#destination-icon", meeting ? "Destination " : "", stop.place);
      if (meeting) showLocation(body, "#meeting-icon", "Meet at ", stop.meeting);
    }
  }
  const remove = add(container, "button", "Remove offline copy");
  remove.className = "remove";
  remove.onclick = async () => {
    if (!confirm("Remove this itinerary from this device?")) return;
    lock();
    schedule.focus();
    try {
      await forgetOffline(selected.tripId);
      await start();
    } catch {
      message.textContent = "Could not remove the copy. Check browser storage.";
    }
  };

  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" });
  const dateLabel = new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric",
  });
  function tick() {
    clearTimeout(timer);
    const now = Date.now();
    const remaining = Math.min(...trips.map((trip) => trip.expires)) - now;
    if (remaining <= 0 || trips.some((trip) => trip.savedAt > now)) return start();
    const today = day.format(now);
    for (const { date, label } of dates) {
      label.classList.toggle("today", date === today);
      label.textContent = (date === today ? "Today · " : "") + dateLabel.format(new Date(date + "T00:00:00Z"));
    }
    timer = setTimeout(tick, Math.min(remaining, 60000 - now % 60000));
  }
  tick();
}

form.onsubmit = async (event) => {
  event.preventDefault();
  const current = ++generation;
  const pending = unlockOffline(input.value);
  form.reset();
  submit.disabled = true;
  input.removeAttribute("aria-invalid");
  message.textContent = "Unlocking…";
  error.textContent = "";
  try {
    const trips = await pending;
    if (current !== generation) return;
    if (!trips.length) return start();
    form.hidden = true;
    display(trips, tripId ? trips.find((trip) => trip.tripId === tripId) : trips[0]);
  } catch {
    if (current !== generation) return;
    container.replaceChildren();
    form.hidden = false;
    submit.disabled = false;
    message.textContent = "";
    input.setAttribute("aria-invalid", "true");
    error.textContent = "Could not unlock. Check your offline passphrase or reconnect.";
    input.focus();
  }
};

// Only failed app navigations can enter the reader. A direct visit to the
// public asset must not bypass online auth, membership or redirect checks.
if (location.pathname === "/offline.html") {
  location.replace("/");
} else {
  if (location.pathname.endsWith("/documents")) {
    const section = document.querySelector(".documents");
    section.parentElement.prepend(section);
    document.querySelector(".jump").remove();
  } else if (location.pathname.endsWith("/checklist")) {
    document.querySelector("h1").textContent = "Checklist needs a connection";
  }
  const documents = mountDocuments(document.querySelector("#offline-documents"));
  if ("BroadcastChannel" in window) onOfflineChange(start);
  async function reconnect() {
    if (reconnecting) return;
    reconnecting = true;
    documents.suspend();
    lock();
    // A connectivity hint can fire during a still-offline navigation. A HEAD
    // request bypasses the worker cache and never sends session information.
    try {
      await fetch("/sw.js", {
        method: "HEAD", cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(5000),
      });
      await lockDocuments().catch(() => {});
      if (reconnecting) location.reload();
    } catch {
      reconnecting = false;
      documents.resume();
      void start();
    }
  }
  window.addEventListener("online", reconnect);
  window.addEventListener("pagehide", () => {
    reconnecting = false;
    window.removeEventListener("online", reconnect);
    lock();
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) location.reload();
  });
  document.addEventListener("visibilitychange", () => document.hidden ? lock() : start());
  void start();
}

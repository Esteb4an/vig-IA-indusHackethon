// App shell: routing, live WebSocket, theme and the sidebar.
import { $, $$, api, closeDialog, errorToast } from "./util.js";
import { bus, loadSettings, refreshBadge, state } from "./store.js";
import * as live from "./views/live.js";
import * as camera from "./views/camera.js";
import * as zones from "./views/zones.js";
import * as violations from "./views/violations.js";
import * as analytics from "./views/analytics.js";
import * as reports from "./views/reports.js";
import * as analyze from "./views/analyze.js";
import * as settings from "./views/settings.js";
import * as audio from "./views/audio.js";
import * as emergencies from "./views/emergencies.js";

// ---- alertas de sonido PPE -------------------------------------------------------------------

const SOUNDS = {
  helmet:   new Audio("/static/sounds/sin_casco.mp3"),
  vest:     new Audio("/static/sounds/sin_chaleco.mp3"),
  mask:     new Audio("/static/sounds/sin_barbijo.mp3"),
  complete: new Audio("/static/sounds/sin_epp_completo.mp3"),
};

// Precarga los archivos
Object.values(SOUNDS).forEach(a => { a.preload = "auto"; a.load(); });

let soundAlertsEnabled = false;
try { soundAlertsEnabled = localStorage.getItem("ppe-sound-alerts") === "true"; } catch {}

// Cola de reproducción: solo suena un audio a la vez
let _soundPlaying = false;
const _soundQueue = [];
const _soundLastPlayed = {};   // key → timestamp, para cooldown por tipo
const SOUND_COOLDOWN_MS = 15000; // 15 segundos por tipo antes de repetirlo

function _playNext() {
  if (_soundPlaying || _soundQueue.length === 0) return;
  const audio = _soundQueue.shift();
  _soundPlaying = true;
  audio.currentTime = 0;
  audio.play().catch(() => { _soundPlaying = false; _playNext(); });
  audio.onended = () => { _soundPlaying = false; _playNext(); };
}

function setSoundAlerts(enabled) {
  soundAlertsEnabled = enabled;
  try { localStorage.setItem("ppe-sound-alerts", enabled); } catch {}
  const btn = $("#sound-btn");
  if (!btn) return;
  btn.title = enabled ? "Alertas de sonido: ON" : "Alertas de sonido: OFF";
  btn.classList.toggle("sound-on", enabled);
  btn.querySelector("use").setAttribute("href", enabled ? "#i-bell" : "#i-bell-off");
}

function playViolationSound(missing) {
  if (!soundAlertsEnabled || !missing?.length) return;

  let key;
  let sound;
  if (missing.length >= 2) {
    key = "complete"; sound = SOUNDS.complete;
  } else if (missing[0] === "helmet") {
    key = "helmet";   sound = SOUNDS.helmet;
  } else if (missing[0] === "vest") {
    key = "vest";     sound = SOUNDS.vest;
  } else if (missing[0] === "mask") {
    key = "mask";     sound = SOUNDS.mask;
  }
  if (!sound) return;

  // Cooldown: no encolar el mismo sonido si se reprodujo hace menos de 15s
  const now = Date.now();
  if (_soundLastPlayed[key] && now - _soundLastPlayed[key] < SOUND_COOLDOWN_MS) return;
  _soundLastPlayed[key] = now;

  _soundQueue.push(sound);
  _playNext();
}

// ---- live events -------------------------------------------------------------------------

function setConn(ok, text) {
  for (const el of [$("#conn"), $("#conn-m")]) {
    el.classList.toggle("ok", ok);
    el.classList.toggle("bad", !ok);
    const span = el.querySelector("span");
    if (span) span.textContent = text;
  }
}

let retry = 1000;
function connect() {
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  ws.onopen = () => { retry = 1000; setConn(true, "live"); bus.emit({ type: "connected" }); };
  ws.onmessage = (e) => { try { bus.emit(JSON.parse(e.data)); } catch { /* ignore */ } };
  ws.onclose = (e) => {
    setConn(false, "offline");
    if (e.code === 4401) { location.href = "/login"; return; }
    setTimeout(connect, retry);
    retry = Math.min(retry * 2, 15000);
  };
}

// ---- theme -----------------------------------------------------------------------------------

function currentTheme() {
  return document.documentElement.dataset.theme
    || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
}
function paintThemeIcon() {
  $("#theme-btn use").setAttribute("href", currentTheme() === "dark" ? "#i-sun" : "#i-moon");
}
$("#theme-btn").addEventListener("click", () => {
  const next = currentTheme() === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("ppe-theme", next); } catch { /* private mode */ }
  paintThemeIcon();
  bus.emit({ type: "theme" });
});

// ---- mobile menu -----------------------------------------------------------------------------

const closeMenu = () => { $("#sidebar").classList.remove("open"); $("#scrim").hidden = true; };
$("#menu-btn").addEventListener("click", () => { $("#sidebar").classList.add("open"); $("#scrim").hidden = false; });
$("#scrim").addEventListener("click", closeMenu);

$("#logout-btn").addEventListener("click", async () => {
  await api("/api/auth/logout", { method: "POST" });
  location.href = "/login";
});

// ---- router ----------------------------------------------------------------------------------

const routes = [
  [/^#\/live$/, live, "live"],
  [/^#\/cameras\/([\w-]+)\/zones$/, zones, "live"],
  [/^#\/cameras\/([\w-]+)$/, camera, "live"],
  [/^#\/violations(?:\/(\w+))?$/, violations, "violations"],
  [/^#\/analytics$/, analytics, "analytics"],
  [/^#\/reports$/, reports, "reports"],
  [/^#\/analyze(?:\/(\w+))?$/, analyze, "analyze"],
  [/^#\/audio$/, audio, "audio"],
  [/^#\/emergencies$/, emergencies, "emergencies"],
  [/^#\/settings(?:\/([\w-]+))?$/, settings, "settings"],
];

let unmount = null;
let navToken = 0;
async function route() {
  const hash = location.hash || "#/live";
  const [path, query] = hash.split("?");
  const match = routes.find(([re]) => re.test(path));
  if (!match) { location.hash = "#/live"; return; }
  const [re, view, nav] = match;
  const params = path.match(re).slice(1);
  $$(".nav a").forEach((a) => a.classList.toggle("active", a.dataset.nav === nav));
  closeMenu();
  closeDialog(); // a dialog belongs to the page that opened it (back button, links in toasts)
  const token = ++navToken;
  if (unmount) { try { unmount(); } catch (e) { console.error(e); } unmount = null; }
  // A fresh container per page, so listeners from the previous page go away with it.
  const main = document.createElement("div");
  $("#main").replaceChildren(main);
  window.scrollTo(0, 0);
  try {
    const u = await view.mount(main, params, new URLSearchParams(query || ""));
    if (token !== navToken) { u?.(); return; }
    unmount = u || null;
  } catch (e) {
    if (token === navToken) {
      main.innerHTML = `<div class="empty"><h3>Could not load this page</h3><p>${String(e.message || e).replace(/</g, "&lt;")}</p></div>`;
    }
    console.error(e);
  }
  $("#main").focus({ preventScroll: true });
}
window.addEventListener("hashchange", route);

// ---- boot ----------------------------------------------------------------------------------------

(async function boot() {
  paintThemeIcon();

  // Inicializa el botón de sonido con el estado guardado
  setSoundAlerts(soundAlertsEnabled);
  $("#sound-btn").addEventListener("click", () => setSoundAlerts(!soundAlertsEnabled));

  try {
    state.auth = await api("/api/auth/status");
    $("#logout-btn").hidden = !state.auth.enabled;
    await loadSettings();
  } catch (e) { errorToast(e); }
  connect();
  refreshBadge();
  setInterval(refreshBadge, 10000);
  bus.on((m) => {
    if ((m.type === "violation" && m.event !== "updated") || m.type === "camera") refreshBadge();
    if (m.type === "audio_event") {
      const b = $("#badge-emergencies");
      if (b) { b.hidden = false; b.textContent = parseInt(b.textContent || "0") + 1; }
    }
    // Reproducir sonido al abrir una violación de EPP
    if (m.type === "violation" && m.event === "opened" && m.violation?.kind === "ppe") {
      playViolationSound(m.violation.missing);
    }
  });
  const clock = () => {
    const d = new Date();
    $("#sb-clock").textContent = `${d.toLocaleDateString([], { weekday: "short", day: "2-digit", month: "short" })}  ${d.toLocaleTimeString([], { hour12: false })}`;
  };
  clock();
  setInterval(clock, 1000);
  route();
})();


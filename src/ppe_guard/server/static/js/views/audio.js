// Audio monitoring view: microphone list, start/stop workers, live RMS meter, event log.
import { $, $$, api, errorToast, html, icon, raw, render, fmtTime, toast, confirmDialog } from "../util.js";
import { bus } from "../store.js";

// ---- helpers -------------------------------------------------------------------------

function kindBadge(kind) {
  if (kind === "scream")    return html`<span class="pill bad">🗣 Scream</span>`;
  if (kind === "explosion") return html`<span class="pill bad">💥 Explosion</span>`;
  return html`<span class="pill warn">🔊 Loud noise</span>`;
}

function statusDot(status) {
  const color = status === "running" ? "good" : status === "error" ? "bad" : "muted";
  return raw(`<span class="status-dot ${color}"></span>`);
}

function rmsBar(rms, threshold) {
  const pct = Math.min(100, (rms / Math.max(threshold, 0.01)) * 100);
  const danger = rms >= threshold;
  return raw(`
    <div class="rms-bar-wrap" title="RMS: ${rms.toFixed(4)} / threshold: ${threshold.toFixed(2)}">
      <div class="rms-bar ${danger ? "danger" : ""}" style="width:${pct.toFixed(1)}%"></div>
    </div>`);
}

// ---- main view -----------------------------------------------------------------------

export async function mount(el) {
  let workers = [];
  let devices = [];
  let selectedDevice = null;

  // ---- fetch data ------------------------------------------------------------------

  async function loadAll() {
    [workers, devices] = await Promise.all([
      api("/api/audio"),
      api("/api/audio/devices"),
    ]);
    render(el, buildPage());
    bindEvents();
  }

  // ---- render ----------------------------------------------------------------------

  function buildPage() {
    const runningIds = new Set(workers.filter(w => w.status === "running").map(w => w.device_id));
    const deviceOptions = devices.length
      ? devices.filter(d => !d.error).map(d =>
          html`<option value="${d.id}" ${runningIds.has(d.id) ? raw('disabled') : ""}>${d.name} (id: ${d.id})</option>`)
      : [html`<option disabled>No microphones found</option>`];

    const errorDevice = devices.find(d => d.error);

    return html`
      <div class="page-head">
        <h1>${icon("radio")} Audio Monitor</h1>
        <p class="text-2">Detects screams and explosions from a microphone in real time.</p>
      </div>

      ${errorDevice ? html`
        <div class="card warn-banner">
          ${icon("alert")} sounddevice not installed.
          Run <code>pip install sounddevice</code> in your virtual environment and restart the server.
        </div>` : ""}

      <!-- Add microphone -->
      <section class="card" id="add-card">
        <h2 class="card-title">${icon("plus")} Start microphone monitor</h2>
        <form id="add-form" class="form-grid">
          <label class="field">
            <span>Microphone device</span>
            <select name="device_id" id="device-select">
              <option value="" disabled selected>— select a device —</option>
              ${deviceOptions}
            </select>
          </label>
          <label class="field">
            <span>Volume threshold <span class="text-2">(0 – 1, default 0.25)</span></span>
            <input type="number" name="volume_threshold" value="0.25" min="0.01" max="1" step="0.01">
          </label>
          <label class="field">
            <span>Confirm duration (s) <span class="text-2">seconds loud before triggering</span></span>
            <input type="number" name="confirm_seconds" value="0.3" min="0.1" max="5" step="0.1">
          </label>
          <label class="field">
            <span>Alert cooldown (s) <span class="text-2">min seconds between alerts</span></span>
            <input type="number" name="cooldown" value="10" min="1" max="300" step="1">
          </label>
          <label class="field yamnet-field">
            <span>Clasificación inteligente YAMNet</span>
            <div class="yamnet-toggle">
              <label class="toggle-switch">
                <input type="checkbox" name="use_yamnet" id="use_yamnet">
                <span class="toggle-slider"></span>
              </label>
              <span class="text-2 small">Distingue gritos, explosiones, disparos y más (requiere TensorFlow)</span>
            </div>
          </label>
          <div class="field-row">
            <button class="btn primary" type="submit">${icon("play")} Start listening</button>
          </div>
        </form>
      </section>

      <!-- Active workers -->
      <section id="workers-section">
        ${workers.length === 0
          ? html`<div class="empty"><p>No active audio monitors. Add one above.</p></div>`
          : html`<h2 class="section-title">${icon("activity")} Active monitors</h2>
                 <div class="worker-list" id="worker-list">
                   ${workers.map(workerCard)}
                 </div>`}
      </section>
    `;
  }

  function workerCard(w) {
    return html`
      <div class="card worker-card" data-device="${w.device_id}">
        <div class="worker-head">
          <span class="worker-name">${statusDot(w.status)} ${icon("radio")} ${w.device_name}</span>
          <span class="pill ${w.status === "running" ? "good" : w.status === "error" ? "bad" : ""}">
            ${w.status}
          </span>
          <span class="pill ${w.use_yamnet ? "good" : "muted"}" title="${w.use_yamnet ? "YAMNet activo — diferencia gritos, explosiones, disparos" : "Solo volumen — sin clasificación"}">
            ${w.use_yamnet ? "🧠 YAMNet ON" : "📊 Solo volumen"}
          </span>
          <button class="btn danger sm" data-stop="${w.device_id}" title="Stop and remove">${icon("stop")} Stop</button>
        </div>
        ${w.error ? html`<p class="text-bad small">${icon("alert")} ${w.error}</p>` : ""}
        <div class="rms-wrap" id="rms-${w.device_id}">
          ${raw(rmsBar(w.rms ?? 0, w.volume_threshold).__raw)}
          <span class="rms-label mono">RMS: <span id="rms-val-${w.device_id}">${(w.rms ?? 0).toFixed(4)}</span></span>
        </div>
        <div class="event-log" id="log-${w.device_id}">
          <h3 class="log-title">${icon("bell")} Recent events</h3>
          <div id="log-entries-${w.device_id}" class="log-entries">
            <span class="text-2 small">Listening… events will appear here.</span>
          </div>
        </div>
      </div>`;
  }

  function appendEvent(deviceId, ev) {
    const container = $(`#log-entries-${deviceId}`, el);
    if (!container) return;
    // Clear placeholder text on first real event
    if (container.querySelector(".text-2")) container.innerHTML = "";
    const row = document.createElement("div");
    row.className = "log-row new";
    row.innerHTML = html`
      <span class="log-time">${fmtTime(ev.started_at)}</span>
      ${kindBadge(ev.kind)}
      <span class="log-label">${ev.label}</span>
      <span class="text-2 small mono">conf: ${(ev.confidence * 100).toFixed(0)}%  rms: ${ev.rms.toFixed(3)}</span>
    `.__raw;
    container.prepend(row);
    // Keep max 30 rows
    while (container.children.length > 30) container.lastElementChild.remove();
    setTimeout(() => row.classList.remove("new"), 400);
  }

  function updateRms(deviceId, rms, threshold) {
    const valEl = $(`#rms-val-${deviceId}`, el);
    const wrapEl = $(`#rms-${deviceId}`, el);
    if (!valEl || !wrapEl) return;
    valEl.textContent = rms.toFixed(4);
    const bar = wrapEl.querySelector(".rms-bar");
    if (!bar) return;
    const pct = Math.min(100, (rms / Math.max(threshold, 0.01)) * 100);
    bar.style.width = `${pct.toFixed(1)}%`;
    bar.classList.toggle("danger", rms >= threshold);
  }

  // ---- events ----------------------------------------------------------------------

  function bindEvents() {
    // Restore toggle state from active worker if any
    const activeWorker = workers.find(w => w.status === "running");
    if (activeWorker) {
      const toggle = $("#use_yamnet", el);
      if (toggle) toggle.checked = activeWorker.use_yamnet;
    }

    // Form submit — start new worker
    const form = $("#add-form", el);
    if (form) {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const data = new FormData(form);
        const deviceId = parseInt(data.get("device_id"), 10);
        if (isNaN(deviceId)) { toast("Select a device first", "bad"); return; }
        const devName = devices.find(d => d.id === deviceId)?.name ?? `Device ${deviceId}`;
        try {
          await api("/api/audio", {
            method: "POST",
            body: {
              device_id: deviceId,
              device_name: devName,
              volume_threshold: parseFloat(data.get("volume_threshold")),
              confirm_seconds: parseFloat(data.get("confirm_seconds")),
              cooldown: parseFloat(data.get("cooldown")),
              use_yamnet: form.querySelector("#use_yamnet").checked,
            },
          });
          toast(`Listening on ${devName}`, "good");
          await loadAll();
        } catch (err) { errorToast(err); }
      });
    }

    // Stop buttons
    $$("[data-stop]", el).forEach((btn) => {
      btn.addEventListener("click", async () => {
        const did = parseInt(btn.dataset.stop, 10);
        const confirmed = await confirmDialog("Stop audio monitor", "Stop listening on this device?", "Stop", true);
        if (!confirmed) return;
        try {
          await api(`/api/audio/${did}`, { method: "DELETE" });
          toast("Audio monitor stopped");
          await loadAll();
        } catch (err) { errorToast(err); }
      });
    });
  }

  // ---- WebSocket events ------------------------------------------------------------

  const unsub = bus.on((msg) => {
    if (msg.type === "audio_event") {
      const ev = msg.event;
      appendEvent(ev.device_id, ev);
      // Flash the page title briefly
      toast(`🔊 Audio alert: ${ev.label}`, "bad");
    }
    if (msg.type === "audio_rms") {
      updateRms(msg.device_id, msg.rms, msg.threshold);
    }
  });

  // ---- periodic RMS poll --------------------------------------------------------
  let rmsTimer = setInterval(async () => {
    for (const w of workers) {
      if (w.status !== "running") continue;
      try {
        const info = await api(`/api/audio/${w.device_id}`);
        updateRms(w.device_id, info.rms ?? 0, info.volume_threshold);
        w.rms = info.rms;
      } catch { /* ignore offline */ }
    }
  }, 1000);

  // ---- boot ------------------------------------------------------------------------
  await loadAll();

  // Load past events for each running worker
  for (const w of workers) {
    if (w.status !== "running") continue;
    try {
      const evts = await api(`/api/audio/${w.device_id}/events?limit=20`);
      evts.reverse().forEach(ev => appendEvent(w.device_id, ev));
    } catch { /* ignore */ }
  }

  return () => {
    unsub();
    clearInterval(rmsTimer);
  };
}

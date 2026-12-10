// Monitor de audio: micrófonos, detector de gritos y explosiones, barra RMS y log de eventos.
import { $, $$, api, errorToast, html, icon, raw, render, fmtTime, toast, confirmDialog } from "../util.js";
import { bus } from "../store.js";

// ---- helpers -------------------------------------------------------------------------

function kindBadge(kind, label) {
  if (kind === "scream")    return html`<span class="pill bad">🗣 Grito — ${label}</span>`;
  if (kind === "explosion") return html`<span class="pill bad">💥 Explosión — ${label}</span>`;
  return html`<span class="pill warn">🔊 Ruido fuerte${label ? ` — ${label}` : ""}</span>`;
}

function statusDot(status) {
  const color = status === "running" ? "good" : status === "error" ? "bad" : "muted";
  return raw(`<span class="status-dot ${color}"></span>`);
}

function rmsBar(rms, threshold) {
  const pct = Math.min(100, (rms / Math.max(threshold, 0.01)) * 100);
  const danger = rms >= threshold;
  const color = danger ? "var(--bad)" : pct > 60 ? "var(--warn)" : "var(--good)";
  return raw(`<div class="audio-rms-bar-wrap" title="RMS actual: ${rms.toFixed(4)} / umbral: ${threshold.toFixed(2)}">
    <div class="audio-rms-fill" style="width:${pct.toFixed(1)}%;background:${color}"></div>
    <span class="audio-rms-threshold" style="left:100%"></span>
  </div>`);
}

// ---- main view -----------------------------------------------------------------------

export async function mount(el) {
  let workers = [];
  let devices = [];

  async function loadAll() {
    [workers, devices] = await Promise.all([
      api("/api/audio"),
      api("/api/audio/devices"),
    ]);
    render(el, buildPage());
    bindEvents();
  }

  function buildPage() {
    const runningIds = new Set(workers.filter(w => w.status === "running").map(w => w.device_id));
    const hasError = devices.some(d => d.error);
    const cleanDevices = devices.filter(d => !d.error);

    const deviceOptions = cleanDevices.length
      ? cleanDevices.map(d =>
          html`<option value="${d.id}" ${runningIds.has(d.id) ? raw("disabled") : ""}>${d.name}</option>`)
      : [html`<option disabled>Sin micrófonos disponibles</option>`];

    return html`
      <div class="page-head">
        <div>
          <div class="eyebrow">Sistema</div>
          <h1>${icon("mic")} Monitor de audio</h1>
          <p class="text-2">Detecta gritos y explosiones desde un micrófono en tiempo real.</p>
        </div>
      </div>

      ${hasError ? html`
        <div class="notice warn" style="margin-bottom:16px">
          ${icon("alert")} <span><b>sounddevice no está instalado.</b> Ejecuta <code>pip install sounddevice</code> y reinicia el servidor.</span>
        </div>` : ""}

      <div class="audio-layout">

        <!-- Panel izquierdo: configuración -->
        <div class="audio-config-panel">
          <section class="card">
            <div class="card-head">
              <h2>${icon("plus")} Nuevo monitor</h2>
            </div>
            <div class="card-pad">
              <form id="add-form" class="audio-form">

                <label class="field">
                  <span>Micrófono</span>
                  <select name="device_id" id="device-select">
                    <option value="" disabled selected>— selecciona un micrófono —</option>
                    ${deviceOptions}
                  </select>
                </label>

                <label class="field">
                  <span>Umbral de volumen</span>
                  <input type="number" name="volume_threshold" value="0.10" min="0.01" max="1" step="0.01">
                  <span class="hint">Sensibilidad (0.01 = máxima · 1.0 = mínima)</span>
                </label>

                <label class="field">
                  <span>Duración de confirmación (s)</span>
                  <input type="number" name="confirm_seconds" value="0.2" min="0.1" max="5" step="0.1">
                  <span class="hint">Segundos seguidos de ruido antes de generar alerta</span>
                </label>

                <label class="field">
                  <span>Cooldown entre alertas (s)</span>
                  <input type="number" name="cooldown" value="15" min="1" max="300" step="1">
                  <span class="hint">Tiempo mínimo entre dos alertas del mismo micrófono</span>
                </label>

                <label class="field yamnet-field">
                  <span>Clasificación inteligente YAMNet</span>
                  <div class="yamnet-toggle">
                    <label class="toggle-switch">
                      <input type="checkbox" name="use_yamnet" id="use_yamnet">
                      <span class="toggle-slider"></span>
                    </label>
                    <span class="text-2 small">Distingue gritos, explosiones y disparos (requiere TensorFlow)</span>
                  </div>
                </label>

                <button class="btn primary" type="submit" style="width:100%">
                  ${icon("play")} Iniciar escucha
                </button>

              </form>
            </div>
          </section>
        </div>

        <!-- Panel derecho: monitores activos -->
        <div class="audio-monitors-panel">
          ${workers.length === 0
            ? html`
              <div class="audio-empty-state card">
                <div class="audio-empty-icon">${icon("mic")}</div>
                <h3>Sin monitores activos</h3>
                <p class="text-2">Configura y activa un micrófono desde el panel izquierdo.</p>
              </div>`
            : html`${workers.map(workerCard)}`}
        </div>

      </div>`;
  }

  function workerCard(w) {
    const yamnetLabel = w.use_yamnet ? "🧠 YAMNet activo" : "📊 Solo volumen";
    const yamnetClass = w.use_yamnet ? "good" : "muted";
    const statusLabel = w.status === "running" ? "Escuchando" : w.status === "error" ? "Error" : w.status;
    const statusClass = w.status === "running" ? "good" : w.status === "error" ? "bad" : "";

    return html`
      <div class="card audio-worker-card" data-device="${w.device_id}">

        <!-- Cabecera del monitor -->
        <div class="audio-worker-header">
          <div class="audio-worker-title">
            ${statusDot(w.status)}
            <span class="audio-worker-name">${icon("mic")} ${w.device_name}</span>
          </div>
          <div class="audio-worker-badges">
            <span class="pill ${statusClass}">${statusLabel}</span>
            <span class="pill ${yamnetClass}">${yamnetLabel}</span>
            <button class="btn sm danger" data-stop="${w.device_id}" title="Detener y eliminar">
              ${icon("stop")} Detener
            </button>
          </div>
        </div>

        ${w.error ? html`<div class="notice bad" style="margin:8px 0">${icon("alert")} ${w.error}</div>` : ""}

        <!-- Barra de nivel de volumen en tiempo real -->
        <div class="audio-level-wrap" id="rms-${w.device_id}">
          <div class="audio-level-labels">
            <span class="text-2 small">Nivel de sonido</span>
            <span class="rms-label mono" id="rms-val-${w.device_id}">${(w.rms ?? 0).toFixed(4)}</span>
          </div>
          ${raw(rmsBar(w.rms ?? 0, w.volume_threshold).__raw)}
          <div class="audio-level-scale">
            <span>Silencio</span>
            <span style="margin-left:auto">Umbral: ${w.volume_threshold}</span>
          </div>
        </div>

        <!-- Log de eventos -->
        <div class="audio-events-section">
          <div class="audio-events-header">
            ${icon("bell")} <span>Eventos detectados</span>
          </div>
          <div id="log-entries-${w.device_id}" class="audio-events-list">
            <div class="audio-events-empty text-2 small">Escuchando… los eventos aparecerán aquí.</div>
          </div>
        </div>

      </div>`;
  }

  function appendEvent(deviceId, ev) {
    const container = $(`#log-entries-${deviceId}`, el);
    if (!container) return;
    const empty = container.querySelector(".audio-events-empty");
    if (empty) empty.remove();
    const row = document.createElement("div");
    row.className = "audio-event-row new";
    row.innerHTML = html`
      <span class="audio-event-time">${fmtTime(ev.started_at)}</span>
      ${kindBadge(ev.kind, ev.label)}
      <span class="audio-event-label">${ev.label}</span>
      <span class="audio-event-meta mono">${(ev.confidence * 100).toFixed(0)}% · ${ev.rms.toFixed(3)}</span>
    `.__raw;
    container.prepend(row);
    while (container.children.length > 30) container.lastElementChild.remove();
    setTimeout(() => row.classList.remove("new"), 400);
  }

  function updateRms(deviceId, rms, threshold) {
    const valEl = $(`#rms-val-${deviceId}`, el);
    const wrapEl = $(`#rms-${deviceId}`, el);
    if (!valEl || !wrapEl) return;
    valEl.textContent = rms.toFixed(4);
    const fill = wrapEl.querySelector(".audio-rms-fill");
    if (!fill) return;
    const pct = Math.min(100, (rms / Math.max(threshold, 0.01)) * 100);
    fill.style.width = `${pct.toFixed(1)}%`;
    const danger = rms >= threshold;
    fill.style.background = danger ? "var(--bad)" : pct > 60 ? "var(--warn)" : "var(--good)";
  }

  // ---- eventos de formulario -------------------------------------------------------

  function bindEvents() {
    const activeWorker = workers.find(w => w.status === "running");
    if (activeWorker) {
      const toggle = $("#use_yamnet", el);
      if (toggle) toggle.checked = activeWorker.use_yamnet;
    }

    const form = $("#add-form", el);
    if (form) {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const data = new FormData(form);
        const deviceId = parseInt(data.get("device_id"), 10);
        if (isNaN(deviceId)) { toast("Selecciona un micrófono primero", "bad"); return; }
        const devName = devices.find(d => d.id === deviceId)?.name ?? `Dispositivo ${deviceId}`;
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
          toast(`Escuchando en ${devName}`, "good");
          await loadAll();
        } catch (err) { errorToast(err); }
      });
    }

    $$("[data-stop]", el).forEach((btn) => {
      btn.addEventListener("click", async () => {
        const did = parseInt(btn.dataset.stop, 10);
        const ok = await confirmDialog("Detener monitor", "¿Dejar de escuchar este micrófono?", "Detener", true);
        if (!ok) return;
        try {
          await api(`/api/audio/${did}`, { method: "DELETE" });
          toast("Monitor detenido");
          await loadAll();
        } catch (err) { errorToast(err); }
      });
    });
  }

  // ---- WebSocket -------------------------------------------------------------------

  const unsub = bus.on((msg) => {
    if (msg.type === "audio_event") {
      appendEvent(msg.event.device_id, msg.event);
      toast(`🚨 ${msg.event.label} detectado`, "bad");
    }
    if (msg.type === "audio_rms") {
      updateRms(msg.device_id, msg.rms, msg.threshold);
    }
  });

  // ---- Poll RMS cada segundo -------------------------------------------------------
  let rmsTimer = setInterval(async () => {
    for (const w of workers) {
      if (!["running", "starting"].includes(w.status)) continue;
      try {
        const info = await api(`/api/audio/${w.device_id}`);
        // Si el status cambió de starting a running, recargar la vista completa
        if (w.status !== info.status) {
          w.status = info.status;
          await loadAll();
          return;
        }
        updateRms(w.device_id, info.rms ?? 0, info.volume_threshold);
        w.rms = info.rms;
      } catch { /* offline */ }
    }
  }, 1000);

  await loadAll();

  for (const w of workers) {
    if (w.status !== "running") continue;
    try {
      const evts = await api(`/api/audio/${w.device_id}/events?limit=20`);
      evts.reverse().forEach(ev => appendEvent(w.device_id, ev));
    } catch { /* ignore */ }
  }

  return () => { unsub(); clearInterval(rmsTimer); };
}

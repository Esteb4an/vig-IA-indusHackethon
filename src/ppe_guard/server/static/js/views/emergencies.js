// Emergencies view: audio events (screams, explosions) saved permanently.
import { $, api, errorToast, html, icon, raw, render, fmtTime, toast, confirmDialog } from "../util.js";
import { bus } from "../store.js";

function kindIcon(kind) {
  if (kind === "scream")    return "🗣";
  if (kind === "explosion") return "💥";
  return "🔊";
}

function kindBadge(kind, label) {
  if (kind === "scream")    return html`<span class="pill bad">🗣 Grito — ${label}</span>`;
  if (kind === "explosion") return html`<span class="pill bad">💥 Explosión — ${label}</span>`;
  return html`<span class="pill warn">🔊 Ruido fuerte — ${label}</span>`;
}

function confidenceBar(v) {
  const pct = Math.round(v * 100);
  const cls = pct >= 80 ? "bad" : pct >= 50 ? "warn" : "";
  return raw(`<span class="conf-bar"><span class="conf-fill ${cls}" style="width:${pct}%"></span><span class="conf-label">${pct}%</span></span>`);
}

function audioPlayerHTML(id, clip) {
  return `<div class="audio-player">
    <audio controls preload="metadata" src="/api/emergencies/${id}/clip">
      Tu navegador no soporta audio.
    </audio>
    <a class="btn sm" href="/api/emergencies/${id}/clip" download="${clip}">
      <svg class="ic" aria-hidden="true"><use href="#i-download"/></svg> WAV
    </a>
  </div>`;
}

export async function mount(el) {
  let items = [];
  let total = 0;
  let unack = 0;
  let page = 0;
  const PAGE = 50;

  async function load() {
    const [data, stats] = await Promise.all([
      api(`/api/emergencies?limit=${PAGE}&offset=${page * PAGE}`),
      api("/api/emergencies/stats"),
    ]);
    items = data.items;
    total = data.total;
    unack = stats.unacknowledged;
    render(el, buildPage());
    bindEvents();
    updateBadge(unack);
  }

  function updateBadge(n) {
    const b = $("#badge-emergencies");
    if (!b) return;
    b.hidden = n === 0;
    b.textContent = n > 99 ? "99+" : n;
  }

  function buildPage() {
    const pages = Math.ceil(total / PAGE);
    return html`
      <div class="page-head emerg-head">
        <div>
          <h1>${icon("shield-alert")} Emergencias</h1>
          <p class="text-2">Eventos de audio detectados: gritos y explosiones.</p>
        </div>
        <div class="head-actions">
          ${unack > 0 ? html`
            <button class="btn" id="ack-all-btn">${icon("check")} Marcar todas como vistas (${unack})</button>` : ""}
          <button class="btn" id="refresh-btn">${icon("refresh")} Actualizar</button>
        </div>
      </div>

      ${total === 0
        ? html`<div class="empty">
            <svg class="ic ic-xl" aria-hidden="true"><use href="#i-shield-alert"/></svg>
            <h3>Sin emergencias registradas</h3>
            <p class="text-2">Cuando el monitor de audio detecte un grito o explosión, aparecerá aquí.</p>
          </div>`
        : html`
          <div class="emerg-summary">
            <span class="pill bad">${total} total</span>
            ${unack > 0 ? html`<span class="pill warn">${unack} sin revisar</span>` : ""}
          </div>
          <div class="emerg-list">
            ${items.map(emergencyRow)}
          </div>
          ${pages > 1 ? html`
            <div class="pagination">
              <button class="btn" id="prev-btn" ${page === 0 ? raw("disabled") : ""}>${icon("back")} Anterior</button>
              <span class="text-2">Página ${page + 1} de ${pages}</span>
              <button class="btn" id="next-btn" ${page >= pages - 1 ? raw("disabled") : ""}>Siguiente ${icon("back")}</button>
            </div>` : ""}
        `}
    `;
  }

  function emergencyRow(ev) {
    const ack = ev.acknowledged;
    return html`
      <div class="emerg-row ${ack ? "acked" : "unacked"}" data-id="${ev.id}">
        <div class="emerg-icon">${raw(kindIcon(ev.kind))}</div>
        <div class="emerg-body">
          <div class="emerg-top">
            ${kindBadge(ev.kind, ev.label)}
            ${ack ? html`<span class="pill muted small">Revisado</span>` : html`<span class="pill warn small">Sin revisar</span>`}
          </div>
          <div class="emerg-meta">
            <span>${icon("clock")} ${fmtTime(ev.started_at)}</span>
            <span>${icon("radio")} ${ev.device_name}</span>
            <span>Confianza: ${raw(confidenceBar(ev.confidence).__raw)}</span>
            <span class="mono small">RMS: ${ev.rms.toFixed(3)}</span>
          </div>
          ${ev.clip
            ? raw(audioPlayerHTML(ev.id, ev.clip))
            : html`<p class="clip-pending text-2 small">${icon("timer")} Grabando clip de audio…</p>`}
        </div>
        <div class="emerg-actions">
          ${!ack ? html`<button class="btn sm" data-ack="${ev.id}" title="Marcar como revisado">${icon("check")}</button>` : ""}
          <button class="btn sm danger" data-del="${ev.id}" title="Eliminar">${icon("trash")}</button>
        </div>
      </div>`;
  }

  function bindEvents() {
    $("#refresh-btn", el)?.addEventListener("click", load);

    $("#ack-all-btn", el)?.addEventListener("click", async () => {
      await api("/api/emergencies/acknowledge-all", { method: "POST" });
      toast("Todas marcadas como revisadas");
      await load();
    });

    $("#prev-btn", el)?.addEventListener("click", () => { page--; load(); });
    $("#next-btn", el)?.addEventListener("click", () => { page++; load(); });

    el.addEventListener("click", async (e) => {
      const ackBtn = e.target.closest("[data-ack]");
      if (ackBtn) {
        await api(`/api/emergencies/${ackBtn.dataset.ack}/acknowledge`, { method: "POST" });
        await load();
        return;
      }
      const delBtn = e.target.closest("[data-del]");
      if (delBtn) {
        const ok = await confirmDialog("Eliminar emergencia", "¿Eliminar este evento?", "Eliminar", true);
        if (!ok) return;
        try {
          await api(`/api/emergencies/${delBtn.dataset.del}`, { method: "DELETE" });
          await load();
        } catch (err) { errorToast(err); }
      }
    });
  }

  // Live events via WebSocket
  const unsub = bus.on(async (msg) => {
    if (msg.type === "audio_event") {
      const ev = msg.event;
      unack++;
      updateBadge(unack);
      // Prepend row to visible list (clip not ready yet)
      const list = $(".emerg-list", el);
      if (list) {
        const tmp = document.createElement("div");
        tmp.innerHTML = emergencyRow({ ...ev, acknowledged: false, clip: null }).__raw;
        const row = tmp.firstElementChild;
        row.classList.add("new");
        list.prepend(row);
        setTimeout(() => row.classList.remove("new"), 600);
        total++;
        // Add to items array so clip update can find it
        items.unshift({ ...ev, acknowledged: false, clip: null });
      }
      toast(`🚨 ${ev.kind === "scream" ? "🗣 Grito" : ev.kind === "explosion" ? "💥 Explosión" : "🔊 Ruido"}: ${ev.label}`, "bad");
    }

    if (msg.type === "audio_clip") {
      // Clip is ready — swap "Grabando…" for the actual player in place
      const { emergency_id, clip } = msg;
      const row = el.querySelector(`[data-id="${emergency_id}"]`);
      if (row) {
        const placeholder = row.querySelector(".clip-pending");
        if (placeholder) {
          placeholder.outerHTML = audioPlayerHTML(emergency_id, clip);
        }
      }
      // Update items array too
      const item = items.find(i => i.id === emergency_id);
      if (item) item.clip = clip;
    }

    if (msg.type === "audio_upgrade") {
      // YAMNet clasificó un evento 'loud' previo — actualiza la fila en vivo
      const { event_id, kind, label, confidence } = msg;
      const row = el.querySelector(`[data-id="${event_id}"]`);
      if (row) {
        const emoji = kind === "scream" ? "🗣" : "💥";
        const tipo  = kind === "scream" ? "Grito" : "Explosión";
        const badge = row.querySelector(".pill");
        if (badge) { badge.className = "pill bad"; badge.textContent = `${emoji} ${tipo} — ${label}`; }
        const iconEl = row.querySelector(".emerg-icon");
        if (iconEl) iconEl.textContent = emoji;
        row.classList.add("new");
        setTimeout(() => row.classList.remove("new"), 600);
      }
      const item = items.find(i => i.id === event_id);
      if (item) { item.kind = kind; item.label = label; item.confidence = confidence; }
    }
  });

  await load();

  return () => unsub();
}

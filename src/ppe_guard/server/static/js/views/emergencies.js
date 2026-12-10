// Emergencias: eventos de audio guardados permanentemente (gritos, explosiones).
import { $, api, errorToast, html, icon, isoDate, raw, render, fmtTime, toast, confirmDialog } from "../util.js";
import { bus } from "../store.js";

const PAGE = 20;

function kindIcon(kind) {
  if (kind === "scream")    return "🗣";
  if (kind === "explosion") return "💥";
  return "🔊";
}

function kindBadge(kind, label) {
  if (kind === "scream")    return html`<span class="pill bad">🗣 Grito — ${label}</span>`;
  if (kind === "explosion") return html`<span class="pill bad">💥 Explosión — ${label}</span>`;
  return html`<span class="pill warn">🔊 Ruido fuerte${label ? ` — ${label}` : ""}</span>`;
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

  // ---- filtros ----------------------------------------------------------------
  const today = isoDate(new Date());
  const f = { kind: "", review: "", since: "", until: "" };

  function buildParams() {
    const p = new URLSearchParams();
    p.set("limit", PAGE);
    p.set("offset", page * PAGE);
    if (f.kind)   p.set("kind", f.kind);
    if (f.review === "yes") p.set("acknowledged", "true");
    if (f.review === "no")  p.set("acknowledged", "false");
    if (f.since) p.set("since", String(new Date(`${f.since}T00:00`).getTime() / 1000));
    if (f.until) p.set("until", String(new Date(`${f.until}T23:59:59`).getTime() / 1000));
    return p;
  }

  async function load() {
    const [data, stats] = await Promise.all([
      api(`/api/emergencies?${buildParams()}`),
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

  // ---- render -----------------------------------------------------------------

  function buildPage() {
    const pages = Math.ceil(total / PAGE);
    const from = total ? page * PAGE + 1 : 0;
    const to = page * PAGE + items.length;

    return html`
      <div class="page-head emerg-head">
        <div>
          <div class="eyebrow">Monitor</div>
          <h1>${icon("shield-alert")} Emergencias</h1>
          <p class="text-2">Eventos de audio detectados: gritos y explosiones.</p>
        </div>
        <div class="head-actions">
          ${unack > 0 ? html`<button class="btn" id="ack-all-btn">${icon("check")} Marcar vistas (${unack})</button>` : ""}
          <button class="btn" id="refresh-btn">${icon("refresh")} Actualizar</button>
        </div>
      </div>

      <!-- Filtros -->
      <section class="card emerg-filters-card">
        <form class="emerg-filters" id="filters">
          <label class="field">
            <span>Tipo</span>
            <select name="kind">
              <option value="">Todos</option>
              <option value="scream" ${f.kind === "scream" ? raw("selected") : ""}>🗣 Gritos</option>
              <option value="explosion" ${f.kind === "explosion" ? raw("selected") : ""}>💥 Explosiones</option>
              <option value="loud" ${f.kind === "loud" ? raw("selected") : ""}>🔊 Ruido fuerte</option>
            </select>
          </label>
          <label class="field">
            <span>Estado</span>
            <select name="review">
              <option value="">Todos</option>
              <option value="no" ${f.review === "no" ? raw("selected") : ""}>Sin revisar</option>
              <option value="yes" ${f.review === "yes" ? raw("selected") : ""}>Revisados</option>
            </select>
          </label>
          <label class="field">
            <span>Desde</span>
            <input type="date" name="since" value="${f.since}" max="${today}">
          </label>
          <label class="field">
            <span>Hasta</span>
            <input type="date" name="until" value="${f.until}" max="${today}">
          </label>
          <div class="field" style="align-self:flex-end">
            <button type="button" class="btn" id="clear-filters">Limpiar</button>
          </div>
        </form>
      </section>

      <!-- Resultados -->
      ${total === 0
        ? html`<div class="empty">
            <svg class="ic ic-xl" aria-hidden="true"><use href="#i-shield-alert"/></svg>
            <h3>Sin emergencias</h3>
            <p class="text-2">${f.kind || f.review || f.since || f.until
              ? "Ninguna emergencia coincide con los filtros aplicados."
              : "Cuando el monitor de audio detecte un grito o explosión, aparecerá aquí."}</p>
          </div>`
        : html`
          <div class="emerg-results-head">
            <div class="emerg-summary">
              <span class="pill">${total} resultado${total !== 1 ? "s" : ""}</span>
              ${unack > 0 ? html`<span class="pill warn">${unack} sin revisar</span>` : ""}
            </div>
            <span class="text-2 small">${from}–${to} de ${total}</span>
          </div>

          <div class="emerg-list">
            ${items.map(emergencyRow)}
          </div>

          <!-- Paginación -->
          ${pages > 1 ? html`
            <div class="pager">
              <span class="text-2 small">Página ${page + 1} de ${pages}</span>
              <span class="row-tight">
                <button class="btn sm" id="prev-btn" ${page === 0 ? raw("disabled") : ""}>${icon("back")} Anterior</button>
                ${Array.from({length: Math.min(pages, 7)}, (_, i) => {
                  const p = pages <= 7 ? i : Math.max(0, Math.min(pages - 7, page - 3)) + i;
                  return html`<button class="btn sm ${p === page ? "primary" : ""}" data-p="${p}">${p + 1}</button>`;
                })}
                <button class="btn sm" id="next-btn" ${page >= pages - 1 ? raw("disabled") : ""}>Siguiente ${icon("back")}</button>
              </span>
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
            ${ack
              ? html`<span class="pill muted small">Revisado</span>`
              : html`<span class="pill warn small">Sin revisar</span>`}
          </div>
          <div class="emerg-meta">
            <span>${icon("clock")} ${fmtTime(ev.started_at, { full: true })}</span>
            <span>${icon("radio")} ${ev.device_name}</span>
            <span>Confianza: ${raw(confidenceBar(ev.confidence).__raw)}</span>
            <span class="mono small">RMS: ${ev.rms.toFixed(3)}</span>
          </div>
          ${ev.clip
            ? raw(audioPlayerHTML(ev.id, ev.clip))
            : html`<p class="clip-pending text-2 small">${icon("timer")} Grabando clip…</p>`}
        </div>
        <div class="emerg-actions">
          ${!ack ? html`<button class="btn sm" data-ack="${ev.id}" title="Marcar como revisado">${icon("check")}</button>` : ""}
          <button class="btn sm danger" data-del="${ev.id}" title="Eliminar">${icon("trash")}</button>
        </div>
      </div>`;
  }

  // ---- eventos ----------------------------------------------------------------

  function bindEvents() {
    $("#refresh-btn", el)?.addEventListener("click", () => { page = 0; load(); });

    $("#ack-all-btn", el)?.addEventListener("click", async () => {
      await api("/api/emergencies/acknowledge-all", { method: "POST" });
      toast("Todas marcadas como revisadas");
      await load();
    });

    // Filtros
    const form = $("#filters", el);
    if (form) {
      form.addEventListener("change", (e) => {
        f[e.target.name] = e.target.value;
        page = 0;
        load();
      });
      $("#clear-filters", el)?.addEventListener("click", () => {
        f.kind = ""; f.review = ""; f.since = ""; f.until = "";
        page = 0;
        load();
      });
    }

    // Paginación
    $("#prev-btn", el)?.addEventListener("click", () => { page--; load(); });
    $("#next-btn", el)?.addEventListener("click", () => { page++; load(); });
    el.querySelectorAll("[data-p]").forEach(btn => {
      btn.addEventListener("click", () => { page = parseInt(btn.dataset.p); load(); });
    });

    // Acciones por fila
    el.addEventListener("click", async (e) => {
      const ackBtn = e.target.closest("[data-ack]");
      if (ackBtn) {
        await api(`/api/emergencies/${ackBtn.dataset.ack}/acknowledge`, { method: "POST" });
        await load();
        return;
      }
      const delBtn = e.target.closest("[data-del]");
      if (delBtn) {
        const ok = await confirmDialog("Eliminar emergencia", "¿Eliminar este evento de audio?", "Eliminar", true);
        if (!ok) return;
        try {
          await api(`/api/emergencies/${delBtn.dataset.del}`, { method: "DELETE" });
          await load();
        } catch (err) { errorToast(err); }
      }
    });
  }

  // ---- WebSocket ---------------------------------------------------------------

  const unsub = bus.on(async (msg) => {
    if (msg.type === "audio_event") {
      const ev = msg.event;
      unack++;
      updateBadge(unack);
      const list = $(".emerg-list", el);
      if (list && page === 0) {
        const tmp = document.createElement("div");
        tmp.innerHTML = emergencyRow({ ...ev, acknowledged: false, clip: null }).__raw;
        const row = tmp.firstElementChild;
        row.classList.add("new");
        list.prepend(row);
        setTimeout(() => row.classList.remove("new"), 600);
        total++;
        items.unshift({ ...ev, acknowledged: false, clip: null });
        if (items.length > PAGE) items.pop();
      }
      toast(`🚨 ${ev.kind === "scream" ? "🗣 Grito" : ev.kind === "explosion" ? "💥 Explosión" : "🔊 Ruido"}: ${ev.label}`, "bad");
    }

    if (msg.type === "audio_clip") {
      const { emergency_id, clip } = msg;
      const row = el.querySelector(`[data-id="${emergency_id}"]`);
      if (row) {
        const placeholder = row.querySelector(".clip-pending");
        if (placeholder) placeholder.outerHTML = audioPlayerHTML(emergency_id, clip);
      }
      const item = items.find(i => i.id === emergency_id);
      if (item) item.clip = clip;
    }

    if (msg.type === "audio_upgrade") {
      const { event_id, kind, label } = msg;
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
    }
  });

  await load();
  return () => unsub();
}

// Live: KPIs, every camera with its stream and workers, and the event feed.
import { $, $$, api, errorToast, fmtPct, fmtTime, html, icon, ITEM_LABEL, kpi, openDialog, raw, rateClass, render, violationTitle, workerName } from "../util.js";
import { bus } from "../store.js";

const STATUS = {
  running: ["good", "En vivo"], starting: ["info", "Iniciando"], reconnecting: ["warn", "Reconectando"],
  stopped: ["", "Detenida"], ended: ["", "Finalizada"], error: ["bad", "Error"],
};

export function statusPill(status) {
  const [cls, label] = STATUS[status] || ["", status];
  return html`<span class="pill ${cls}"><span class="dot"></span>${label}</span>`;
}

export function workerChip(w) {
  const mark = { worn: ["ok", "✓"], missing: ["no", "✗"], unknown: ["unk", "?"] };
  const items = (w.required?.length ? w.required : []).map((i) => {
    const [cls, m] = mark[w.items[i]] || mark.unknown;
    return html`<span class="${cls}">${ITEM_LABEL[i]} ${m}</span>`;
  });
  if (w.intrusion) items.push(html`<span class="no">en ${w.intrusion}</span>`);
  if (w.state === "unmonitored") items.push(html`<span class="unk">sin EPP requerido aquí</span>`);
  return html`<span class="chip ${w.state}" title="${workerName(w.key)}"><span class="id">${w.synthetic ? "?" : "#"}${w.key.slice(1)}</span>${items}</span>`;
}

export function workersFoot(workers) {
  const real = workers.filter((w) => !w.synthetic || w.state === "violation");
  if (!real.length) return html`<span class="muted">Sin trabajadores en vista</span>`;
  return html`${real.slice(0, 12).map(workerChip)}${real.length > 12 ? html`<span class="muted">+${real.length - 12} más</span>` : ""}`;
}

export const sourceLabel = (src) => (src.match(/^\d+$/) ? `Webcam ${src}` : src.startsWith("push:") ? "Celular / laptop remoto" : src.split(/[\\/]/).pop());

function camCard(c) {
  const running = c.status === "running" || c.status === "reconnecting" || c.status === "starting";
  const violating = c.workers?.some((w) => w.state === "violation");
  const err = c.status === "error" ? html`<p class="small" style="margin-top:6px;color:#ff8f86">${c.error}</p>` : "";
  return html`
    <article class="card cam ${violating ? "alarm" : ""}" data-cam="${c.id}">
      <div class="cam-media">
        <a class="cam-view ${violating ? "violating" : ""}" href="#/cameras/${c.id}" aria-label="Open ${c.name}">
          ${running
            ? html`<img src="/api/cameras/${c.id}/stream?ts=${Date.now()}" alt="Vista en vivo de ${c.name}">`
            : html`<div class="placeholder">${icon("video")}<div>${c.enabled ? "Cámara detenida" : "Cámara deshabilitada"}</div>${err}</div>`}
        </a>
        <div class="cam-top">
          <span data-status>${statusPill(c.status)}</span>
          <h3><a href="#/cameras/${c.id}">${c.name}</a>${c.area ? html` <span class="cam-area">📍 ${c.area}</span>` : ""}</h3>
          <span class="fps" data-fps>${c.status === "running" ? `${c.fps} FPS` : ""}</span>
        </div>
      </div>
      <div class="cam-head">
        <span class="src" title="${c.source}">${sourceLabel(c.source)}${c.zones?.length ? ` · ${c.zones.length} zone${c.zones.length > 1 ? "s" : ""}` : ""}</span>
        <a class="icon-btn sm" href="#/cameras/${c.id}/zones" title="Editar zonas" aria-label="Editar zonas de ${c.name}">${icon("zone", "ic-sm")}</a>
        ${running
          ? html`<button class="btn sm" data-act="stop">${icon("stop", "ic-sm")}Detener</button>`
          : html`<button class="btn sm primary" data-act="start" ${c.enabled ? "" : raw("disabled")}>${icon("play", "ic-sm")}Iniciar</button>`}
      </div>
      <div class="cam-foot" data-workers>${running ? workersFoot(c.workers || []) : html`<span class="muted">Sin monitoreo</span>`}</div>
    </article>`;
}

function feedItem(v, event) {
  const closed = event === "closed";
  const what = v.kind === "zone" ? `ingresó a ${v.zone_name || "zona restringida"}` : violationTitle(v).toLowerCase();
  const text = closed ? `cerrado tras ${Math.max(1, Math.round((v.ended_at || v.last_seen) - v.started_at))}s` : what;
  return html`<a class="feed-item ${closed ? "closed" : ""}" href="#/violations/${v.id}">
    <span class="bar"></span>
    <span><b>${v.camera_name}</b> · ${workerName(v.worker_key)} ${text}<br><span class="t">${fmtTime(closed ? v.ended_at || v.last_seen : v.started_at)}</span></span>
  </a>`;
}

function kpis(s) {
  return html`
    ${kpi({ label: "Infracciones abiertas", value: s.ongoing, icon: "siren", alert: s.ongoing > 0, sub: `${s.violating_now} trabajador(es) ahora mismo` })}
    ${kpi({ label: "Infracciones hoy", value: s.today, icon: "alert", sub: `${s.unacknowledged} pendientes de revisión` })}
    ${kpi({ label: "Cumplimiento hoy", value: fmtPct(s.compliance_today), tone: rateClass(s.compliance_today), icon: "shield", sub: "tiempo monitorizado sin infracción" })}
    ${kpi({ label: "Trabajadores en vista", value: s.workers_in_view, icon: "users", sub: "en cámaras activas" })}
    ${kpi({ label: "Cámaras en vivo", value: s.cameras_running, of: s.cameras_total, icon: "video", sub: s.alert_error ? "fallo en envío de alertas" : "streams activos" })}`;
}

// QR that phones and laptops on the same wifi scan to send their camera (page /conectar).
async function connectDialog() {
  const r = await api("/api/cameras-remote/link");
  const warn = !r.https
    ? html`<p class="small" style="color:var(--warn,#e0a526);margin-top:10px">⚠️ El servidor está en <b>http</b>: los celulares no podrán usar la cámara.
        Reinícialo con <code>--host 0.0.0.0 --https</code>.</p>` : "";
  const d = openDialog(html`
    <div class="dialog-head"><h2>${icon("scan")}Conectar celular o laptop</h2></div>
    <div class="dialog-body">
      ${r.url ? html`
        <div style="display:flex;gap:18px;flex-wrap:wrap;align-items:flex-start">
          <div style="background:#fff;border-radius:8px;padding:6px;line-height:0;width:220px">${raw(r.qr_svg.replace("<svg", '<svg style="width:100%;height:auto"'))}</div>
          <div style="flex:1;min-width:220px">
            <ol class="steps" style="margin-top:0">
              <li>Conecta el celular o la laptop al <b>mismo wifi</b> que esta computadora.</li>
              <li><b>Celular:</b> escanea el QR con la cámara.<br><b>Laptop:</b> abre la dirección de abajo en Chrome o Edge.</li>
              <li>Si aparece "conexión no segura", pulsa <b>Avanzado → Continuar</b> (solo la primera vez).</li>
              <li>Pulsa <b>Conectar cámara</b> y <b>Permitir</b>. Aparecerá aquí como <b>Cámara 1, 2, 3…</b></li>
            </ol>
          </div>
        </div>
        <label class="small muted" style="display:block;margin-top:12px">Dirección para laptops</label>
        <div class="row" style="gap:8px"><input id="qr-url" readonly value="${r.url}" style="flex:1"><button class="btn" id="qr-copy">Copiar</button></div>
        ${r.urls.length > 1 ? html`<p class="small muted" style="margin-top:6px">Si no conecta, prueba con otra dirección de esta PC:${r.urls.slice(1).map((u) => html`<br><code>${u}</code>`)}</p>` : ""}
        ${warn}`
      : html`<p>No se encontró una red. Conecta esta computadora al wifi y vuelve a abrir esta ventana.</p>`}
    </div>
    <div class="dialog-foot"><button class="btn primary" data-close>Listo</button></div>`);
  $("#qr-copy", d)?.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(r.url); $("#qr-copy", d).textContent = "Copiado ✓"; }
    catch { $("#qr-url", d).select(); }
  });
}

export async function mount(main) {
  render(main, html`
    <div class="page-head live-head">
      <div>
        <div class="eyebrow">Monitor</div>
        <h1>En vivo</h1>
      </div>
      <div class="actions live-actions">
        <div class="btn-group">
          <button class="btn primary" id="start-all">${icon("play", "ic-sm")}Iniciar todas</button>
          <button class="btn danger" id="stop-all">${icon("stop", "ic-sm")}Detener todas</button>
        </div>
        <div class="btn-group">
          <button class="btn" id="connect-qr">${icon("scan", "ic-sm")}Conectar celular</button>
          <a class="btn" href="#/settings/cameras">${icon("plus", "ic-sm")}Agregar cámara</a>
        </div>
      </div>
    </div>

    <div class="kpis" id="kpis">${raw('<div class="card kpi skeleton" style="height:96px"></div>'.repeat(5))}</div>

    <div class="live-body">
      <div class="live-cams-wrap">
        <div class="cams" id="cams"></div>
      </div>
      <aside class="live-sidebar">
        <section class="card live-feed-card">
          <div class="card-head">
            <h2>${icon("activity")}Eventos recientes</h2>
            <a class="small muted" href="#/violations">Ver todas →</a>
          </div>
          <div class="feed" id="feed"><div class="empty small">Sin eventos aún.</div></div>
        </section>
      </aside>
    </div>`);

  let cams = [];
  const drawCams = () => {
    const el = $("#cams", main);
    // Stop any MJPEG streams still downloading before redrawing
    $$("img[src*='/stream']", el).forEach((img) => { img.src = ""; });
    if (!cams.length) {
      render(el, html`<div class="card empty">${icon("video")}<h3>Sin cámaras aún</h3><p>Agrega una cámara, archivo de vídeo o stream RTSP en <a href="#/settings/cameras">Configuración → Cámaras</a>.</p></div>`);
      return;
    }
    render(el, html`${cams.map(camCard)}`);
  };
  const loadCams = async () => { cams = await api("/api/cameras"); drawCams(); };
  const loadStats = async () => { render($("#kpis", main), kpis(await api("/api/stats"))); };

  $("#cams", main).addEventListener("click", async (e) => {
    const b = e.target.closest("button[data-act]");
    if (!b) return;
    const id = b.closest("[data-cam]").dataset.cam;
    b.disabled = true;
    try {
      await api(`/api/cameras/${id}/${b.dataset.act}`, { method: "POST" });
      await loadCams();
    } catch (err) { errorToast(err); b.disabled = false; }
  });
  $("#start-all", main).addEventListener("click", async () => {
    for (const c of cams.filter((x) => x.enabled && !["running", "starting"].includes(x.status))) {
      try { await api(`/api/cameras/${c.id}/start`, { method: "POST" }); } catch (err) { errorToast(err); }
    }
    loadCams();
  });

  $("#stop-all", main).addEventListener("click", async () => {
    // Stop MJPEG streams immediately before the API calls
    $$("img[src*='/stream']", main).forEach((img) => { img.src = ""; });
    for (const c of cams.filter((x) => ["running", "starting", "reconnecting"].includes(x.status))) {
      try { await api(`/api/cameras/${c.id}/stop`, { method: "POST" }); } catch (err) { errorToast(err); }
    }
    loadCams();
  });

  $("#connect-qr", main).addEventListener("click", () => connectDialog().catch(errorToast));

  const feed = $("#feed", main);
  const addFeed = (v, event) => {
    if (feed.querySelector(".empty")) feed.innerHTML = "";
    feed.insertAdjacentHTML("afterbegin", feedItem(v, event).__raw);
    while (feed.children.length > 60) feed.lastElementChild.remove();
  };
  try {
    const recent = await api("/api/violations?limit=12");
    if (recent.items.length) feed.innerHTML = "";
    recent.items.forEach((v) => feed.insertAdjacentHTML("beforeend", feedItem(v, v.ongoing ? "opened" : "closed").__raw));
  } catch (err) { errorToast(err); }

  await Promise.all([loadCams(), loadStats()]);

  const off = bus.on((m) => {
    if (m.type === "frame") {
      const card = $(`[data-cam="${CSS.escape(m.camera_id)}"]`, main);
      if (!card) return;
      $("[data-fps]", card).textContent = `${m.fps} FPS`;
      render($("[data-workers]", card), workersFoot(m.workers));
      $(".cam-view", card).classList.toggle("violating", m.violating);
      card.classList.toggle("alarm", m.violating);
    } else if (m.type === "camera") {
      const c = cams.find((x) => x.id === m.camera_id);
      if (!c || c.status !== m.status) loadCams();  // a new phone or laptop shows up on its own
    } else if (m.type === "violation" && m.event !== "updated") {
      addFeed(m.violation, m.event);
      loadStats();
    } else if (m.type === "connected") {
      loadCams(); loadStats();
    }
  });
  const timer = setInterval(loadStats, 10000);
  return () => {
    off();
    clearInterval(timer);
    // Stop MJPEG downloads when leaving the page.
    $$("img[src*='/stream']", main).forEach((img) => { img.src = ""; });
  };
}


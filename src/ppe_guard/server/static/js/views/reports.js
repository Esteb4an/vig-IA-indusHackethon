<<<<<<< Updated upstream
// Reports: a printable daily or weekly summary (Print → Save as PDF).
import { $, api, errorToast, fmtDuration, fmtNum, fmtPct, fmtTime, html, icon, isoDate, ITEM_LABEL, kpi, render, toast, violationTitle, workerName } from "../util.js";
=======
﻿// Reports: a printable daily or weekly summary (Print → Save as PDF).
import { $, api, errorToast, fmtDuration, fmtNum, fmtPct, fmtTime, html, icon, isoDate, ITEM_LABEL, kpi, render, violationTitle, workerName } from "../util.js";
>>>>>>> Stashed changes
import { state } from "../store.js";
import { stackedBars } from "../charts.js";

const SERIES = [
  { key: "helmet", label: "Casco", color: "var(--s1)" },
  { key: "vest", label: "Chaleco", color: "var(--s2)" },
  { key: "mask", label: "Mascarilla", color: "var(--s3)" },
  { key: "zone", label: "Zona restringida", color: "var(--s4)" },
];

function mondayOf(d) {
  const x = new Date(d);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}
const longDate = (iso) => new Date(`${iso}T00:00`).toLocaleDateString([], { weekday: "long", year: "numeric", month: "long", day: "numeric" });

function reportDoc(r, f, cams) {
  const t = r.totals;
  const site = state.settings?.general.site_name || "Site";
  const cam = f.camera_id ? cams.find((c) => c.id === f.camera_id)?.name : "All cameras";
  const end = new Date(`${r.start}T00:00`);
  end.setDate(end.getDate() + r.days - 1);
  const period = r.days === 1 ? longDate(r.start) : `${longDate(r.start)} – ${longDate(isoDate(end))}`;
  const req = Object.entries(r.settings.required_ppe).filter(([, v]) => v).map(([k]) => ITEM_LABEL[k]).join(", ") || "none";
  const items = r.Infracciones.items;
  const evidence = items.filter((v) => v.thumbnail).slice(0, 12);
  return html`
    <article class="report card" id="report">
      <header>
        <div>
          <div class="muted small">PPE compliance report</div>
          <h1>${site}</h1>
          <div class="text-2">${period} · ${cam}</div>
        </div>
        <div style="text-align:right" class="small text-2">
          <div class="row" style="justify-content:flex-end;gap:6px"><img src="/static/img/mark-64.png" width="22" height="22" alt="" style="border-radius:5px">Vig.IA Industrial</div>
          Generated ${fmtTime(r.generated_at, { full: true })}<br>Required PPE: ${req}
        </div>
      </header>

      <div class="kpis">
        ${kpi({ label: "Infracciones", value: fmtNum(t.Infracciones), icon: "alert", sub: `${fmtNum(t.ppe)} EPP · ${fmtNum(t.zone)} zona restringida` })}
        ${kpi({ label: "Tasa de cumplimiento", value: fmtPct(t.compliance_rate), icon: "shield", sub: `${fmtNum(t.worker_hours)} horas-trabajador monitorizadas` })}
        ${kpi({ label: "Duración mediana", value: fmtDuration(t.median_duration), icon: "timer", sub: `promedio ${fmtDuration(t.avg_duration)}` })}
        ${kpi({ label: "Revisadas", value: fmtPct(t.acknowledged_rate, 0), icon: "circle-check", sub: "de las Infracciones" })}
      </div>

      ${r.days > 1 ? html`<h2>Infracciones per day</h2><div class="legend">${SERIES.map((s) => html`<span><i style="background:${s.color}"></i>${s.label}</span>`)}</div><div id="r-daily"></div>` : ""}

      <h2>By camera</h2>
      ${r.by_camera.length ? html`<table><thead><tr><th>Cámara</th><th class="num">Infracciones</th><th class="num">Horas-trabajador</th><th class="num">Cumplimiento</th></tr></thead>
        <tbody>${r.by_camera.map((c) => html`<tr><td>${c.camera_name}</td><td class="num">${c.Infracciones}</td><td class="num">${c.worker_hours}</td><td class="num">${fmtPct(c.compliance_rate)}</td></tr>`)}</tbody></table>`
        : html`<p class="muted">Sin actividad de cámaras en este período.</p>`}

      <h2>What was missing</h2>
      <table><thead><tr>${SERIES.map((s) => html`<th class="num">${s.label}</th>`)}</tr></thead>
        <tbody><tr>${SERIES.map((s) => html`<td class="num">${r.by_item[s.key] || 0}</td>`)}</tr></tbody></table>

      ${evidence.length ? html`<h2>Evidence</h2><div class="thumbs">${evidence.map((v) => html`
        <figure><img src="/snapshots/${v.thumbnail}" alt=""><figcaption>${fmtTime(v.started_at, { full: true })} · ${v.camera_name}<br>${violationTitle(v)}</figcaption></figure>`)}</div>` : ""}

      <h2>All Infracciones (${items.length}${r.Infracciones.total > items.length ? ` of ${r.Infracciones.total}` : ""})</h2>
      ${items.length ? html`<table><thead><tr><th>Hora</th><th>Cámara</th><th>Trabajador</th><th>Qué</th><th class="num">Duración</th><th>Revisado</th><th>Nota</th></tr></thead>
        <tbody>${items.map((v) => html`<tr><td>${fmtTime(v.started_at, { full: true })}</td><td>${v.camera_name}</td><td>${workerName(v.worker_key)}</td><td>${violationTitle(v)}</td><td class="num">${fmtDuration(v.duration)}</td><td>${v.acknowledged ? "Sí" : "No"}</td><td class="note">${v.note || ""}</td></tr>`)}</tbody></table>`
        : html`<p class="muted">Sin Infracciones en este período.</p>`}

      <div class="sig"><div>Reviewed by</div><div>Date and signature</div></div>
      <footer>Detections are made by a computer vision model and can be wrong. Snapshots and clips are the evidence; check them before acting.</footer>
    </article>`;
}

export async function mount(main) {
  const cams = await api("/api/cameras");
  const f = { period: "day", date: isoDate(new Date()), camera_id: "" };
  render(main, html`
    <div class="page-head no-print">
      <div><div class="eyebrow">Análisis</div><h1>Reportes</h1><p>Resumen de un día o una semana, listo para imprimir o guardar como PDF.</p></div>
      <div class="actions">
        <div class="seg" id="period"><button data-p="day">Día</button><button data-p="week">Semana</button></div>
        <input type="date" id="date" style="width:auto" value="${f.date}" max="${f.date}">
        <select id="cam" style="width:auto"><option value="">Todas las cámaras</option>${cams.map((c) => html`<option value="${c.id}">${c.name}</option>`)}</select>
        <button class="btn" id="tg-send" title="Envía un resumen de este reporte al chat de Telegram configurado">${icon("bell", "ic-sm")}Avisar por Telegram</button>
        <button class="btn primary" id="print">${icon("print", "ic-sm")}Imprimir / PDF</button>
      </div>
    </div>
    <div id="out"><div class="skeleton" style="height:400px"></div></div>`);

  let cleanup = null;
  function query() {
    const start = f.period === "week" ? isoDate(mondayOf(new Date(`${f.date}T00:00`))) : f.date;
    const p = new URLSearchParams({ start, days: f.period === "week" ? 7 : 1 });
    if (f.camera_id) p.set("camera_id", f.camera_id);
    return p;
  }
  async function load() {
    $("#period", main).querySelectorAll("button").forEach((b) => b.classList.toggle("active", b.dataset.p === f.period));
    const r = await api(`/api/report?${query()}`);
    cleanup?.();
    render($("#out", main), reportDoc(r, f, cams));
    if (r.days > 1) {
      cleanup = stackedBars($("#r-daily", main), {
        labels: r.daily.map((d) => new Date(`${d.date}T00:00`).toLocaleDateString([], { weekday: "short", day: "numeric" })),
        series: SERIES.map((s) => ({ ...s, values: r.daily.map((d) => d[s.key]) })),
        height: 180,
      });
    } else cleanup = null;
  }
  $("#period", main).addEventListener("click", (e) => { const b = e.target.closest("[data-p]"); if (b) { f.period = b.dataset.p; load().catch(errorToast); } });
  $("#date", main).addEventListener("change", (e) => { if (e.target.value) { f.date = e.target.value; load().catch(errorToast); } });
  $("#cam", main).addEventListener("change", (e) => { f.camera_id = e.target.value; load().catch(errorToast); });
  $("#print", main).addEventListener("click", () => window.print());
  $("#tg-send", main).addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await api(`/api/report/telegram?${query()}`, { method: "POST" });
      toast("Aviso del reporte enviado a Telegram");
    } catch (err) { errorToast(err); } finally { btn.disabled = false; }
  });
  await load();
  return () => cleanup?.();
}


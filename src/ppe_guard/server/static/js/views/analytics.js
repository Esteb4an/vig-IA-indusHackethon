// Analytics: trends, compliance rate, when and where Infracciones happen.
import { $, api, errorToast, fmtDuration, fmtNum, fmtPct, html, icon, kpi, rateClass, render } from "../util.js";
import { bus } from "../store.js";
import { hbars, heatmap, rateLine, stackedBars } from "../charts.js";

const SERIES = [
  { key: "helmet", label: "Casco", color: "var(--s1)" },
  { key: "vest", label: "Chaleco", color: "var(--s2)" },
  { key: "mask", label: "Mascarilla", color: "var(--s3)" },
  { key: "zone", label: "Zona restringida", color: "var(--s4)" },
];

const shortDate = (iso) => new Date(`${iso}T00:00`).toLocaleDateString([], { month: "short", day: "numeric" });
const longDate = (iso) => new Date(`${iso}T00:00`).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });

export async function mount(main, _params, query) {
  const cams = await api("/api/cameras");
  const f = { days: Number(query.get("days")) || 7, camera_id: query.get("camera_id") || "" };
  render(main, html`
    <div class="page-head">
      <div><div class="eyebrow">Análisis</div><h1>Analíticas</h1><p>Tendencias de cumplimiento y cuándo y dónde ocurren las Infracciones.</p></div>
      <div class="actions">
        <div class="seg" id="range">${[7, 30, 90].map((d) => html`<button data-days="${d}">${d} días</button>`)}</div>
        <select id="cam" style="width:auto"><option value="">Todas las cámaras</option>${cams.map((c) => html`<option value="${c.id}">${c.name}</option>`)}</select>
        <a class="btn" href="#/reports">${icon("report", "ic-sm")}Reporte</a>
      </div>
    </div>
    <div class="kpis" id="kpis"></div>
    <div class="grid-2">
      <section class="card"><div class="card-head"><div><h2>${icon("chart")}Infracciones por día</h2><p>Contadas por lo que faltaba. Una Infracción puede incluir dos elementos.</p></div></div>
        <div class="card-pad"><div class="legend">${SERIES.map((s) => html`<span><i style="background:${s.color}"></i>${s.label}</span>`)}</div><div id="c-daily"></div></div></section>
      <section class="card"><div class="card-head"><div><h2>${icon("shield")}Tasa de cumplimiento</h2><p>Porcentaje del tiempo monitorizado sin una Infracción abierta.</p></div></div>
        <div class="card-pad"><div id="c-rate"></div></div></section>
      <section class="card"><div class="card-head"><div><h2>${icon("clock")}Cuándo ocurren las Infracciones</h2><p>Día de la semana por hora del día, hora local.</p></div></div>
        <div class="card-pad"><div id="c-heat"></div></div></section>
      <section class="card"><div class="card-head"><div><h2>${icon("hardhat")}Qué falta</h2><p>Infracciones por elemento o zona.</p></div></div>
        <div class="card-pad"><div id="c-items"></div></div></section>
      <section class="card"><div class="card-head"><h2>${icon("video")}Por cámara</h2></div><div id="c-cams"></div></section>
      <section class="card"><div class="card-head"><div><h2>${icon("zone")}Zonas restringidas</h2><p>Ingresos por zona.</p></div></div>
        <div class="card-pad"><div id="c-zones"></div></div></section>
    </div>`);

  const cleanups = [];
  const syncControls = () => {
    $("#range", main).querySelectorAll("button").forEach((b) => b.classList.toggle("active", Number(b.dataset.days) === f.days));
    $("#cam", main).value = f.camera_id;
  };

  async function load() {
    syncControls();
    const p = new URLSearchParams({ days: f.days });
    if (f.camera_id) p.set("camera_id", f.camera_id);
    history.replaceState(null, "", `#/analytics?${p}`);
    const a = await api(`/api/analytics?${p}`);
    cleanups.splice(0).forEach((fn) => fn());
    const t = a.totals;
    render($("#kpis", main), html`
      ${kpi({ label: "Infracciones", value: fmtNum(t.Infracciones), icon: "alert", sub: `${fmtNum(t.ppe)} EPP · ${fmtNum(t.zone)} zona restringida` })}
      ${kpi({ label: "Tasa de cumplimiento", value: fmtPct(t.compliance_rate), tone: rateClass(t.compliance_rate), icon: "shield", sub: `en ${fmtNum(t.worker_hours)} horas-trabajador` })}
      ${kpi({ label: "Duración típica", value: fmtDuration(t.median_duration), icon: "timer", sub: `mediana · promedio ${fmtDuration(t.avg_duration)}` })}
      ${kpi({ label: "Revisadas", value: fmtPct(t.acknowledged_rate, 0), icon: "circle-check", sub: "de las Infracciones en este período" })}
      ${kpi({ label: "Pico de trabajadores", value: fmtNum(t.peak_workers), icon: "users", sub: "en una cámara a la vez" })}`);

    const labels = a.daily.map((d) => shortDate(d.date));
    cleanups.push(stackedBars($("#c-daily", main), {
      labels,
      series: SERIES.map((s) => ({ ...s, values: a.daily.map((d) => d[s.key]) })),
      tipTitle: (i) => `${longDate(a.daily[i].date)} · ${a.daily[i].Infracciones} Infracción(s)`,
    }));
    const hasRate = a.daily.some((d) => d.compliance_rate !== null);
    if (hasRate) {
      cleanups.push(rateLine($("#c-rate", main), {
        labels, values: a.daily.map((d) => d.compliance_rate),
        tipTitle: (i) => `${longDate(a.daily[i].date)} · ${a.daily[i].worker_hours} worker-hours`,
      }));
    } else {
      render($("#c-rate", main), html`<div class="empty small">Sin tiempo monitorizado aún. Activa una cámara para comenzar a recopilar datos.</div>`);
    }
    heatmap($("#c-heat", main), a.heatmap);
    hbars($("#c-items", main), SERIES.map((s) => ({ label: s.label, value: a.by_item[s.key] || 0, color: s.color })).filter((r) => r.value > 0 || r.label !== "Mask"));
    render($("#c-cams", main), a.by_camera.length ? html`<div class="table-wrap"><table class="table">
      <thead><tr><th>Cámara</th><th class="num">Infracciones</th><th class="num">Horas-trabajador</th><th class="num">Cumplimiento</th></tr></thead>
      <tbody>${a.by_camera.map((c) => html`<tr><td><a href="#/cameras/${c.camera_id}">${c.camera_name}</a></td><td class="num">${fmtNum(c.Infracciones)}</td><td class="num">${c.worker_hours}</td><td class="num"><span class="rate ${rateClass(c.compliance_rate)}">${fmtPct(c.compliance_rate)}</span></td></tr>`)}</tbody>
      </table></div>` : html`<div class="empty small">No camera data for this period.</div>`);
    hbars($("#c-zones", main), a.by_zone.map((z) => ({ label: z.zone, value: z.Infracciones, color: "var(--s4)" })));
  }

  $("#range", main).addEventListener("click", (e) => {
    const b = e.target.closest("[data-days]");
    if (b) { f.days = Number(b.dataset.days); load().catch(errorToast); }
  });
  $("#cam", main).addEventListener("change", (e) => { f.camera_id = e.target.value; load().catch(errorToast); });
  await load();
  const off = bus.on((m) => { if (m.type === "theme") load().catch(() => {}); });
  return () => { off(); cleanups.forEach((fn) => fn()); };
}

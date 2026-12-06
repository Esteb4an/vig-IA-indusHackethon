// Settings: general, cameras, detection rules, recording, alerts, security and system info.
import { $, api, confirmDialog, deepMerge, errorToast, fillForm, fmtBytes, html, icon, openDialog, raw, readForm, render, toast } from "../util.js";
import { loadSettings, state } from "../store.js";
import { statusPill } from "./live.js";

const TABS = [
  ["general", "General"], ["cameras", "Cámaras"], ["detection", "Detección y reglas"], ["recording", "Grabación"],
  ["alerts", "Alertas"], ["security", "Seguridad"], ["system", "Sistema"],
];

const num = (name, label, attrs, hint = "") => html`<label class="field">${label}<input type="number" name="${name}" ${raw(attrs)}>${hint ? html`<span class="hint">${hint}</span>` : ""}</label>`;
const check = (name, label, hint = "") => html`<label class="check"><input type="checkbox" name="${name}"><span>${label}${hint ? html`<span class="hint">${hint}</span>` : ""}</span></label>`;

function formPage(title, desc, body) {
  return html`<form class="card" id="form">
    <div class="card-head"><div><h2>${title}</h2><p>${desc}</p></div></div>
    <div class="card-pad stack">${body}</div>
    <div class="dialog-foot"><button type="button" class="btn ghost" id="reset">Restablecer</button><button class="btn primary" type="submit">Guardar cambios</button></div>
  </form>`;
}

const PAGES = {
  general: () => formPage("General", "Detalles del sitio y cuánto tiempo se conservan los datos.", html`
    <div class="field-grid">
      <label class="field">Nombre del sitio<input name="general.site_name" maxlength="80" required pattern=".*\\S.*" title="Escribe al menos una letra o dígito"><span class="hint">Se muestra en el menú lateral, reportes y alertas.</span></label>
      ${num("storage.retention_days", "Conservar Infracciones (días)", 'min="0" max="3650" step="1"', "0 conserva todo. Las Infracciones más antiguas se eliminan cada hora.")}
      ${num("analysis.max_upload_mb", "Tamaño máximo de subida para Analizar (MB)", 'min="1" max="10000" step="1"')}
      ${num("analysis.keep_jobs", "Resultados de análisis a conservar", 'min="1" max="500" step="1"')}
    </div>`),
  detection: (models) => formPage("Detección y reglas de EPP", "Qué cuenta como Infracción y cómo corre el modelo. Los cambios se aplican a las cámaras activas en un segundo, excepto el modelo, que requiere reiniciar la cámara.", html`
    <h3>EPP requerido</h3>
    <div class="row" style="gap:26px">${check("compliance.required_ppe.helmet", raw('<span class="row-tight" style="gap:8px"><svg class="sign"><use href="#i-sign-helmet"/></svg>Casco</span>'))}${check("compliance.required_ppe.vest", raw('<span class="row-tight" style="gap:8px"><svg class="sign"><use href="#i-sign-vest"/></svg>Chaleco</span>'))}${check("compliance.required_ppe.mask", raw('<span class="row-tight" style="gap:8px"><svg class="sign"><use href="#i-sign-mask"/></svg>Mascarilla</span>'))}</div>
    <p class="muted small">Las zonas EPP en una cámara pueden sobreescribir esto para su área.</p>
    <h3>Tiempos</h3>
    <div class="field-grid">
      ${num("compliance.Infracción_delay", "Demora de Infracción (s)", 'min="0" max="60" step="any"', "Cuánto tiempo debe parecer que falta un elemento antes de abrir una Infracción.")}
      ${num("compliance.clear_after", "Cerrar después de (s)", 'min="0" max="300" step="any"', "En cumplimiento este tiempo y la Infracción se cierra.")}
      ${num("compliance.lost_timeout", "Olvidar trabajador después de (s)", 'min="0.1" max="300" step="any"', "Fuera de vista este tiempo y el trabajador se descarta.")}
      ${num("compliance.snapshot_interval", "Captura cada (s)", 'min="1" max="3600" step="1"')}
      ${num("compliance.max_snapshots", "Máx. capturas por Infracción", 'min="1" max="100" step="1"')}
      ${num("compliance.min_overlap", "Superposición para asignar EPP", 'min="0.05" max="1" step="any"', "Porcentaje del cuadro de EPP que debe estar dentro de la persona.")}
    </div>
    ${check("compliance.treat_unseen_as_missing", "Modo estricto", "Un elemento requerido que no se puede ver cuenta como faltante.")}
    <h3>Modelo</h3>
    <div class="field-grid">
      <label class="field">Modelo<input name="detection.weights" list="models-list" placeholder="auto"><span class="hint">"auto", nombre de un modelo, o ruta a un archivo .pt. Reinicia las cámaras para aplicar.</span></label>
      <datalist id="models-list">${raw('<option value="auto">')}${models.map((m) => html`<option value="${m.name}">${m.description}${m.downloaded ? "" : " (se descarga al primer uso)"}</option>`)}</datalist>
      ${num("detection.confidence", "Confianza", 'min="0.01" max="1" step="any"', "Menor detecta más, con más falsas alarmas.")}
      ${num("detection.iou", "IoU (NMS)", 'min="0.05" max="1" step="any"', "Ignorado por modelos sin NMS como YOLO26.")}
      ${num("detection.imgsz", "Tamaño de imagen", 'min="160" max="1920" step="32"')}
      <label class="field">Dispositivo<input name="detection.device" data-nullable placeholder="auto (GPU si está disponible)"><span class="hint">cpu, 0, cuda:0, mps…</span></label>
      <label class="field">Tracker<select name="detection.tracker"><option value="bytetrack.yaml">ByteTrack</option><option value="botsort.yaml">BoT-SORT</option></select></label>
      ${num("detection.max_fps", "FPS máx. por cámara", 'min="1" max="120" step="1"', "Limita el uso de GPU/CPU.")}
    </div>`),
  recording: () => formPage("Grabación", "Clips de video cortos guardados con cada infracción, junto a sus capturas.", html`
    ${check("recording.clips", "Guardar un clip con cada infracción", "Incluye unos segundos antes de que comenzara la infracción.")}
    <div class="field-grid" id="recording-fields">
      ${num("recording.pre_seconds", "Segundos antes", 'min="0" max="30" step="1"')}
      ${num("recording.max_seconds", "Clip más largo (s)", 'min="2" max="120" step="1"')}
      ${num("recording.fps", "FPS del clip", 'min="1" max="30" step="1"')}
      ${num("recording.max_width", "Ancho del clip (px)", 'min="320" max="1920" step="16"')}
    </div>
    <div class="notice info" id="clips-notice" hidden>
      ${icon("info")} Para desactivar la grabación automática necesitas tener las <b>alertas de sonido activadas</b> en el dashboard (botón 🔔). Esto asegura que las infracciones sean notificadas de alguna forma.
    </div>
    <p class="muted small" id="codec"></p>`),
  alerts: () => formPage("Alertas", "Notifica cuando se abre una Infracción de EPP o una emergencia de audio: Telegram, Slack, Discord o cualquier webhook.", html`
    <section class="subsection">
      <header class="subsection-head"><h3>${icon("bell")}Telegram</h3><span class="pill" id="tg-state">No configurado</span></header>
      <ol class="steps">
        <li><b>Crea el bot.</b> En Telegram, abre <a href="https://t.me/BotFather" target="_blank" rel="noopener">@BotFather</a>, envía <code>/newbot</code> y elige un nombre. BotFather responde con el token.</li>
        <li><b>Pega el token</b> abajo.
          <label class="field" style="margin-top:10px">Token del bot (HTTP API)<input name="alerts.telegram_bot_token" data-nullable autocomplete="off" spellcheck="false" placeholder="123456789:AAH…" class="mono"></label></li>
        <li><b>Conecta el chat.</b> Envía cualquier mensaje al bot, luego presiona <i>Buscar chat</i> y selecciónalo.
          <div class="row" style="margin-top:10px;align-items:flex-end">
            <label class="field" style="flex:1 1 220px">Chat ID<input name="alerts.telegram_chat_id" data-nullable autocomplete="off" placeholder="-1001234567890" class="mono"></label>
            <button type="button" class="btn" id="tg-find">${icon("refresh")}Buscar chat</button>
          </div>
          <div id="tg-chats"></div></li>
        <li><b>Pruébalo.</b> <i>Enviar alerta de prueba</i> guarda esta página y envía un mensaje de ejemplo.</li>
      </ol>
    </section>
    <section class="subsection">
      <header class="subsection-head"><h3>${icon("external")}Webhook</h3><span class="muted small">Opcional</span></header>
      <div class="field-grid">
        <label class="field" style="grid-column:1/-1">URL del webhook<input name="alerts.webhook_url" data-nullable type="url" placeholder="https://hooks.slack.com/services/…"></label>
        <label class="field">Formato<select name="alerts.format"><option value="generic">JSON genérico</option><option value="slack">Slack</option><option value="discord">Discord</option></select></label>
      </div>
    </section>
    <section class="subsection">
      <header class="subsection-head"><h3>${icon("settings")}Entrega</h3></header>
      <div class="field-grid">
        ${num("alerts.cooldown", "Cooldown por fuente (s)", 'min="0" max="86400" step="1"', "Tiempo mínimo entre dos alertas de la misma cámara o micrófono.")}
        <label class="field">Dirección del dashboard<input name="alerts.public_url" data-nullable type="url" placeholder="https://vigia.example.com"><span class="hint">Agrega un enlace al evento en cada alerta.</span></label>
      </div>
    </section>
    <div class="row"><button type="button" class="btn primary" id="test-alert">${icon("bell")}Enviar alerta de prueba</button><span class="muted small" id="test-out"></span></div>`),
};

function cameraDialog(cam, onSaved) {
  const isNew = !cam;
  cam = cam || { id: "", name: "", source: "", enabled: true, autostart: true, loop: true, zones: [] };
  const d = openDialog(html`
    <form id="cam-form">
      <div class="dialog-head"><h2>${isNew ? "Agregar cámara" : `Editar ${cam.name}`}</h2><button type="button" class="icon-btn" data-close aria-label="Cerrar">${icon("x")}</button></div>
      <div class="dialog-body stack">
        <label class="field">Nombre<input name="name" required maxlength="80" pattern=".*\\S.*" title="Escribe al menos una letra o dígito" placeholder="Puerta norte" value="${cam.name}"></label>
        <label class="field">ID<input name="id" required pattern="[a-z0-9][a-z0-9_\\-]{0,39}" placeholder="puerta-norte" value="${cam.id}" ${isNew ? "" : raw("readonly")}><span class="hint">Letras minúsculas, dígitos, - y _. No se puede cambiar después.</span></label>
        <label class="field">Fuente<input name="source" required pattern=".*\\S.*" title="Escribe al menos una letra o dígito" placeholder="0, /videos/obra.mp4 o rtsp://user:pass@192.168.1.20/stream1" value="${cam.source}">
          <span class="hint"><b>0</b>, <b>1</b>… para webcams, ruta a un archivo de video, o URL <b>rtsp://</b> o <b>http://</b>.</span></label>
        <div class="row" style="gap:22px">
          <label class="check"><input type="checkbox" name="enabled" ${cam.enabled ? raw("checked") : ""}>Activada</label>
          <label class="check"><input type="checkbox" name="autostart" ${cam.autostart ? raw("checked") : ""}>Iniciar con el servidor</label>
          <label class="check"><input type="checkbox" name="loop" ${cam.loop ? raw("checked") : ""}>Repetir archivos de video</label>
        </div>
      </div>
      <div class="dialog-foot"><button type="button" class="btn" data-close>Cancelar</button><button class="btn primary">${isNew ? "Agregar cámara" : "Guardar"}</button></div>
    </form>`, { narrow: true });
  const form = $("#cam-form", d);
  form.name.addEventListener("input", () => {
    if (isNew && !form.id.dataset.touched) form.id.value = form.name.value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
  });
  form.id.addEventListener("input", () => { form.id.dataset.touched = "1"; });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = { ...readForm(form), zones: cam.zones };
    try {
      await api(isNew ? "/api/cameras" : `/api/cameras/${cam.id}`, { method: isNew ? "POST" : "PUT", body });
      d.close();
      toast(isNew ? "Cámara agregada" : "Cámara guardada");
      onSaved();
    } catch (err) { errorToast(err); }
  });
}

async function camerasPage(el) {
  const draw = async () => {
    const cams = await api("/api/cameras");
    render(el, html`<section class="card">
      <div class="card-head"><div><h2>Cámaras</h2><p>Webcams, archivos de video y streams de red. Cada cámara corre en su propio hilo.</p></div>
        <button class="btn primary" id="add-cam">${icon("plus", "ic-sm")}Agregar cámara</button></div>
      ${cams.length ? html`<div class="table-wrap"><table class="table">
        <thead><tr><th>Nombre</th><th>Fuente</th><th>Estado</th><th>Zonas</th><th>Iniciar con el servidor</th><th></th></tr></thead>
        <tbody>${cams.map((c) => html`<tr data-id="${c.id}">
          <td><b>${c.name}</b><br><span class="muted mono">${c.id}</span></td>
          <td class="mono" style="max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${c.source}">${c.source}</td>
          <td>${c.enabled ? statusPill(c.status) : html`<span class="pill">Desactivada</span>`}</td>
          <td><a href="#/cameras/${c.id}/zones">${c.zones.length ? `${c.zones.length} zona(s)` : "Agregar zonas"}</a></td>
          <td>${c.autostart ? "Sí" : "No"}</td>
          <td style="text-align:right;white-space:nowrap">
            <button class="icon-btn sm" data-edit title="Editar" aria-label="Editar ${c.name}">${icon("edit", "ic-sm")}</button>
            <button class="icon-btn sm" data-del title="Eliminar" aria-label="Eliminar ${c.name}">${icon("trash", "ic-sm")}</button></td>
        </tr>`)}</tbody></table></div>` : html`<div class="empty">${icon("live")}<h3>Sin cámaras</h3><p>Agrega una para comenzar a monitorear.</p></div>`}
    </section>`);
    $("#add-cam", el).addEventListener("click", () => cameraDialog(null, draw));
    el.querySelectorAll("tr[data-id]").forEach((tr) => {
      const cam = cams.find((c) => c.id === tr.dataset.id);
      $("[data-edit]", tr).addEventListener("click", () => cameraDialog(cam, draw));
      $("[data-del]", tr).addEventListener("click", async () => {
        if (!(await confirmDialog(`¿Eliminar ${cam.name}?`, "La cámara y sus zonas se eliminan. Las Infracciones registradas se conservan.", "Eliminar"))) return;
        try { await api(`/api/cameras/${cam.id}`, { method: "DELETE" }); toast("Cámara eliminada"); draw(); } catch (err) { errorToast(err); }
      });
    });
  };
  await draw();
}

async function securityPage(el) {
  const draw = async () => {
    const a = await api("/api/auth/status");
    state.auth = a;
    $("#logout-btn").hidden = !a.enabled;
    render(el, html`<div class="stack">
      ${a.enabled ? "" : html`<div class="notice">${icon("alert")}<span><b>No hay contraseña configurada.</b> Cualquiera que llegue a esta dirección puede ver las cámaras y cambiar la configuración. Establece una contraseña antes de exponer el dashboard en la red.</span></div>`}
      ${a.from_env ? html`<div class="notice info">La contraseña proviene de la variable de entorno <code>PPE_GUARD_PASSWORD</code>. Una contraseña cambiada aquí es reemplazada por ella al reiniciar.</div>` : ""}
      <form class="card" id="pw-form">
        <div class="card-head"><div><h2>${a.enabled ? "Cambiar contraseña" : "Establecer contraseña"}</h2><p>Una contraseña para el dashboard. Cambiarla cierra todas las demás sesiones.</p></div></div>
        <div class="card-pad field-grid">
          ${a.enabled ? html`<label class="field">Contraseña actual<input type="password" name="current" autocomplete="current-password" required></label>` : ""}
          <label class="field">Nueva contraseña<input type="password" name="new" minlength="8" autocomplete="new-password" required><span class="hint">Al menos 8 caracteres.</span></label>
          <label class="field">Repetir nueva contraseña<input type="password" name="repeat" minlength="8" autocomplete="new-password" required></label>
        </div>
        <div class="dialog-foot">${a.enabled ? html`<button type="button" class="btn danger" id="pw-clear">Eliminar contraseña</button><span class="spacer"></span>` : ""}<button class="btn primary">${a.enabled ? "Cambiar contraseña" : "Establecer contraseña"}</button></div>
      </form>
      <section class="card">
        <div class="card-head"><div><h2>Token API</h2><p>Para scripts e integraciones: envía <code>Authorization: Bearer &lt;token&gt;</code>, o agrega <code>?token=</code> a URLs GET como el stream MJPEG de una cámara.</p></div></div>
        <div class="card-pad stack">
          <div class="row"><span>${a.token_set ? "Hay un token activo." : "Sin token."}</span><span class="spacer"></span>
            ${a.token_set ? html`<button class="btn danger" id="tok-revoke">Revocar</button>` : ""}
            <button class="btn" id="tok-new" ${a.enabled ? "" : raw("disabled")}>${a.token_set ? "Reemplazar token" : "Crear token"}</button></div>
          ${a.enabled ? "" : html`<p class="muted small">Establece una contraseña primero.</p>`}
          <div id="tok-out"></div>
        </div>
      </section>
    </div>`);
    $("#pw-form", el).addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = e.target;
      if (f.new.value !== f.repeat.value) { errorToast(new Error("Las contraseñas nuevas no coinciden")); return; }
      try { await api("/api/auth/password", { method: "POST", body: { current: f.current?.value, new: f.new.value } }); toast("Contraseña guardada"); draw(); } catch (err) { errorToast(err); }
    });
    $("#pw-clear", el)?.addEventListener("click", async () => {
      const cur = $("#pw-form", el).current.value;
      if (!cur) { errorToast(new Error("Ingresa la contraseña actual primero")); return; }
      if (!(await confirmDialog("¿Eliminar la contraseña?", "El dashboard quedará abierto a cualquiera que llegue a él y el token API se revocará.", "Eliminar"))) return;
      try { await api("/api/auth/password/clear", { method: "POST", body: { current: cur } }); toast("Contraseña eliminada"); draw(); } catch (err) { errorToast(err); }
    });
    $("#tok-new", el)?.addEventListener("click", async () => {
      try {
        const { token } = await api("/api/auth/token", { method: "POST" });
        await draw();
        render($("#tok-out", el), html`<div class="notice info" style="flex-direction:column"><b>Copia este token ahora. No se mostrará de nuevo.</b><code style="word-break:break-all">${token}</code></div>`);
      } catch (err) { errorToast(err); }
    });
    $("#tok-revoke", el)?.addEventListener("click", async () => {
      try { await api("/api/auth/token", { method: "DELETE" }); toast("Token revocado"); draw(); } catch (err) { errorToast(err); }
    });
  };
  await draw();
}

async function systemPage(el) {
  const s = await api("/api/system");
  const st = s.storage;
  render(el, html`<div class="grid-2">
    <section class="card"><div class="card-head"><h2>${icon("cpu")}Software</h2></div><div class="card-pad"><dl class="meta">
      <dt>Vig.IA Industrial</dt><dd>${s.version}</dd><dt>Python</dt><dd>${s.python} (${s.platform})</dd>
      <dt>PyTorch</dt><dd>${s.torch || "–"}</dd><dt>Ultralytics</dt><dd>${s.ultralytics || "–"}</dd>
      <dt>Cómputo</dt><dd>${s.device}</dd>
      <dt>Codec de video</dt><dd>${s.video_codec.fourcc} (${s.video_codec.mime})${s.video_codec.playable ? "" : " · no reproducible en navegadores"}</dd>
      <dt>Visores en vivo</dt><dd>${s.websocket_clients}</dd>
    </dl></div></section>
    <section class="card"><div class="card-head"><h2>${icon("disk")}Almacenamiento</h2></div><div class="card-pad"><dl class="meta">
      <dt>Carpeta de datos</dt><dd class="mono" style="word-break:break-all">${s.data_dir}</dd>
      <dt>Base de datos</dt><dd>${fmtBytes(st.database_bytes)}</dd><dt>Capturas</dt><dd>${fmtBytes(st.snapshots_bytes)}</dd>
      <dt>Clips</dt><dd>${fmtBytes(st.clips_bytes)}</dd><dt>Resultados de análisis</dt><dd>${fmtBytes(st.analysis_bytes)}</dd>
      <dt>Disco libre</dt><dd>${fmtBytes(st.disk_free_bytes)} de ${fmtBytes(st.disk_total_bytes)}</dd>
    </dl></div></section>
    <section class="card" style="grid-column:1/-1"><div class="card-head"><h2>${icon("external")}API</h2></div><div class="card-pad">
      <p>Documentación interactiva de la API en <a href="/docs">/docs</a> (esquema OpenAPI en <a href="/openapi.json">/openapi.json</a>).</p>
    </div></section>
  </div>`);
}

export async function mount(main, [tab = "general"]) {
  if (!TABS.some(([k]) => k === tab)) tab = "general";
  render(main, html`
    <div class="page-head"><div><div class="eyebrow">Sistema</div><h1>Configuración</h1><p>Guardado en <code>settings.json</code> en la carpeta de datos.</p></div></div>
    <nav class="tabs">${TABS.map(([k, label]) => html`<a href="#/settings/${k}" class="${k === tab ? "active" : ""}">${label}</a>`)}</nav>
    <div id="page"></div>`);
  const el = $("#page", main);
  if (tab === "cameras") return camerasPage(el);
  if (tab === "security") return securityPage(el);
  if (tab === "system") return systemPage(el);

  const models = tab === "detection" ? await api("/api/models") : [];
  render(el, PAGES[tab](models));
  const form = $("#form", el);
  const fill = async () => fillForm(form, await loadSettings());
  await fill();
  if (tab === "recording") {
    api("/api/system").then((s) => {
      $("#codec", el).textContent = s.video_codec.playable
        ? `Los clips se guardan como ${s.video_codec.mime} (${s.video_codec.fourcc}).`
        : `Este build de OpenCV solo puede escribir video ${s.video_codec.fourcc}, que los navegadores no pueden reproducir; los clips se pueden descargar igual.`;
    }).catch(() => {});

    // Lógica: no permitir desactivar clips si las alertas de sonido están apagadas
    const clipsCheck = form.elements["recording.clips"];
    const notice = $("#clips-notice", el);
    const fields = $("#recording-fields", el);

    const updateClipsState = () => {
      const soundOn = localStorage.getItem("ppe-sound-alerts") === "true";
      if (!clipsCheck.checked && !soundOn) {
        // Forzar reactivar — no se puede desactivar sin sonido
        clipsCheck.checked = true;
        notice.hidden = false;
        fields.style.opacity = "1";
      } else {
        notice.hidden = clipsCheck.checked; // mostrar aviso solo si está desactivado
        fields.style.opacity = clipsCheck.checked ? "1" : "0.4";
        fields.style.pointerEvents = clipsCheck.checked ? "" : "none";
      }
    };

    clipsCheck.addEventListener("change", () => {
      const soundOn = localStorage.getItem("ppe-sound-alerts") === "true";
      if (!clipsCheck.checked && !soundOn) {
        clipsCheck.checked = true;
        notice.hidden = false;
        toast("Activa las alertas de sonido (🔔) antes de desactivar la grabación", "bad");
        return;
      }
      updateClipsState();
    });

    updateClipsState();
  }
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const current = await api("/api/settings");
      await api("/api/settings", { method: "PUT", body: deepMerge(current, readForm(form)) });
      await loadSettings();
      toast("Configuración guardada");
    } catch (err) { errorToast(err); }
  });
  $("#reset", el).addEventListener("click", fill);
  if (tab === "alerts") wireAlerts(el, form);
  if (tab === "detection") {
    const restore = html`<button type="button" class="btn ghost" id="defaults">Restore defaults</button>`;
    $("#reset", el).insertAdjacentHTML("afterend", restore.__raw);
    $("#defaults", el).addEventListener("click", async () => {
      if (!(await confirmDialog("¿Restaurar configuración por defecto?", "Detección, reglas, grabación, alertas y almacenamiento vuelven a sus valores por defecto. Las cámaras y zonas se conservan.", "Restaurar", false))) return;
      try { await api("/api/settings/reset", { method: "POST" }); await fill(); toast("Valores por defecto restaurados"); } catch (err) { errorToast(err); }
    });
  }
  return () => {};
}


const CHANNEL_LABEL = { telegram: "Telegram", webhook: "webhook" };

function wireAlerts(el, form) {
  const token = form.elements["alerts.telegram_bot_token"];
  const chat = form.elements["alerts.telegram_chat_id"];
  const state$ = $("#tg-state", el);
  const paint = () => {
    const ok = token.value.trim() && chat.value.trim();
    state$.className = `pill ${ok ? "good" : token.value.trim() ? "warn" : ""}`;
    state$.textContent = ok ? "Ready" : token.value.trim() ? "Chat missing" : "Not configured";
  };
  paint();
  form.addEventListener("input", paint);
  $("#reset", el).addEventListener("click", () => setTimeout(paint, 50));

  $("#tg-find", el).addEventListener("click", async (e) => {
    const out = $("#tg-chats", el);
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const r = await api("/api/alerts/telegram/discover", { method: "POST", body: { token: token.value.trim() || null } });
      if (!r.chats.length) {
        render(out, html`<div class="notice info">${icon("info")}<span>Bot <b>@${r.bot.username}</b> is valid, but nobody has written to it yet. Open <a href="https://t.me/${r.bot.username}" target="_blank" rel="noopener">t.me/${r.bot.username}</a>, press <b>Start</b> or send a message, then try again.</span></div>`);
      } else {
        render(out, html`<div class="chat-pick"><span class="muted small">Bot <b>@${r.bot.username}</b> · pick the chat that should receive alerts:</span>
          ${r.chats.map((c) => html`<button type="button" class="chat-opt" data-id="${c.id}"><b>${c.name}</b><span class="mono">${c.id}</span><span class="muted">${c.type}</span></button>`)}</div>`);
        out.querySelectorAll(".chat-opt").forEach((b) => b.addEventListener("click", () => {
          chat.value = b.dataset.id; paint();
          out.querySelectorAll(".chat-opt").forEach((x) => x.classList.toggle("selected", x === b));
        }));
        if (r.chats.length === 1 && !chat.value) { chat.value = r.chats[0].id; paint(); out.querySelector(".chat-opt").classList.add("selected"); }
      }
    } catch (err) { errorToast(err); render(out, ""); }
    finally { btn.disabled = false; }
  });

  $("#test-alert", el).addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    if (!form.reportValidity()) return;
    btn.disabled = true;
    try {
      const current = await api("/api/settings");
      await api("/api/settings", { method: "PUT", body: deepMerge(current, readForm(form)) });
      await loadSettings();
      const r = await api("/api/alerts/test", { method: "POST" });
      const sent = (r.sent || []).map((k) => CHANNEL_LABEL[k] || k).join(" and ");
      toast(`Test alert sent to ${sent}`);
      $("#test-out", el).textContent = `Saved · last test delivered to ${sent}.`;
    } catch (err) { errorToast(err); }
    finally { btn.disabled = false; }
  });
}

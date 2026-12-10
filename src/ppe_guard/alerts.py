"""Alerts for new violations and emergencies: webhooks (generic JSON, Slack, Discord) and Telegram."""

from __future__ import annotations

import json
import queue
import random
import ssl
import threading
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime

from ppe_guard.config import AlertSettings

# Contexto SSL que ignora certificados auto-firmados (proxy corporativo / antivirus)
_SSL_CTX = ssl.create_default_context()
_SSL_CTX.check_hostname = False
_SSL_CTX.verify_mode = ssl.CERT_NONE

TELEGRAM_API = "https://api.telegram.org"


_ITEM_ES = {"helmet": "casco", "vest": "chaleco", "mask": "mascarilla", "zone": "zona restringida"}


_ITEM_ORDER = ("helmet", "vest", "mask")


DEMO_AREAS = [f"Almacén {n}" for n in range(1, 7)]  # Almacén 1 … Almacén 6


def _area(event: dict) -> str:
    """Where it happened: the camera's area (chosen when it was connected, e.g. "Almacén 1"),
    plus the zone drawn on the camera the person stands in; with neither, a random demo area."""
    zones = [a for a in event.get("areas") or [] if a]
    if not zones and event.get("zone_name"):
        zones = [event["zone_name"]]
    zone = ", ".join(dict.fromkeys(zones))
    area = event.get("area")
    if area:
        return f"{area} · {zone}" if zone and zone.casefold() != area.casefold() else area
    return zone or random.choice(DEMO_AREAS)


def _equipment_lines(event: dict) -> list[str]:
    """One line per PPE item: missing, worn or not visible, as the AI saw it."""
    missing = set(event.get("missing") or [])
    items: dict = event.get("items") or {}
    required = event.get("required") or sorted(missing | set(items), key=_ITEM_ORDER.index)
    lines = []
    for it in _ITEM_ORDER:
        if it not in required and it not in missing:
            continue
        name = _ITEM_ES[it].capitalize()
        status = "missing" if it in missing else items.get(it, "unknown")
        if status == "missing":
            lines.append(f"❌ {name}: NO lo lleva")
        elif status == "worn":
            lines.append(f"✅ {name}: lo lleva")
        else:
            lines.append(f"❔ {name}: no se ve bien en cámara")
    return lines


def message_text(settings: AlertSettings, event: dict, site: str | None = None) -> str:
    """Spanish notice for the site administrator, with everything the AI saw."""
    when = datetime.fromtimestamp(event["started_at"]).strftime("%d/%m/%Y %H:%M:%S")
    kind = event.get("kind")
    head = [f"🏢 Sitio: {site}"] if site else []
    if kind == "audio":
        audio_kind = event.get("audio_kind", "loud")
        label = ", ".join(event.get("missing") or []) or "sonido de emergencia"
        if audio_kind == "scream":
            header = "🗣️ ALERTA DE EMERGENCIA — Grito / llamado de auxilio"
            icon_kind = "🗣️"
        elif audio_kind == "explosion":
            header = "💥 ALERTA DE EMERGENCIA — Explosión / detonación"
            icon_kind = "💥"
        else:
            header = "🔊 ALERTA DE EMERGENCIA — Ruido fuerte detectado"
            icon_kind = "🔊"
        lines = [header, "", *head,
                 f"🎙️ Micrófono: {event['camera_name']}",
                 f"{icon_kind} Tipo de sonido: {label}", f"🕒 Hora: {when}", "",
                 "Revise el área de inmediato."]
    elif kind == "zone":
        lines = ["⛔ ALERTA DE SEGURIDAD — Ingreso a zona restringida", "", *head,
                 f"📍 Área: {_area(event)}", f"📷 Cámara: {event['camera_name']}", f"🕒 Hora: {when}", "",
                 "Una persona entró a un área donde no está permitido el ingreso."]
    else:
        missing = [_ITEM_ES.get(m, m) for m in sorted(event.get("missing") or [], key=lambda m: (
            _ITEM_ORDER.index(m) if m in _ITEM_ORDER else 9))]
        lines = ["⚠️ ALERTA DE SEGURIDAD — Falta de EPP", "", *head,
                 f"📍 Área: {_area(event)}", f"📷 Cámara: {event['camera_name']}", f"🕒 Hora: {when}", "",
                  "🦺 Indumentaria detectada por la IA:", "", *_equipment_lines(event), ""]
        lines.append(f"Falta: {', '.join(missing)}." if missing else "Falta equipo de protección.")
        lines.append("Se recomienda detener la tarea hasta que use el equipo completo.")
    if "people_in_view" in event:
        n, bad = event["people_in_view"], event.get("people_violating", 0)
        lines.append("")
        lines.append(f"👥 En cámara ahora: {n} persona{'s' if n != 1 else ''}"
                     f"{f', {bad} con infracción' if bad else ''}.")
    if settings.public_url:
        anchor = "emergencies" if kind == "audio" else f"violations/{event['id']}"
        lines += ["", f"🔗 Ver en el panel: {settings.public_url}/#/{anchor}"]
    text = "\n".join(lines)
    if event.get("test"):
        text = "🧪 MENSAJE DE PRUEBA (no es una alerta real)\n\n" + text
    return text




def _pct(v: float | None) -> str:
    return "–" if v is None else f"{v * 100:.1f}%"


def report_text(report: dict, site: str | None = None, camera: str | None = None,
                public_url: str | None = None) -> str:
    """Short Spanish summary of a report (from /api/report), sent as a Telegram notice."""
    t = report["totals"]
    days = report["days"]
    start = report["start"]
    period = f"día {start}" if days == 1 else f"semana desde {start} ({days} días)"
    lines = [f"📋 Reporte de cumplimiento EPP — {site or 'Sitio'}",
             f"Período: {period} · {camera or 'todas las cámaras'}", "",
             f"• Infracciones: {t['violations']} ({t['ppe']} EPP · {t['zone']} zona restringida)",
             f"• Cumplimiento: {_pct(t['compliance_rate'])}",
             f"• Revisadas: {_pct(t['acknowledged_rate'])}"]
    missing = [f"{_ITEM_ES.get(k, k)} {n}" for k, n in report.get("by_item", {}).items() if n]
    if missing:
        lines.append(f"• Faltó: {', '.join(missing)}")
    top = [c for c in report.get("by_camera", []) if c.get("violations")][:3]
    if top:
        lines.append("• Cámaras con más infracciones: "
                     + ", ".join(f"{c['camera_name']} ({c['violations']})" for c in top))
    if public_url:
        lines += ["", f"Ver reporte completo: {public_url}/#/reports"]
    return "\n".join(lines)


def build_payload(settings: AlertSettings, event: dict, site: str | None = None) -> dict:
    """Shape the webhook body for the configured service."""
    text = message_text(settings, event, site)
    if settings.format == "slack":
        return {"text": text}
    if settings.format == "discord":
        return {"content": text}
    return {"type": "ppe_violation", "message": text, **event}


def post_json(url: str, payload: dict, timeout: float = 10.0) -> int:
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json", "User-Agent": "ppe-guard"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout, context=_SSL_CTX) as r:
        return r.status


# ---- Telegram Bot API ------------------------------------------------------------------------------


class TelegramError(RuntimeError):
    """A Telegram Bot API call failed; the message never contains the bot token."""


def telegram_call(token: str, method: str, payload: dict | None = None, timeout: float = 10.0) -> dict:
    """Call a Bot API method and return its ``result``."""
    req = urllib.request.Request(
        f"{TELEGRAM_API}/bot{token}/{method}",
        data=json.dumps(payload or {}).encode(),
        headers={"Content-Type": "application/json", "User-Agent": "ppe-guard"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=_SSL_CTX) as r:
            body = json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            desc = json.loads(e.read() or b"{}").get("description") or e.reason
        except Exception:
            desc = e.reason
        if e.code == 401:
            desc = "bot token rejected by Telegram (Unauthorized)"
        raise TelegramError(f"Telegram {method}: {desc}") from None
    except urllib.error.URLError as e:
        raise TelegramError(f"cannot reach api.telegram.org: {e.reason}") from None
    if not body.get("ok"):
        raise TelegramError(f"Telegram {method}: {body.get('description', 'unknown error')}")
    return body["result"]


def telegram_send(settings: AlertSettings, text: str) -> int:
    telegram_call(
        settings.telegram_bot_token,
        "sendMessage",
        {"chat_id": settings.telegram_chat_id, "text": text, "disable_web_page_preview": True},
    )
    return 200


def telegram_send_photo(settings: AlertSettings, caption: str, jpeg: bytes, timeout: float = 20.0) -> int:
    """Send a JPEG with a caption (multipart upload). Errors never contain the bot token."""
    boundary = uuid.uuid4().hex
    parts = []
    for name, value in (("chat_id", settings.telegram_chat_id), ("caption", caption[:1024])):
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode())
    parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="photo"; filename="evidencia.jpg"\r\n'
                 f"Content-Type: image/jpeg\r\n\r\n".encode() + jpeg + b"\r\n")
    parts.append(f"--{boundary}--\r\n".encode())
    req = urllib.request.Request(
        f"{TELEGRAM_API}/bot{settings.telegram_bot_token}/sendPhoto",
        data=b"".join(parts),
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}", "User-Agent": "ppe-guard"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=_SSL_CTX) as r:
            body = json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        desc = "bot token rejected by Telegram (Unauthorized)" if e.code == 401 else e.reason
        raise TelegramError(f"Telegram sendPhoto: {desc}") from None
    except urllib.error.URLError as e:
        raise TelegramError(f"cannot reach api.telegram.org: {e.reason}") from None
    if not body.get("ok"):
        raise TelegramError(f"Telegram sendPhoto: {body.get('description', 'unknown error')}")
    return 200


def telegram_discover(token: str) -> dict:
    """Return the bot's identity and the chats that recently wrote to it (to find the chat id)."""
    me = telegram_call(token, "getMe")
    # A webhook left by another program makes getUpdates fail (409): take the bot over.
    if telegram_call(token, "getWebhookInfo").get("url"):
        telegram_call(token, "deleteWebhook", {"drop_pending_updates": False})
    updates = telegram_call(token, "getUpdates", {"limit": 100, "timeout": 0})
    chats: dict[str, dict] = {}
    for u in updates:
        msg = u.get("message") or u.get("channel_post") or u.get("my_chat_member") or {}
        chat = msg.get("chat")
        if not chat:
            continue
        name = chat.get("title") or " ".join(
            p for p in (chat.get("first_name"), chat.get("last_name")) if p
        ) or chat.get("username") or str(chat["id"])
        chats[str(chat["id"])] = {"id": str(chat["id"]), "name": name, "type": chat.get("type", "")}
    return {"bot": {"username": me.get("username"), "name": me.get("first_name")}, "chats": list(chats.values())}


# ---- dispatcher --------------------------------------------------------------------------------------


class AlertDispatcher:
    """Sends alerts on a background thread so slow endpoints never stall video processing."""

    def __init__(self, get_settings, get_site=lambda: None) -> None:
        self._get_settings = get_settings
        self._get_site = get_site
        self._queue: queue.Queue[tuple[dict, bytes | None] | None] = queue.Queue(maxsize=200)
        self._last_sent: dict[str, float] = {}
        self._thread = threading.Thread(target=self._run, name="alerts", daemon=True)
        self._thread.start()
        self.last_error: str | None = None

    def notify(self, event: dict, photo: bytes | None = None) -> bool:
        """Queue an alert (optionally with a JPEG photo), honouring the per-camera cooldown."""
        s: AlertSettings = self._get_settings()
        if not s.any_channel:
            return False
        now = time.time()
        cam = event.get("camera_id", "")
        if now - self._last_sent.get(cam, 0.0) < s.cooldown:
            return False
        self._last_sent[cam] = now
        try:
            self._queue.put_nowait((event, photo))
        except queue.Full:
            return False
        return True

    def send_test(self) -> dict:
        """Send a sample alert to every configured channel. Raises ValueError if none is set."""
        s: AlertSettings = self._get_settings()
        if not s.any_channel:
            raise ValueError("no alert channel configured (webhook URL or Telegram bot + chat)")
        now = time.time()
        sample = {"id": "test", "kind": "ppe", "camera_id": "test", "camera_name": "Cámara de prueba",
                  "worker_key": "t1", "missing": ["helmet"], "zone_id": None, "zone_name": None,
                  "started_at": now, "last_seen": now, "ended_at": None, "test": True,
                  "items": {"helmet": "missing", "vest": "worn"}, "required": ["helmet", "vest"],
                  "people_in_view": 2, "people_violating": 1}
        return self._deliver(s, sample, raise_errors=True)

    def close(self) -> None:
        self._queue.put(None)

    def _deliver(self, s: AlertSettings, event: dict, raise_errors: bool = False,
                 photo: bytes | None = None) -> dict:
        site = self._get_site()
        results: dict[str, int] = {}
        errors: list[str] = []
        if s.webhook_url:
            try:
                results["webhook"] = post_json(s.webhook_url, build_payload(s, event, site))
            except Exception as e:
                errors.append(f"webhook: {type(e).__name__}: {e}")
        if s.telegram_enabled:
            try:
                text = message_text(s, event, site)
                if photo:
                    try:
                        results["telegram"] = telegram_send_photo(s, text, photo)
                    except TelegramError as e:  # the photo failed: still send the notice as text
                        print(f"[ppe-guard] telegram photo failed, sending text: {e}")
                        results["telegram"] = telegram_send(s, text)
                else:
                    results["telegram"] = telegram_send(s, text)
            except Exception as e:
                errors.append(f"telegram: {e}")
        self.last_error = "; ".join(errors) or None
        if errors:
            print(f"[ppe-guard] alert failed: {self.last_error}")
            if raise_errors:
                raise RuntimeError(self.last_error)
        return results

    def _run(self) -> None:
        while True:
            item = self._queue.get()
            if item is None:
                return
            event, photo = item
            s: AlertSettings = self._get_settings()
            if s.any_channel:
                self._deliver(s, event, photo=photo)

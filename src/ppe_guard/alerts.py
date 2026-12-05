"""Alerts for new violations and emergencies: webhooks (generic JSON, Slack, Discord) and Telegram."""

from __future__ import annotations

import json
import queue
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime

from ppe_guard.config import AlertSettings

TELEGRAM_API = "https://api.telegram.org"


def message_text(settings: AlertSettings, event: dict, site: str | None = None) -> str:
    """One human-readable line (plus an optional link) describing the event."""
    where = f"{site} / {event['camera_name']}" if site else event["camera_name"]
    when = datetime.fromtimestamp(event["started_at"]).strftime("%Y-%m-%d %H:%M:%S")
    kind = event.get("kind")
    if kind == "zone":
        zone = event.get("zone_name") or "a restricted zone"
        text = f"Restricted zone entered on {where}: worker in {zone} (since {when})."
    elif kind == "audio":
        what = ", ".join(event.get("missing") or []) or "emergency sound"
        text = f"Audio emergency on {where}: {what} detected ({when})."
    else:
        missing = ", ".join(event["missing"]) or "PPE"
        text = f"PPE violation on {where}: worker missing {missing} (since {when})."
    if settings.public_url:
        anchor = "emergencies" if kind == "audio" else f"violations/{event['id']}"
        text += f"\n{settings.public_url}/#/{anchor}"
    return text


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
    with urllib.request.urlopen(req, timeout=timeout) as r:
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
        with urllib.request.urlopen(req, timeout=timeout) as r:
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


def telegram_discover(token: str) -> dict:
    """Return the bot's identity and the chats that recently wrote to it (to find the chat id)."""
    me = telegram_call(token, "getMe")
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
        self._queue: queue.Queue[dict | None] = queue.Queue(maxsize=200)
        self._last_sent: dict[str, float] = {}
        self._thread = threading.Thread(target=self._run, name="alerts", daemon=True)
        self._thread.start()
        self.last_error: str | None = None

    def notify(self, event: dict) -> bool:
        """Queue an alert for a newly opened event, honouring the per-camera cooldown."""
        s: AlertSettings = self._get_settings()
        if not s.any_channel:
            return False
        now = time.time()
        cam = event.get("camera_id", "")
        if now - self._last_sent.get(cam, 0.0) < s.cooldown:
            return False
        self._last_sent[cam] = now
        try:
            self._queue.put_nowait(event)
        except queue.Full:
            return False
        return True

    def send_test(self) -> dict:
        """Send a sample alert to every configured channel. Raises ValueError if none is set."""
        s: AlertSettings = self._get_settings()
        if not s.any_channel:
            raise ValueError("no alert channel configured (webhook URL or Telegram bot + chat)")
        now = time.time()
        sample = {"id": "test", "kind": "ppe", "camera_id": "test", "camera_name": "Test camera",
                  "worker_key": "t1", "missing": ["helmet"], "zone_id": None, "zone_name": None,
                  "started_at": now,
                  "last_seen": now, "ended_at": None, "test": True}
        return self._deliver(s, sample, raise_errors=True)

    def close(self) -> None:
        self._queue.put(None)

    def _deliver(self, s: AlertSettings, event: dict, raise_errors: bool = False) -> dict:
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
                results["telegram"] = telegram_send(s, message_text(s, event, site))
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
            event = self._queue.get()
            if event is None:
                return
            s: AlertSettings = self._get_settings()
            if s.any_channel:
                self._deliver(s, event)

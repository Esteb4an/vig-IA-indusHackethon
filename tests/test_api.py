"""API tests. They never start a camera, so no model or GPU is needed."""

import time

import numpy as np
import pytest
from fastapi.testclient import TestClient

from ppe_guard.alerts import build_payload
from ppe_guard.config import AlertSettings
from ppe_guard.server import create_app


@pytest.fixture
def client(tmp_path):
    app = create_app(tmp_path, autostart=False)
    with TestClient(app) as c:
        c.app_state = app.state
        yield c


def _violation(storage, vid="abc123", camera="webcam", missing=("helmet",), ago=60, ended=True):
    now = time.time()
    v = {"id": vid, "worker_key": "t1", "missing": list(missing), "started_at": now - ago,
         "last_seen": now - ago + 5, "ended_at": now - ago + 5 if ended else None}
    storage.open_violation(v, camera, camera.title())
    storage.update_violation(v)
    return v


def test_health_and_index(client):
    assert client.get("/api/health").json()["status"] == "ok"
    r = client.get("/")
    assert r.status_code == 200 and "Vig.IA Industrial" in r.text
    assert client.get("/static/js/main.js").status_code == 200


def test_settings_roundtrip_and_validation(client):
    s = client.get("/api/settings").json()
    assert s["compliance"]["required_ppe"] == {"helmet": True, "vest": True, "mask": False}
    s["compliance"]["violation_delay"] = 4
    s["compliance"]["required_ppe"]["mask"] = True
    r = client.put("/api/settings", json=s)
    assert r.status_code == 200
    assert client.get("/api/settings").json()["compliance"]["violation_delay"] == 4

    s["detection"]["confidence"] = 5  # out of range
    assert client.put("/api/settings", json=s).status_code == 422
    s["detection"]["confidence"] = 0.4
    s["alerts"]["webhook_url"] = "file:///etc/passwd"
    assert client.put("/api/settings", json=s).status_code == 422
    s["alerts"]["webhook_url"] = ""

    s["general"]["site_name"] = "   "  # only spaces is not a name
    assert client.put("/api/settings", json=s).status_code == 422
    s["general"]["site_name"] = "  North Yard  "
    assert client.put("/api/settings", json=s).json()["general"]["site_name"] == "North Yard"


def test_settings_persist_to_disk(tmp_path):
    with TestClient(create_app(tmp_path, autostart=False)) as c:
        s = c.get("/api/settings").json()
        s["compliance"]["clear_after"] = 9
        c.put("/api/settings", json=s)
    with TestClient(create_app(tmp_path, autostart=False)) as c:
        assert c.get("/api/settings").json()["compliance"]["clear_after"] == 9


def test_camera_crud(client):
    assert [c["id"] for c in client.get("/api/cameras").json()] == ["webcam"]
    r = client.post("/api/cameras", json={"id": "gate-1", "name": "Gate", "source": "rtsp://x/y"})
    assert r.status_code == 201 and r.json()["status"] == "stopped"
    assert client.post("/api/cameras", json={"id": "gate-1", "name": "G", "source": "0"}).status_code == 409
    assert client.post("/api/cameras", json={"id": "Bad Id!", "name": "G", "source": "0"}).status_code == 422
    r = client.put("/api/cameras/gate-1", json={"id": "gate-1", "name": "Gate 1", "source": "rtsp://x/y"})
    assert r.json()["name"] == "Gate 1"
    assert client.delete("/api/cameras/gate-1").status_code == 204
    assert client.get("/api/cameras/gate-1/frame.jpg").status_code == 404


def test_violations_list_filter_sort_and_csv(client):
    st = client.app_state.storage
    _violation(st, "v1", "webcam", ("helmet",), ago=100)
    _violation(st, "v2", "gate", ("vest", "helmet"), ago=50)
    _violation(st, "v3", "gate", ("vest",), ago=10, ended=False)

    data = client.get("/api/violations").json()
    assert data["total"] == 3 and [v["id"] for v in data["items"]] == ["v3", "v2", "v1"]
    assert client.get("/api/violations?item=vest").json()["total"] == 2
    assert client.get("/api/violations?camera_id=webcam").json()["total"] == 1
    assert client.get("/api/violations?ongoing=true").json()["items"][0]["id"] == "v3"
    assert client.get("/api/violations?sort=started_at&order=asc").json()["items"][0]["id"] == "v1"
    # sort is whitelisted: SQL can't be injected through it
    assert client.get("/api/violations?sort=id;DROP TABLE violations").status_code == 422

    csv = client.get("/api/violations/export.csv")
    assert csv.status_code == 200 and csv.headers["content-type"].startswith("text/csv")
    assert csv.text.count("\n") == 4 and "vest|helmet" in csv.text

    stats = client.get("/api/stats").json()
    assert stats["ongoing"] == 1 and stats["total"] == 3
    assert stats["last_24h_by_item"] == {"helmet": 2, "vest": 2}


def test_violation_detail_ack_delete_and_snapshots(client):
    st = client.app_state.storage
    _violation(st, "v9")
    fname = st.add_snapshot("v9", np.zeros((40, 60, 3), dtype=np.uint8))
    v = client.get("/api/violations/v9").json()
    assert v["snapshots"][0]["filename"] == fname
    assert client.get(f"/snapshots/{fname}").headers["content-type"] == "image/jpeg"

    r = client.post("/api/violations/v9/ack", json={"acknowledged": True, "note": "toolbox talk given"})
    assert r.json()["acknowledged"] and r.json()["note"] == "toolbox talk given"
    assert client.get("/api/stats").json()["unacknowledged"] == 0

    assert client.delete("/api/violations/v9").status_code == 204
    assert client.get("/api/violations/v9").status_code == 404
    assert client.get(f"/snapshots/{fname}").status_code == 404
    assert not (st.snapshot_dir / fname).exists()


@pytest.mark.parametrize("name", ["../settings.json", "..%2Fsettings.json", "..\\settings.json"])
def test_snapshot_path_traversal_blocked(client, name):
    assert client.get(f"/snapshots/{name}").status_code == 404


def test_open_violations_are_closed_on_restart(tmp_path):
    with TestClient(create_app(tmp_path, autostart=False)) as c:
        _violation(c.app.state.storage, "live", ended=False)
    with TestClient(create_app(tmp_path, autostart=False)) as c:
        v = c.get("/api/violations/live").json()
        assert not v["ongoing"] and v["ended_at"] == v["last_seen"]


def test_alert_payload_formats():
    ev = {"id": "x1", "camera_id": "c", "camera_name": "North gate", "worker_key": "t3",
          "missing": ["helmet", "vest"], "started_at": 1_700_000_000, "last_seen": 0, "ended_at": None}
    slack = build_payload(AlertSettings(webhook_url="https://h/x", format="slack",
                                        public_url="https://ppe.example.com/"), ev)
    assert "North gate" in slack["text"] and "Falta: casco, chaleco." in slack["text"]
    assert "https://ppe.example.com/#/violations/x1" in slack["text"]
    assert "content" in build_payload(AlertSettings(format="discord"), ev)
    generic = build_payload(AlertSettings(), ev)
    assert generic["type"] == "ppe_violation" and generic["missing"] == ["helmet", "vest"]


def test_test_alert_requires_webhook(client):
    assert client.post("/api/alerts/test").status_code == 400


def test_telegram_settings_and_message(monkeypatch):
    import pytest
    from pydantic import ValidationError

    from ppe_guard import alerts

    with pytest.raises(ValidationError):
        AlertSettings(telegram_bot_token="not-a-token")
    with pytest.raises(ValidationError):
        AlertSettings(telegram_chat_id="my chat")
    s = AlertSettings(telegram_bot_token="123456789:" + "A" * 35, telegram_chat_id="-1001234567890")
    assert s.telegram_enabled and s.any_channel and not AlertSettings().any_channel

    sent = []
    monkeypatch.setattr(alerts, "telegram_call", lambda token, method, payload=None, timeout=10.0: sent.append((method, payload)) or {})
    d = alerts.AlertDispatcher(lambda: s, lambda: "Plant 1")
    assert d.send_test() == {"telegram": 200}
    method, payload = sent[0]
    assert method == "sendMessage" and payload["chat_id"] == "-1001234567890"
    text = payload["text"]
    assert text.startswith("🧪 MENSAJE DE PRUEBA")
    assert "🏢 Sitio: Plant 1" in text and any(f"📍 Área: Almacén {n}\n" in text for n in range(1, 7)) and "📷 Cámara: Cámara de prueba" in text
    assert "❌ Casco: NO lo lleva" in text and "✅ Chaleco: lo lleva" in text
    assert "2 personas, 1 con infracción" in text
    ev = {"id": "e1", "kind": "audio", "camera_name": "Mic: Hall", "missing": ["Scream"], "started_at": 1_700_000_000}
    audio = alerts.message_text(s, ev)
    assert audio.startswith("🚨 ALERTA DE EMERGENCIA") and "🔊 Detectado: Scream" in audio
    d.close()


def test_telegram_discover_lists_chats(monkeypatch):
    from ppe_guard import alerts

    calls = []

    def fake(token, method, payload=None, timeout=10.0):
        calls.append(method)
        if method == "getMe":
            return {"username": "vigia_bot", "first_name": "Vig.IA"}
        if method == "getWebhookInfo":
            return {"url": "https://otro-programa.example/hook"}
        if method == "deleteWebhook":
            return True
        return [{"message": {"chat": {"id": 42, "type": "private", "first_name": "Ana"}}},
                {"message": {"chat": {"id": -100, "type": "group", "title": "Turno noche"}}},
                {"message": {"chat": {"id": 42, "type": "private", "first_name": "Ana"}}}]
    monkeypatch.setattr(alerts, "telegram_call", fake)
    r = alerts.telegram_discover("t")
    assert r["bot"]["username"] == "vigia_bot"
    assert "deleteWebhook" in calls  # a webhook from another program is removed
    assert r["chats"] == [{"id": "42", "name": "Ana", "type": "private"},
                          {"id": "-100", "name": "Turno noche", "type": "group"}]


def test_telegram_discover_endpoint_needs_token(client):
    assert client.post("/api/alerts/telegram/discover", json={}).status_code == 400


def test_report_to_telegram(client, monkeypatch):
    from ppe_guard import alerts

    # Not configured yet: a clear 400, nothing sent.
    assert client.post("/api/report/telegram").status_code == 400

    s = client.get("/api/settings").json()
    s["alerts"].update(telegram_bot_token="123456789:" + "A" * 35, telegram_chat_id="42")
    s["general"]["site_name"] = "Planta 1"
    assert client.put("/api/settings", json=s).status_code == 200
    sent = []
    monkeypatch.setattr(alerts, "telegram_call",
                        lambda token, method, payload=None, timeout=10.0: sent.append((method, payload)) or {})
    r = client.post("/api/report/telegram?days=7")
    assert r.status_code == 200, r.text
    method, payload = sent[0]
    assert method == "sendMessage" and payload["chat_id"] == "42"
    assert "Reporte de cumplimiento EPP — Planta 1" in payload["text"]
    assert "Violaciones: 0" in payload["text"] and "7 días" in payload["text"]


def test_violation_alert_sends_photo(monkeypatch):
    from ppe_guard import alerts

    s = AlertSettings(telegram_bot_token="123456789:" + "A" * 35, telegram_chat_id="42", cooldown=0)
    photos, texts = [], []
    monkeypatch.setattr(alerts, "telegram_send_photo", lambda st, cap, jpeg: photos.append((cap, jpeg)) or 200)
    monkeypatch.setattr(alerts, "telegram_send", lambda st, text: texts.append(text) or 200)
    d = alerts.AlertDispatcher(lambda: s, lambda: "Planta 1")
    ev = {"id": "v1", "kind": "ppe", "camera_id": "cam", "camera_name": "Entrada",
          "missing": ["helmet"], "started_at": 1_700_000_000}
    assert d._deliver(s, ev, photo=b"JPEGDATA") == {"telegram": 200}
    assert photos[0][1] == b"JPEGDATA" and "❌ Casco: NO lo lleva" in photos[0][0] and not texts

    # If the photo upload fails, the notice still goes out as text.
    def boom(*a):
        raise alerts.TelegramError("Telegram sendPhoto: Bad Request")
    monkeypatch.setattr(alerts, "telegram_send_photo", boom)
    assert d._deliver(s, ev, photo=b"x") == {"telegram": 200} and texts
    d.close()


def test_alert_details_from_camera_workers():
    from ppe_guard.alerts import message_text
    from ppe_guard.camera import CameraWorker
    from ppe_guard.compliance import ItemStatus, PPEItem, WorkerState, WorkerView

    w = lambda key, state, synthetic=False, items=None: WorkerView(  # noqa: E731
        key=key, box=(0, 0, 1, 1), state=state, items=items or {}, missing=[], violation_id=None,
        synthetic=synthetic, required=[PPEItem.HELMET, PPEItem.VEST, PPEItem.MASK])
    workers = [w("t3", WorkerState.VIOLATION, items={PPEItem.HELMET: ItemStatus.MISSING,
                                                     PPEItem.VEST: ItemStatus.WORN,
                                                     PPEItem.MASK: ItemStatus.UNKNOWN}),
               ]
    workers[0].zones = ["Zona de carga"]
    workers += [
               w("t4", WorkerState.COMPLIANT), w("u1", WorkerState.UNKNOWN, synthetic=True)]
    rec = {"id": "v9", "kind": "ppe", "camera_id": "c", "camera_name": "Patio", "worker_key": "t3",
           "missing": ["helmet"], "started_at": 1_700_000_000}
    out = CameraWorker._alert_details(rec, workers)
    assert out["people_in_view"] == 2 and out["people_violating"] == 1 and "items" not in rec
    text = message_text(AlertSettings(), out, "Planta 1")
    assert "📍 Área: Zona de carga" in text and "Trabajador" not in text and "❌ Casco: NO lo lleva" in text
    assert "✅ Chaleco: lo lleva" in text and "❔ Mascarilla: no se ve bien en cámara" in text
    # No zones drawn on the camera: a random demo area, Almacén 1-6.
    workers[0].zones = []
    seen = {message_text(AlertSettings(), CameraWorker._alert_details(rec, workers)).split("📍 Área: ")[1]
            .split("\n")[0] for _ in range(200)}
    assert seen == {f"Almacén {n}" for n in range(1, 7)}

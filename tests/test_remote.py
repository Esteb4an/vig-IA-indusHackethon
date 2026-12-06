"""Phones and laptops joining as cameras from /conectar."""

import cv2
import numpy as np
from fastapi.testclient import TestClient

from ppe_guard.remote import PushCapture, ensure_certificate, hub, pairing_key
from ppe_guard.server import create_app


def _jpeg(color=(0, 128, 255)) -> bytes:
    img = np.zeros((48, 64, 3), np.uint8)
    img[:] = color
    return cv2.imencode(".jpg", img)[1].tobytes()


def test_devices_join_in_order_and_keep_their_number(tmp_path, monkeypatch):
    from ppe_guard.camera import CameraWorker

    monkeypatch.setattr(CameraWorker, "start", lambda self: None)  # no model in tests
    with TestClient(create_app(tmp_path, autostart=False, password="secreto123")) as c:
        key = pairing_key(tmp_path)
        # The page needs no login; the API needs the key from the QR.
        assert c.get("/conectar").status_code == 200
        assert c.post("/api/remote/register", json={}).status_code == 403
        assert c.post("/api/remote/register?k=wrong", json={}).status_code == 403

        a = c.post(f"/api/remote/register?k={key}", json={}).json()
        b = c.post(f"/api/remote/register?k={key}", json={}).json()
        assert (a["name"], b["name"]) == ("Cámara 1", "Cámara 2")
        again = c.post(f"/api/remote/register?k={key}", json={"camera_id": a["camera_id"]}).json()
        assert again == a  # reconnecting keeps "Cámara 1"

        r = c.post(f"/api/remote/{a['camera_id']}/frame?k={key}", content=_jpeg(),
                   headers={"Content-Type": "image/jpeg"})
        assert r.status_code == 200 and r.json()["name"] == "Cámara 1"
        assert hub.latest(a["camera_id"]) is not None
        assert c.post(f"/api/remote/{a['camera_id']}/frame?k={key}", content=b"nope").status_code == 400
        assert c.post(f"/api/remote/remote-99/frame?k={key}", content=_jpeg()).status_code == 404

        # The admin link (QR) needs a login.
        assert c.get("/api/cameras-remote/link").status_code == 401
        c.post("/api/auth/login", json={"password": "secreto123"})
        link = c.get("/api/cameras-remote/link").json()
        assert link["qr_svg"].lstrip().startswith("<svg") or not link["urls"]
        assert all(u.endswith(f"/conectar?k={key}") for u in link["urls"])
        assert [x["name"] for x in link["connected"]] == ["Cámara 1", "Cámara 2"]

        # A removed number is given to the next device that joins.
        assert c.delete(f"/api/cameras/{a['camera_id']}").status_code == 204
        assert c.post(f"/api/remote/register?k={key}", json={}).json()["name"] == "Cámara 1"


def test_push_capture_reads_frames_from_the_hub():
    cap = PushCapture("push:test-cam", timeout=0.2)
    assert cap.isOpened() and cap.read() == (False, None)  # nothing sent yet
    hub.push("test-cam", _jpeg())
    ok, frame = cap.read()
    assert ok and frame.shape == (48, 64, 3)
    assert cap.read() == (False, None)  # no new frame: the worker shows "reconnecting"


def test_https_certificate_is_created_once(tmp_path):
    cert, key = ensure_certificate(tmp_path)
    assert cert.read_bytes().startswith(b"-----BEGIN CERTIFICATE-----") and key.exists()
    first = cert.read_bytes()
    ensure_certificate(tmp_path)
    assert cert.read_bytes() == first


def test_qr_points_to_https_port_when_dashboard_is_http(tmp_path):
    app = create_app(tmp_path, autostart=False)
    app.state.https_port = 8443  # what `serve --https` sets; the dashboard itself stays on http
    with TestClient(app) as c:
        link = c.get("/api/cameras-remote/link").json()
        assert link["https"] is True
        assert all(u.startswith("https://") and ":8443/conectar?k=" in u for u in link["urls"])


def test_device_receives_its_own_violations_for_voice_alerts(tmp_path, monkeypatch):
    from ppe_guard.camera import CameraWorker
    from ppe_guard.remote import alert_box

    monkeypatch.setattr(CameraWorker, "start", lambda self: None)
    with TestClient(create_app(tmp_path, autostart=False)) as c:
        key = pairing_key(tmp_path)
        alert_box.add("remote-1", "ppe", ["vest"])  # old: before the device connected
        me = c.post(f"/api/remote/register?k={key}", json={}).json()
        other = c.post(f"/api/remote/register?k={key}", json={}).json()
        seq = me["alert_seq"]

        def frame(cam, after):
            return c.post(f"/api/remote/{cam}/frame?k={key}&a={after}", content=_jpeg(),
                          headers={"Content-Type": "image/jpeg"}).json()["alerts"]

        assert frame(me["camera_id"], seq) == []  # nothing new since it joined
        alert_box.add(me["camera_id"], "ppe", ["helmet"])
        got = frame(me["camera_id"], seq)
        assert [(a["kind"], a["missing"]) for a in got] == [("ppe", ["helmet"])]
        assert frame(me["camera_id"], got[-1]["seq"]) == []  # each alert is delivered once
        assert frame(other["camera_id"], other["alert_seq"]) == []  # only to its own camera


def test_area_on_join_and_voice_alerts_shared_by_area(tmp_path, monkeypatch):
    from ppe_guard.alerts import message_text
    from ppe_guard.camera import CameraWorker
    from ppe_guard.config import AlertSettings

    monkeypatch.setattr(CameraWorker, "start", lambda self: None)
    app = create_app(tmp_path, autostart=False)
    with TestClient(app) as c:
        key = pairing_key(tmp_path)
        assert "Almacén 1" in c.get(f"/api/remote/areas?k={key}").json()["areas"]
        cam1 = c.post(f"/api/remote/register?k={key}", json={"area": "Almacén 1"}).json()
        cam2 = c.post(f"/api/remote/register?k={key}", json={"area": "Almacén 1"}).json()
        cam3 = c.post(f"/api/remote/register?k={key}", json={"area": "Almacén 2"}).json()
        cam4 = c.post(f"/api/remote/register?k={key}", json={}).json()
        assert (cam1["area"], cam3["area"], cam4["area"]) == ("Almacén 1", "Almacén 2", None)

        workers = app.state.cameras
        # A violation on Cámara 1 is announced by every device in Almacén 1, and only there.
        assert sorted(workers.get(cam1["camera_id"])._voice_targets()) == sorted([cam1["camera_id"], cam2["camera_id"]])
        assert workers.get(cam3["camera_id"])._voice_targets() == [cam3["camera_id"]]
        assert workers.get(cam4["camera_id"])._voice_targets() == [cam4["camera_id"]]  # no area: itself

        # Moving a device to another location updates it (same number).
        moved = c.post(f"/api/remote/register?k={key}", json={"camera_id": cam2["camera_id"], "area": "Almacén 2"}).json()
        assert moved["name"] == cam2["name"] and moved["area"] == "Almacén 2"
        assert workers.get(cam1["camera_id"])._voice_targets() == [cam1["camera_id"]]

        # Telegram names the camera's area instead of a random one.
        ev = {"id": "v1", "kind": "ppe", "camera_name": "Cámara 1", "missing": ["helmet"],
              "started_at": 1_700_000_000, "area": "Almacén 1"}
        assert "📍 Área: Almacén 1\n" in message_text(AlertSettings(), ev)
        ev["areas"] = ["Zona de carga"]
        assert "📍 Área: Almacén 1 · Zona de carga\n" in message_text(AlertSettings(), ev)


def test_pairing_key_is_stable_and_replaces_a_short_one(tmp_path):
    from ppe_guard.remote import pairing_key

    secret = tmp_path / "remote_key.txt"
    secret.write_text("too-short", encoding="utf-8")
    key = pairing_key(tmp_path)
    assert len(key) >= 16 and key != "too-short"
    assert pairing_key(tmp_path) == key


def test_alert_box_forgets_old_alerts():
    from ppe_guard.remote import AlertBox

    box = AlertBox()
    box.add("remote-1", "ppe", ["helmet"], camera="Cámara 1")
    assert box.since("remote-1", 0)[0]["missing"] == ["helmet"]
    box._items["remote-1"][0]["t"] -= AlertBox.KEEP_SECONDS + 1
    assert box.since("remote-1", 0) == []


def test_certificate_regenerates_when_the_address_changes(tmp_path, monkeypatch):
    monkeypatch.setattr("ppe_guard.remote.lan_ips", lambda: ["10.0.0.8"])
    cert, key = ensure_certificate(tmp_path)
    first = cert.read_bytes()
    monkeypatch.setattr("ppe_guard.remote.lan_ips", lambda: ["10.9.9.9"])
    again, _ = ensure_certificate(tmp_path)
    assert again == cert and key.exists() and cert.read_bytes() != first


def test_connect_page_serves_the_voice_alerts(tmp_path):
    with TestClient(create_app(tmp_path, autostart=False)) as c:
        html = c.get("/conectar").text
        assert "Conectar esta cámara" in html and "AudioContext" in html and "Probar sonido" in html
        for name in ("sin_casco.mp3", "sin_chaleco.mp3", "sin_barbijo.mp3", "sin_epp_completo.mp3"):
            r = c.get(f"/static/sounds/{name}")
            assert r.status_code == 200 and r.headers["content-type"].startswith("audio/") and len(r.content) > 1000


def test_phone_stream_opens_a_violation_and_the_area_hears_it(tmp_path, fake_detector):
    """Frames from a phone run the real camera worker and come back as a voice alert."""
    import time

    app = create_app(tmp_path, autostart=False)
    with TestClient(app) as c:
        key = pairing_key(tmp_path)
        settings = c.get("/api/settings").json()
        settings["compliance"].update(violation_delay=0.3, clear_after=0.4, lost_timeout=1)
        assert c.put("/api/settings", json=settings).status_code == 200
        heard = c.post(f"/api/remote/register?k={key}", json={"area": "Taller"}).json()
        sender = c.post(f"/api/remote/register?k={key}", json={"area": "Taller"}).json()
        bright = _jpeg((255, 255, 255))
        alerts, seq = [], sender["alert_seq"]
        deadline = time.time() + 12
        while time.time() < deadline and not alerts:
            body = c.post(
                f"/api/remote/{sender['camera_id']}/frame?k={key}&a={seq}",
                content=bright, headers={"Content-Type": "image/jpeg"},
            ).json()
            alerts = body["alerts"]
            time.sleep(0.05)
        assert alerts, "the phone never received the voice alert"
        assert alerts[0]["missing"] == ["helmet"] and alerts[0]["area"] == "Taller"
        shared = c.post(
            f"/api/remote/{heard['camera_id']}/frame?k={key}&a={heard['alert_seq']}",
            content=_jpeg((0, 0, 0)), headers={"Content-Type": "image/jpeg"},
        ).json()["alerts"]
        assert any(a["missing"] == ["helmet"] and a["camera"] == sender["name"] for a in shared)
        items = c.get("/api/violations").json()["items"]
        assert any(v["camera_id"] == sender["camera_id"] and v["missing"] == ["helmet"] for v in items)
        c.post(f"/api/cameras/{sender['camera_id']}/stop")
        c.post(f"/api/cameras/{heard['camera_id']}/stop")


def test_public_base_url_for_hosted_servers(monkeypatch):
    from ppe_guard.remote import public_base_url

    monkeypatch.delenv("PPE_GUARD_PUBLIC_URL", raising=False)
    monkeypatch.delenv("RENDER_EXTERNAL_URL", raising=False)
    assert public_base_url() is None  # on a LAN the QR uses the computer's IP
    assert public_base_url("http://localhost:8001") is None  # a phone can't reach localhost
    monkeypatch.setenv("RENDER_EXTERNAL_URL", "https://vigia-industrial.onrender.com/")
    assert public_base_url() == "https://vigia-industrial.onrender.com"
    assert public_base_url("https://panel.example.com") == "https://panel.example.com"  # Settings win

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

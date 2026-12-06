"""Unit tests for small pure helpers: sources, frames, file kinds and alert text."""

import numpy as np

from ppe_guard.alerts import AlertDispatcher, AlertSettings, message_text
from ppe_guard.analysis import kind_of
from ppe_guard.camera import is_file_source, parse_source
from ppe_guard.video import fit_width


def test_parse_source_distinguishes_a_webcam_from_a_url():
    assert parse_source(" 0 ") == 0
    assert parse_source("2") == 2
    assert parse_source("rtsp://cam/stream") == "rtsp://cam/stream"
    assert parse_source(" push:remote-1 ") == "push:remote-1"
    assert is_file_source("rtsp://cam/stream") is False
    assert is_file_source("missing-file.mp4") is False


def test_fit_width_keeps_even_dimensions(tmp_path):
    wide = np.zeros((101, 201, 3), np.uint8)
    out = fit_width(wide, 100)
    assert out.shape[1] <= 100 and out.shape[1] % 2 == 0 and out.shape[0] % 2 == 0
    assert fit_width(wide, 400).shape == wide.shape
    assert kind_of(str(tmp_path / "site.JPG")) == "image"
    assert kind_of("clip.mp4") == "video"
    assert kind_of("notes.txt") is None


def test_message_text_for_audio_and_zone():
    audio = {"id": "e1", "kind": "audio", "camera_name": "Mic: Patio", "missing": ["Grito"],
             "started_at": 1_700_000_000}
    text = message_text(AlertSettings(public_url="https://panel.example"), audio, site="Obra")
    assert "ALERTA DE EMERGENCIA" in text and "Mic: Patio" in text and "Grito" in text
    assert text.endswith("https://panel.example/#/emergencies")
    zone = {"id": "z1", "kind": "zone", "camera_name": "Cámara 1", "area": "Almacén 1",
            "zone_name": "Foso", "missing": [], "started_at": 1_700_000_000}
    zone_text = message_text(AlertSettings(), zone)
    assert "zona restringida" in zone_text and "Almacén 1" in zone_text


def test_dispatcher_sends_one_alert_per_cooldown(monkeypatch):
    sent = []
    monkeypatch.setattr("ppe_guard.alerts.post_json", lambda url, payload, timeout=10.0: sent.append(payload) or 200)
    settings = AlertSettings(webhook_url="https://hooks.example/ppe", cooldown=60)
    dispatcher = AlertDispatcher(lambda: settings)
    event = {"id": "v1", "kind": "ppe", "camera_id": "gate", "camera_name": "Gate",
             "missing": ["helmet"], "started_at": 1_700_000_000}
    try:
        assert dispatcher.notify(event) is True
        assert dispatcher.notify(event) is False
        dispatcher.close()
        dispatcher._thread.join(3)
    finally:
        if dispatcher._thread.is_alive():
            dispatcher.close()
            dispatcher._thread.join(3)
    assert len(sent) == 1 and sent[0]["camera_id"] == "gate"

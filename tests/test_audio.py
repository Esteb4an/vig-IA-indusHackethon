"""Audio alerts without a microphone or TensorFlow.

Unit tests feed chunks straight into the worker. The integration test checks that a loud
event is stored, clipped and acknowledged through the emergencies API.
"""

import time
import wave

import numpy as np
from fastapi.testclient import TestClient

from ppe_guard.audio import AudioClipRecorder, AudioConfig, AudioWorker
from ppe_guard.server import create_app


class _Alerts:
    def notify(self, event, photo=None):
        return False


def _worker(tmp_path, **cfg):
    base = dict(device_id=3, device_name="Test mic", volume_threshold=0.25,
                confirm_seconds=0.0, cooldown=30.0, use_yamnet=False)
    base.update(cfg)
    return AudioWorker(AudioConfig(**base), _Alerts(), lambda _m: None, clip_dir=tmp_path)


def test_clip_recorder_keeps_preroll_and_writes_wav(tmp_path):
    saved = []
    rec = AudioClipRecorder(tmp_path, sample_rate=16_000, pre_seconds=0.1, post_seconds=0.1)
    rec.set_callback(lambda event_id, name: saved.append((event_id, name)))
    chunk = np.full(1600, 0.2, np.float32)  # 0.1 s
    for _ in range(4):
        rec.push(chunk)
    rec.trigger({"id": "boom"})
    rec.push(chunk)  # fills the post-roll and writes the file
    for _ in range(50):
        if saved:
            break
        time.sleep(0.02)
    assert saved == [("boom", "boom.wav")]
    with wave.open(str(tmp_path / "boom.wav")) as wf:
        assert wf.getnchannels() == 1 and wf.getframerate() == 16_000
        assert wf.getnframes() >= 3200  # pre-roll plus the post-roll


def test_loud_sound_needs_confirmation_and_then_cools_down(tmp_path):
    worker = _worker(tmp_path)
    loud = np.full(800, 0.8, np.float32)
    quiet = np.zeros(800, np.float32)
    worker._process(loud)
    worker._process(quiet)  # the spike did not last
    worker._process(loud)
    assert len(worker.events) == 0
    worker._process(loud)
    worker._process(loud)
    assert [e.kind for e in worker.events] == ["loud"]
    worker._process(loud)
    worker._process(loud)
    assert len(worker.events) == 1  # still inside the cooldown


def test_yamnet_upgrades_a_loud_event_to_a_scream(tmp_path):
    worker = _worker(tmp_path)
    loud = np.full(800, 0.8, np.float32)

    class Yamnet:
        def predict(self, window):
            return [(21, 0.91)]

    worker._yamnet = Yamnet()
    worker._process(loud)
    worker._process(loud)
    assert worker.events[0].kind == "loud"
    worker._run_yamnet(np.zeros(8, np.float32), 0.8, time.time())
    assert worker.events[0].kind == "scream"
    assert worker.events[0].label == "Grito"


def test_loud_event_is_listed_clipped_and_acknowledged(tmp_path):
    published = []
    app = create_app(tmp_path / "data", autostart=False)
    with TestClient(app) as c:
        storage = app.state.ctx.storage
        worker = AudioWorker(
            AudioConfig(device_id=4, device_name="Patio", volume_threshold=0.2,
                        confirm_seconds=0.0, cooldown=30.0),
            app.state.ctx.alerts, published.append, storage=storage,
            clip_dir=storage.audio_clip_dir,
        )
        loud = np.full(1600, 0.6, np.float32)
        worker._process(loud)
        worker._process(loud)  # confirmed: one emergency, clip starts
        for _ in range(20):  # two seconds of audio after the event, so the clip is written
            worker._process(loud)
        assert any(m["type"] == "audio_event" for m in published)
        found = None
        for _ in range(50):
            data = c.get("/api/emergencies").json()
            if data["total"] == 1 and data["items"][0].get("clip"):
                found = data["items"][0]
                break
            time.sleep(0.02)
        assert found and found["kind"] == "loud" and found["device_name"] == "Patio"
        clip = c.get(f"/api/emergencies/{found['id']}/clip")
        assert clip.status_code == 200 and clip.content[:4] == b"RIFF"
        assert c.get("/api/emergencies/stats").json()["unacknowledged"] == 1
        assert c.post(f"/api/emergencies/{found['id']}/acknowledge").json() == {"ok": True}
        assert c.get("/api/emergencies?acknowledged=true").json()["total"] == 1
        assert c.get("/api/emergencies/nope/clip").status_code == 404
        assert c.delete(f"/api/emergencies/{found['id']}").status_code == 204
        assert c.get("/api/emergencies").json()["total"] == 0

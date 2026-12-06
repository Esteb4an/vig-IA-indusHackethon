"""Audio monitoring: detects screams and explosions from a microphone in real time.

Uses sounddevice for capture and a two-stage classifier:
  1. Volume threshold  — instant trigger for very loud events (explosions, impacts).
  2. YAMNet (optional) — Google's audio classifier for semantic events (screams, alarms).
     Loaded only if tensorflow is installed; the system works without it.

One AudioWorker per microphone device. Publishes events through the same
Broadcaster and AlertDispatcher used by cameras, so Telegram/Slack alerts
work out of the box.
"""

from __future__ import annotations

import threading
import time
import uuid
from collections import deque
from dataclasses import dataclass, field
from typing import Callable

import numpy as np

# Audio constants
SAMPLE_RATE = 16_000          # Hz — required by YAMNet; fine for voice/explosion too
CHUNK_SECONDS = 0.5           # process audio in 0.5 s chunks
CHUNK_SAMPLES = int(SAMPLE_RATE * CHUNK_SECONDS)
YAMNET_WINDOW = 0.975         # YAMNet expects ~15 600 samples (0.975 s) per inference
YAMNET_SAMPLES = int(SAMPLE_RATE * YAMNET_WINDOW)

# Volume threshold: RMS above this is treated as a loud event (0-1 scale, float32 audio)
DEFAULT_VOLUME_THRESHOLD = 0.25   # roughly shouting / sharp impact in a room
# How many seconds above threshold before an event is raised (avoids single-spike triggers)
DEFAULT_CONFIRM_SECONDS = 0.3

# YAMNet class indices for events we care about.
# Full list: https://github.com/tensorflow/models/blob/master/research/audioset/yamnet/yamnet_class_map.csv
_SCREAM_CLASSES = {
    21,   # Screaming
    22,   # Child screaming
    23,   # Shouting
    24,   # Yell
    73,   # Crying / sobbing
}
_EXPLOSION_CLASSES = {
    429,  # Explosion
    430,  # Blast
    431,  # Gunshot / gunfire
    432,  # Fireworks
    433,  # Cap gun
    396,  # Boom
}
ALERT_CLASSES = _SCREAM_CLASSES | _EXPLOSION_CLASSES
YAMNET_CONFIDENCE = 0.40      # minimum score to count as a detection


# ---------------------------------------------------------------------------
# Event data
# ---------------------------------------------------------------------------

@dataclass
class AudioEvent:
    id: str
    device_id: int
    device_name: str
    kind: str          # "scream" | "explosion" | "loud"
    label: str         # human-readable description
    confidence: float  # 0-1; 1.0 for volume-only events
    rms: float
    started_at: float
    ended_at: float | None = None

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "device_id": self.device_id,
            "device_name": self.device_name,
            "kind": self.kind,
            "label": self.label,
            "confidence": round(self.confidence, 3),
            "rms": round(self.rms, 4),
            "started_at": self.started_at,
            "ended_at": self.ended_at,
        }


# ---------------------------------------------------------------------------
# YAMNet wrapper (optional)
# ---------------------------------------------------------------------------

class _YAMNet:
    """Thin wrapper around the TensorFlow Hub YAMNet model."""

    def __init__(self) -> None:
        import tensorflow as tf
        import tensorflow_hub as hub
        self._model = hub.load("https://tfhub.dev/google/yamnet/1")
        self._tf = tf

    def predict(self, waveform: np.ndarray) -> list[tuple[int, float]]:
        """Return list of (class_index, score) sorted by score descending."""
        waveform = waveform.astype(np.float32)
        if len(waveform) < YAMNET_SAMPLES:
            waveform = np.pad(waveform, (0, YAMNET_SAMPLES - len(waveform)))
        else:
            waveform = waveform[:YAMNET_SAMPLES]
        scores, _, _ = self._model(waveform)
        mean_scores = self._tf.reduce_mean(scores, axis=0).numpy()
        indexed = sorted(enumerate(mean_scores.tolist()), key=lambda x: x[1], reverse=True)
        return indexed[:10]


def _try_load_yamnet() -> _YAMNet | None:
    try:
        m = _YAMNet()
        print("[ppe-guard audio] YAMNet loaded — semantic detection active")
        return m
    except Exception as e:
        print(f"[ppe-guard audio] YAMNet not available ({e}), using volume-only detection")
        return None


# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------

@dataclass
class AudioConfig:
    device_id: int = 0
    device_name: str = "default"
    enabled: bool = True
    volume_threshold: float = DEFAULT_VOLUME_THRESHOLD
    confirm_seconds: float = DEFAULT_CONFIRM_SECONDS
    use_yamnet: bool = False   # set True only if tensorflow + tensorflow_hub are installed
    cooldown: float = 10.0     # seconds between alerts for the same device


# ---------------------------------------------------------------------------
# Worker
# ---------------------------------------------------------------------------

Publish = Callable[[dict], None]


class AudioWorker:
    """Captures audio from one device and raises events when screams or explosions occur."""

    def __init__(
        self,
        cfg: AudioConfig,
        alerts,
        publish: Publish,
        storage=None,
        clip_dir: Path | None = None,
    ) -> None:
        self.cfg = cfg
        self._alerts = alerts
        self._publish = publish
        self._storage = storage

        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

        self.status = "stopped"
        self.error: str | None = None
        self.rms = 0.0
        self.events: deque[AudioEvent] = deque(maxlen=200)
        self._last_alert = 0.0

        self._yamnet: _YAMNet | None = None
        self._yamnet_buffer = np.zeros(0, dtype=np.float32)

        self._above_since: float | None = None
        self._last_loud_event_id: str | None = None   # id del último evento loud, para que YAMNet lo reemplace

        # Audio clip recorder
        self._clip_recorder: AudioClipRecorder | None = None
        if clip_dir is not None:
            self._clip_recorder = AudioClipRecorder(clip_dir)
            self._clip_recorder.set_callback(self._on_clip_saved)

    def _on_clip_saved(self, emergency_id: str, filename: str) -> None:
        if self._storage is not None:
            try:
                self._storage.set_emergency_clip(emergency_id, filename)
            except Exception as e:
                print(f"[ppe-guard audio] could not update clip in db: {e}")
        self._publish({"type": "audio_clip", "emergency_id": emergency_id, "clip": filename})

    # ---- control ----------------------------------------------------------------

    @property
    def running(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def start(self) -> None:
        if self.running:
            return
        self._stop.clear()
        self.error = None
        self.status = "starting"
        self._thread = threading.Thread(
            target=self._run, name=f"audio-{self.cfg.device_id}", daemon=True
        )
        self._thread.start()

    def stop(self, timeout: float = 3.0) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout)
        self._thread = None
        self.status = "stopped"

    def info(self) -> dict:
        return {
            "device_id": self.cfg.device_id,
            "device_name": self.cfg.device_name,
            "enabled": self.cfg.enabled,
            "status": self.status,
            "error": self.error,
            "rms": round(self.rms, 4),
            "volume_threshold": self.cfg.volume_threshold,
            "use_yamnet": self.cfg.use_yamnet,
        }

    def recent_events(self, limit: int = 50) -> list[dict]:
        return [e.to_dict() for e in list(self.events)[-limit:]]

    # ---- internal ---------------------------------------------------------------

    def _run(self) -> None:
        try:
            import sounddevice as sd
        except ImportError:
            self.status = "error"
            self.error = "sounddevice not installed — run: pip install sounddevice"
            print(f"[ppe-guard audio] {self.error}")
            return

        if self.cfg.use_yamnet:
            self._yamnet = _try_load_yamnet()

        self.status = "starting"
        print(f"[ppe-guard audio] iniciando dispositivo {self.cfg.device_id} ({self.cfg.device_name})...")

        try:
            with sd.InputStream(
                device=self.cfg.device_id,
                channels=1,
                samplerate=SAMPLE_RATE,
                dtype="float32",
                blocksize=CHUNK_SAMPLES,
            ) as stream:
                # Flush inicial — descarta frames vacíos de Windows
                for _ in range(6):
                    if self._stop.is_set():
                        return
                    stream.read(CHUNK_SAMPLES)

                # Marcar como running y notificar al frontend
                self.status = "running"
                self._publish({"type": "audio_status", "device_id": self.cfg.device_id, "status": "running"})
                print(f"[ppe-guard audio] listo en dispositivo {self.cfg.device_id} ({self.cfg.device_name})")

                while not self._stop.is_set():
                    chunk, _ = stream.read(CHUNK_SAMPLES)
                    chunk = chunk[:, 0]  # mono
                    self._process(chunk)
        except Exception as e:
            self.status = "error"
            self.error = str(e)
            print(f"[ppe-guard audio] device {self.cfg.device_id} error: {e}")
            return

        self.status = "stopped"

    def _process(self, chunk: np.ndarray) -> None:
        rms = float(np.sqrt(np.mean(chunk ** 2)))
        self.rms = rms

        # Always feed the clip recorder pre-roll
        if self._clip_recorder is not None:
            self._clip_recorder.push(chunk)

        now = time.time()
        loud = rms >= self.cfg.volume_threshold

        # Confirmation window: must be loud for confirm_seconds before triggering
        if loud:
            if self._above_since is None:
                self._above_since = now
            elif now - self._above_since >= self.cfg.confirm_seconds:
                # Confirmed loud event — classify it
                self._above_since = None   # reset so next event needs fresh confirmation
                self._on_loud_event(chunk, rms, now)
        else:
            self._above_since = None

        # Feed YAMNet buffer regardless of volume
        if self._yamnet is not None:
            self._yamnet_buffer = np.concatenate([self._yamnet_buffer, chunk])
            if len(self._yamnet_buffer) >= YAMNET_SAMPLES:
                window = self._yamnet_buffer[:YAMNET_SAMPLES].copy()
                self._yamnet_buffer = self._yamnet_buffer[YAMNET_SAMPLES:]
                # Run YAMNet in a separate thread so it never blocks audio capture
                threading.Thread(
                    target=self._run_yamnet,
                    args=(window, rms, now),
                    daemon=True,
                ).start()

    def _on_loud_event(self, chunk: np.ndarray, rms: float, now: float) -> None:
        """Volume-based trigger. If YAMNet is active, registers a preliminary 'loud'
        event that YAMNet can upgrade to 'scream' or 'explosion' within 2 seconds."""
        event_id = self._raise_event(
            kind="loud",
            label="Ruido fuerte detectado",
            confidence=min(rms / self.cfg.volume_threshold, 1.0),
            rms=rms,
            now=now,
        )
        # If YAMNet is active, remember this event so it can be upgraded
        if self._yamnet is not None and event_id:
            self._last_loud_event_id = event_id

    def _run_yamnet(self, window: np.ndarray, rms: float, now: float) -> None:
        try:
            results = self._yamnet.predict(window)
        except Exception as e:
            print(f"[ppe-guard audio] YAMNet inference error: {e}")
            return

        for class_idx, score in results:
            if score < YAMNET_CONFIDENCE:
                break
            if class_idx in ALERT_CLASSES:
                kind = "scream" if class_idx in _SCREAM_CLASSES else "explosion"
                label_map = {
                    21: "Grito",
                    22: "Grito de niño",
                    23: "Alarido",
                    24: "Llamado de auxilio",
                    73: "Llanto",
                    429: "Explosión",
                    430: "Detonación",
                    431: "Disparo",
                    432: "Fuegos artificiales",
                    433: "Pistola de juguete",
                    396: "Estruendo fuerte",
                }
                label = label_map.get(class_idx, f"Sonido #{class_idx}")

                # If there's a recent 'loud' event within 3 seconds, upgrade it
                prev_id = self._last_loud_event_id
                if prev_id and (now - self._last_alert) < 3.0:
                    self._last_loud_event_id = None
                    self._upgrade_event(prev_id, kind, label, score, now)
                else:
                    self._raise_event(kind=kind, label=label, confidence=score, rms=rms, now=now)
                break

    def _raise_event(
        self, kind: str, label: str, confidence: float, rms: float, now: float
    ) -> str | None:
        """Create and publish a new audio event. Returns the event id, or None if cooldown blocked it."""
        # Cooldown: don't flood with repeated alerts
        if now - self._last_alert < self.cfg.cooldown:
            return None
        self._last_alert = now

        event = AudioEvent(
            id=str(uuid.uuid4()),
            device_id=self.cfg.device_id,
            device_name=self.cfg.device_name,
            kind=kind,
            label=label,
            confidence=confidence,
            rms=rms,
            started_at=now,
        )
        self._save_and_publish(event)
        return event.id

    def _upgrade_event(self, event_id: str, kind: str, label: str,
                       confidence: float, now: float) -> None:
        """YAMNet classified a previous 'loud' event — update it in DB and push via WebSocket."""
        print(f"[ppe-guard audio] UPGRADED {event_id[:8]}… → {kind.upper()} — {label} (conf={confidence:.2f})")

        # Update in memory
        for ev in self.events:
            if ev.id == event_id:
                ev.kind = kind
                ev.label = label
                ev.confidence = confidence
                break

        # Update in database
        if self._storage is not None:
            try:
                with self._storage._lock:
                    self._storage._db.execute(
                        "UPDATE emergencies SET kind=?, label=?, confidence=? WHERE id=?",
                        (kind, label, round(confidence, 3), event_id)
                    )
                    self._storage._db.commit()
            except Exception as e:
                print(f"[ppe-guard audio] could not upgrade emergency: {e}")

        # Push update to dashboard
        self._publish({
            "type": "audio_upgrade",
            "event_id": event_id,
            "kind": kind,
            "label": label,
            "confidence": round(confidence, 3),
        })

    def _save_and_publish(self, event: AudioEvent) -> None:
        self.events.append(event)
        print(
            f"[ppe-guard audio] EVENT {event.kind.upper()} — {event.label} "
            f"(rms={event.rms:.3f}, conf={event.confidence:.2f})"
        )
        self._publish({"type": "audio_event", "event": event.to_dict()})

        if self._storage is not None:
            try:
                self._storage.add_emergency(event.to_dict())
            except Exception as e:
                print(f"[ppe-guard audio] could not save emergency: {e}")

        if self._clip_recorder is not None:
            self._clip_recorder.trigger(event.to_dict())

        alert_record = {
            "id": event.id,
            "kind": "audio",
            "audio_kind": event.kind,
            "camera_id": f"audio-{self.cfg.device_id}",
            "camera_name": f"Mic: {self.cfg.device_name}",
            "worker_key": "audio",
            "missing": [event.label],
            "zone_id": None,
            "zone_name": None,
            "started_at": event.started_at,
            "last_seen": event.started_at,
            "ended_at": None,
        }
        self._alerts.notify(alert_record)


# ---------------------------------------------------------------------------
# Audio clip recorder (pre-roll buffer + post-event capture → WAV file)
# ---------------------------------------------------------------------------

import wave
import struct
from collections import deque as _deque


class AudioClipRecorder:
    """Rolling pre-roll of audio chunks. Records a WAV clip around each event.

    Works the same way as ClipRecorder for video:
    - Keeps the last `pre_seconds` of audio in memory at all times.
    - When an event fires, grabs the pre-roll + records `post_seconds` more.
    - Writes a 16-bit mono WAV file to `out_dir`.
    """

    def __init__(
        self,
        out_dir: Path,
        sample_rate: int = SAMPLE_RATE,
        pre_seconds: float = 3.0,
        post_seconds: float = 2.0,
    ) -> None:
        self.out_dir = out_dir
        self.out_dir.mkdir(parents=True, exist_ok=True)
        self.sample_rate = sample_rate
        self.pre_seconds = pre_seconds
        self.post_seconds = post_seconds

        self._pre: _deque[np.ndarray] = _deque()   # chunks of float32 audio
        self._pre_samples = 0                       # total samples in pre-roll

        self._recording: list[np.ndarray] | None = None
        self._record_until_samples: int = 0
        self._recorded_samples: int = 0
        self._pending_event: dict | None = None
        self._on_saved: Callable[[str, str], None] | None = None
        self._total_samples: int = 0

    def set_callback(self, cb: Callable[[str, str], None]) -> None:
        """Called with (emergency_id, filename) when a clip is saved."""
        self._on_saved = cb

    def push(self, chunk: np.ndarray) -> None:
        """Feed a chunk of float32 audio. Call this for every captured chunk."""
        self._pre.append(chunk.copy())
        self._pre_samples += len(chunk)
        self._total_samples += len(chunk)

        # Trim pre-roll to pre_seconds
        max_pre = int(self.pre_seconds * self.sample_rate)
        while self._pre_samples > max_pre and self._pre:
            dropped = self._pre.popleft()
            self._pre_samples -= len(dropped)

        # If we are recording post-event audio, accumulate
        if self._recording is not None:
            self._recording.append(chunk.copy())
            self._recorded_samples += len(chunk)
            if self._recorded_samples >= self._record_until_samples:
                self._flush()

    def trigger(self, event: dict) -> None:
        """Call when an audio event fires. Starts capturing post-event audio."""
        if self._recording is not None:
            return  # already recording, don't interrupt
        # Copy the pre-roll + start collecting post-event
        self._recording = [c.copy() for c in self._pre]
        self._recorded_samples = 0
        self._record_until_samples = int(self.post_seconds * self.sample_rate)
        self._pending_event = event

    def _flush(self) -> None:
        """Write collected audio to a WAV file."""
        if not self._recording or self._pending_event is None:
            self._recording = None
            return
        event = self._pending_event
        recording = self._recording
        self._recording = None
        self._pending_event = None
        self._recorded_samples = 0

        # Write in a background thread so audio capture is never blocked
        t = threading.Thread(target=self._write, args=(event, recording), daemon=True)
        t.start()

    def _write(self, event: dict, chunks: list[np.ndarray]) -> None:
        try:
            audio = np.concatenate(chunks) if chunks else np.zeros(1, dtype=np.float32)
            # Convert float32 [-1, 1] → int16
            audio_i16 = np.clip(audio * 32767, -32768, 32767).astype(np.int16)
            filename = f"{event['id']}.wav"
            path = self.out_dir / filename
            with wave.open(str(path), "w") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)   # 16-bit
                wf.setframerate(self.sample_rate)
                wf.writeframes(audio_i16.tobytes())
            duration = len(audio_i16) / self.sample_rate
            print(f"[ppe-guard audio] saved clip {filename} ({duration:.1f}s)")
            if self._on_saved:
                self._on_saved(event["id"], filename)
        except Exception as e:
            print(f"[ppe-guard audio] could not write audio clip: {e}")

class AudioManager:
    """Manages all AudioWorker instances."""

    def __init__(self, alerts, publish: Publish, storage=None) -> None:
        self._alerts = alerts
        self._publish = publish
        self._storage = storage
        self._clip_dir = storage.audio_clip_dir if storage is not None else None
        self._workers: dict[int, AudioWorker] = {}
        self._lock = threading.Lock()

    def add(self, cfg: AudioConfig) -> AudioWorker:
        with self._lock:
            if cfg.device_id in self._workers:
                self._workers[cfg.device_id].stop()
            w = AudioWorker(cfg, self._alerts, self._publish, self._storage, self._clip_dir)
            self._workers[cfg.device_id] = w
            return w

    def get(self, device_id: int) -> AudioWorker | None:
        return self._workers.get(device_id)

    def all(self) -> list[AudioWorker]:
        return list(self._workers.values())

    def stop_all(self) -> None:
        for w in self.all():
            w.stop()

    def remove(self, device_id: int) -> None:
        with self._lock:
            w = self._workers.pop(device_id, None)
            if w:
                w.stop()


# ---------------------------------------------------------------------------
# Utility: list available audio input devices
# ---------------------------------------------------------------------------

def list_input_devices() -> list[dict]:
    """Return microphone devices available on this machine."""
    try:
        import sounddevice as sd
        devices = sd.query_devices()
        return [
            {"id": i, "name": d["name"], "channels": d["max_input_channels"],
             "sample_rate": int(d["default_samplerate"])}
            for i, d in enumerate(devices)
            if d["max_input_channels"] > 0
        ]
    except Exception as e:
        return [{"error": str(e)}]

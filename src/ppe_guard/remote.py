"""Remote cameras: phones and laptops on the same network send their camera from a browser page.

The page at ``/conectar`` posts JPEG frames to the server; a camera whose source is ``push:<id>``
reads them through :class:`PushCapture`, which behaves like a ``cv2.VideoCapture``, so the
detection, violations, clips and alerts work exactly as for any other camera.
"""

from __future__ import annotations

import ipaddress
import os
import secrets
import socket
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import cv2
import numpy as np

PUSH_PREFIX = "push:"
MAX_FRAME_BYTES = 3 * 1024 * 1024


def is_push_source(source: str) -> bool:
    return source.strip().startswith(PUSH_PREFIX)


class FrameHub:
    """Latest JPEG frame per remote camera, with a condition to wait for the next one."""

    def __init__(self) -> None:
        self._cond = threading.Condition()
        self._frames: dict[str, tuple[int, bytes, float]] = {}

    def push(self, cam_id: str, jpeg: bytes) -> None:
        with self._cond:
            seq = self._frames.get(cam_id, (0, b"", 0.0))[0] + 1
            self._frames[cam_id] = (seq, jpeg, time.time())
            self._cond.notify_all()

    def wait(self, cam_id: str, after: int, timeout: float) -> tuple[int, bytes] | None:
        deadline = time.monotonic() + timeout
        with self._cond:
            while True:
                cur = self._frames.get(cam_id)
                if cur and cur[0] > after:
                    return cur[0], cur[1]
                left = deadline - time.monotonic()
                if left <= 0:
                    return None
                self._cond.wait(left)

    def latest(self, cam_id: str) -> bytes | None:
        with self._cond:
            cur = self._frames.get(cam_id)
            return cur[1] if cur else None

    def last_seen(self, cam_id: str) -> float | None:
        with self._cond:
            cur = self._frames.get(cam_id)
            return cur[2] if cur else None

    def forget(self, cam_id: str) -> None:
        with self._cond:
            self._frames.pop(cam_id, None)


class AlertBox:
    """Violations opened on each remote camera, so that device can play the voice alert."""

    KEEP_SECONDS = 30.0

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._seq = 0
        self._items: dict[str, list[dict]] = {}

    def add(self, cam_id: str, kind: str, missing: list[str], zone: str | None = None,
            camera: str | None = None, area: str | None = None) -> None:
        """Queue an alert for device ``cam_id``; ``camera``/``area`` say where it was seen."""
        now = time.time()
        with self._lock:
            self._seq += 1
            items = [a for a in self._items.get(cam_id, []) if now - a["t"] < self.KEEP_SECONDS]
            items.append({"seq": self._seq, "kind": kind, "missing": list(missing), "zone": zone,
                          "camera": camera, "area": area, "t": now})
            self._items[cam_id] = items[-20:]

    def since(self, cam_id: str, after: int) -> list[dict]:
        now = time.time()
        with self._lock:
            return [{k: v for k, v in a.items() if k != "t"} for a in self._items.get(cam_id, [])
                    if a["seq"] > after and now - a["t"] < self.KEEP_SECONDS]

    @property
    def seq(self) -> int:
        with self._lock:
            return self._seq


hub = FrameHub()
alert_box = AlertBox()


class PushCapture:
    """The subset of ``cv2.VideoCapture`` the camera worker uses, fed by :data:`hub`."""

    def __init__(self, source: str, timeout: float = 4.0) -> None:
        self.cam_id = source.strip()[len(PUSH_PREFIX):]
        self.timeout = timeout
        self._seq = 0

    def isOpened(self) -> bool:  # noqa: N802 (OpenCV name)
        return True

    def read(self):
        got = hub.wait(self.cam_id, self._seq, self.timeout)
        if got is None:  # the phone stopped sending: the worker shows "reconnecting"
            return False, None
        self._seq, jpeg = got
        frame = cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_COLOR)
        return (frame is not None), frame

    def set(self, *_a) -> bool:
        return False

    def get(self, *_a) -> float:
        return 0.0

    def release(self) -> None:
        pass


def decode_ok(jpeg: bytes) -> bool:
    return jpeg[:3] == b"\xff\xd8\xff" and len(jpeg) <= MAX_FRAME_BYTES


# ---- pairing key, network address and HTTPS certificate -------------------------------------------


def pairing_key(data_dir: Path) -> str:
    """Secret in the QR link: only people who scanned it can add cameras. Kept across restarts."""
    p = data_dir / "remote_key.txt"
    if p.exists():
        key = p.read_text(encoding="utf-8").strip()
        if len(key) >= 16:
            return key
    key = secrets.token_urlsafe(18)
    p.write_text(key, encoding="utf-8")
    return key


def public_base_url(configured: str | None = None) -> str | None:
    """The address phones should use when the server is hosted, or ``None`` on a LAN.

    In order: the dashboard address set in Settings → Alerts, ``PPE_GUARD_PUBLIC_URL``, and
    ``RENDER_EXTERNAL_URL`` (set automatically by Render, e.g. https://vigia.onrender.com).
    """
    for v in (configured, os.environ.get("PPE_GUARD_PUBLIC_URL"), os.environ.get("RENDER_EXTERNAL_URL")):
        v = (v or "").strip().rstrip("/")
        if v and "localhost" not in v and "127.0.0.1" not in v:  # a local address can't be scanned
            return v
    return None


def lan_ips() -> list[str]:
    """IPv4 addresses other devices can use to reach this computer, the main one first."""
    ips: list[str] = []
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("10.255.255.255", 1))  # no packet is sent; picks the default interface
            ips.append(s.getsockname()[0])
        except OSError:
            pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ips.append(info[4][0])
    except OSError:
        pass
    out = []
    for ip in ips:
        if ip not in out and not ip.startswith(("127.", "169.254.")):
            out.append(ip)
    return out


def ensure_certificate(data_dir: Path) -> tuple[Path, Path]:
    """Self-signed certificate for HTTPS on the local network (browsers only share a camera
    over HTTPS). Regenerated when this computer's addresses change."""
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID

    cert_p, key_p = data_dir / "https-cert.pem", data_dir / "https-key.pem"
    ips = ["127.0.0.1", *lan_ips()]
    if cert_p.exists() and key_p.exists():
        try:
            cert = x509.load_pem_x509_certificate(cert_p.read_bytes())
            have = {str(i) for i in cert.extensions.get_extension_for_class(
                x509.SubjectAlternativeName).value.get_values_for_type(x509.IPAddress)}
            if set(ips) <= have and cert.not_valid_after_utc > datetime.now(timezone.utc) + timedelta(days=7):
                return cert_p, key_p
        except Exception:
            pass
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Vig.IA Industrial (local)")])
    now = datetime.now(timezone.utc)
    san = [x509.DNSName("localhost"), *(x509.IPAddress(ipaddress.ip_address(i)) for i in ips)]
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
            .serial_number(x509.random_serial_number()).not_valid_before(now - timedelta(days=1))
            .not_valid_after(now + timedelta(days=825))
            .add_extension(x509.SubjectAlternativeName(san), critical=False)
            .sign(key, hashes.SHA256()))
    cert_p.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    key_p.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.TraditionalOpenSSL,
                                        serialization.NoEncryption()))
    return cert_p, key_p

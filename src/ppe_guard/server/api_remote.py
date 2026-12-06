"""Remote cameras: phones and laptops join from the /conectar page (QR in the Live view).

The page and its two endpoints (``/api/remote/...``) need no login, only the pairing key that is
in the QR link. Each device becomes "Cámara 1", "Cámara 2"... in the order they connect and keeps
its number when it reconnects.
"""

from __future__ import annotations

import io
import re
import secrets
import threading
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from ppe_guard.alerts import DEMO_AREAS
from ppe_guard.config import CameraConfig
from ppe_guard.remote import (
    PUSH_PREFIX, alert_box, decode_ok, hub, is_push_source, lan_ips, pairing_key, public_base_url,
)
from ppe_guard.server.context import Context, ctx

router = APIRouter()
Ctx = Annotated[Context, Depends(ctx)]
_lock = threading.Lock()
_ID = re.compile(r"^remote-(\d+)$")


def _check_key(c: Context, k: str | None) -> None:
    if not k or not secrets.compare_digest(k, pairing_key(c.data_dir)):
        raise HTTPException(403, "enlace inválido: escanea de nuevo el QR del panel")


def _remote_camera(c: Context, camera_id: str) -> CameraConfig | None:
    return next((x for x in c.store.get().cameras
                 if x.id == camera_id and is_push_source(x.source)), None)


class Join(BaseModel):
    camera_id: str | None = Field(None, max_length=40, description="Number this device had before.")
    device: str | None = Field(None, max_length=120, description="Browser description, for the admin.")
    area: str | None = Field(None, max_length=60, description="Location chosen on the page, e.g. Almacén 1.")


@router.get("/api/remote/areas")
def areas(c: Ctx, k: str | None = None):
    """Locations to choose from on the /conectar page: Almacén 1-6 plus any already in use."""
    _check_key(c, k)
    used = [x.area for x in c.store.get().cameras if x.area]
    return {"areas": list(dict.fromkeys([*DEMO_AREAS, *used]))}


@router.post("/api/remote/register")
def register(body: Join, c: Ctx, k: str | None = None):
    """Give this device a camera ("Cámara N"), reusing its previous one, and start it."""
    _check_key(c, k)
    with _lock:
        area = (body.area or "").strip() or None
        cfg = _remote_camera(c, body.camera_id) if body.camera_id else None
        if cfg is not None and cfg.area != area:  # the device moved to another location
            s = c.store.get()
            s.cameras = [x.model_copy(update={"area": area}) if x.id == cfg.id else x for x in s.cameras]
            c.cameras.sync(c.store.set(s).cameras)
            cfg = _remote_camera(c, cfg.id)
        if cfg is None:
            s = c.store.get()
            used = {int(m.group(1)) for x in s.cameras if (m := _ID.match(x.id))}
            n = next(i for i in range(1, len(used) + 2) if i not in used)
            cfg = CameraConfig(id=f"remote-{n}", name=f"Cámara {n}", source=f"{PUSH_PREFIX}remote-{n}",
                               autostart=False, loop=False, area=area)
            s.cameras.append(cfg)
            c.cameras.sync(c.store.set(s).cameras)
    w = c.cameras.get(cfg.id)
    if w is not None and cfg.enabled and not w.running:
        w.start()
    # alert_seq: alerts before this moment are not played when the device (re)connects
    return {"camera_id": cfg.id, "name": cfg.name, "area": cfg.area, "alert_seq": alert_box.seq}


@router.post("/api/remote/{camera_id}/frame")
async def push_frame(camera_id: str, request: Request, c: Ctx, k: str | None = None, a: int = 0):
    """One JPEG frame from the device's camera (raw body, image/jpeg). The reply carries the
    violations opened on this camera after alert ``a``, so the device can play the voice alert."""
    _check_key(c, k)
    cfg = _remote_camera(c, camera_id)
    if cfg is None:
        raise HTTPException(404, "esta cámara fue eliminada del panel: pulsa Conectar otra vez")
    jpeg = await request.body()
    if not decode_ok(jpeg):
        raise HTTPException(400, "frame must be a JPEG under 3 MB")
    hub.push(camera_id, jpeg)
    w = c.cameras.get(camera_id)
    # After a server restart the phone keeps sending: start it again, unless someone pressed Stop.
    if w is not None and cfg.enabled and not w.running and w.started_at is None:
        w.start()
    return {"name": cfg.name, "status": w.status if w else "unknown",
            "alerts": alert_box.since(camera_id, a)}


@router.get("/api/cameras-remote/link")
def link(request: Request, c: Ctx):
    """The address and QR code that phones and laptops scan to join (admin only)."""
    try:
        import segno
    except ImportError:
        raise HTTPException(503, "falta una dependencia: ejecuta  pip install segno cryptography  "
                                 "(o pip install -e .) y reinicia el servidor") from None

    https_port = getattr(request.app.state, "https_port", None)  # set by `serve --https`
    if https_port:  # the dashboard may be on http: phones always get the HTTPS port
        scheme, port = "https", https_port
    else:
        scheme = request.url.scheme
        port = request.url.port or (443 if scheme == "https" else 80)
    key = pairing_key(c.data_dir)
    public = public_base_url(c.store.get().alerts.public_url)
    if public:  # hosted (Render, a tunnel...): the LAN address means nothing to a phone
        urls = [f"{public}/conectar?k={key}"]
    else:
        urls = [f"{scheme}://{ip}:{port}/conectar?k={key}" for ip in lan_ips()]
    buf = io.BytesIO()
    if urls:
        segno.make(urls[0], error="m").save(buf, kind="svg", scale=6, border=2, xmldecl=False,
                                           svgns=True, dark="#0b1119", light="#ffffff")
    return {
        "url": urls[0] if urls else None,
        "urls": urls,
        "https": scheme == "https",
        "qr_svg": buf.getvalue().decode("utf-8"),
        "connected": [
            {"id": x.id, "name": x.name, "area": x.area, "last_seen": hub.last_seen(x.id)}
            for x in c.store.get().cameras if is_push_source(x.source)
        ],
    }

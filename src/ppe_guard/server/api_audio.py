"""Audio monitoring API: manage microphone workers, list devices, read events."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel

from ppe_guard.audio import AudioConfig, list_input_devices
from ppe_guard.server.context import Context, ctx

router = APIRouter()
Ctx = Annotated[Context, Depends(ctx)]


# ---- device discovery -------------------------------------------------------

@router.get("/api/audio/devices")
def get_devices():
    """List microphone devices available on this machine."""
    return list_input_devices()


# ---- worker management ------------------------------------------------------

class AudioStartBody(BaseModel):
    device_id: int = 0
    device_name: str = "default"
    volume_threshold: float = 0.25
    confirm_seconds: float = 0.3
    cooldown: float = 10.0
    use_yamnet: bool = False


@router.get("/api/audio")
def list_workers(c: Ctx):
    """Return status of all active audio workers."""
    return [w.info() for w in c.audio.all()]


@router.post("/api/audio", status_code=201)
def start_worker(body: AudioStartBody, c: Ctx):
    """Start listening on a microphone device."""
    cfg = AudioConfig(
        device_id=body.device_id,
        device_name=body.device_name,
        volume_threshold=body.volume_threshold,
        confirm_seconds=body.confirm_seconds,
        cooldown=body.cooldown,
        use_yamnet=body.use_yamnet,
    )
    w = c.audio.add(cfg)
    w.start()
    return w.info()


@router.get("/api/audio/{device_id}")
def get_worker(device_id: int, c: Ctx):
    w = c.audio.get(device_id)
    if w is None:
        raise HTTPException(404, f"no audio worker for device {device_id}")
    return w.info()


@router.delete("/api/audio/{device_id}", status_code=204)
def stop_worker(device_id: int, c: Ctx):
    """Stop and remove an audio worker."""
    w = c.audio.get(device_id)
    if w is None:
        raise HTTPException(404, f"no audio worker for device {device_id}")
    c.audio.remove(device_id)
    return Response(status_code=204)


@router.get("/api/audio/{device_id}/events")
def get_events(device_id: int, c: Ctx, limit: int = 50):
    """Return the most recent audio events for a device."""
    w = c.audio.get(device_id)
    if w is None:
        raise HTTPException(404, f"no audio worker for device {device_id}")
    return w.recent_events(limit)

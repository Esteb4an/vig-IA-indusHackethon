"""Emergencies API: audio events saved permanently (screams, explosions)."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response

from ppe_guard.server.context import Context, ctx

router = APIRouter()
Ctx = Annotated[Context, Depends(ctx)]


@router.get("/api/emergencies")
def list_emergencies(c: Ctx, limit: int = 25, offset: int = 0,
                     acknowledged: bool | None = None,
                     kind: str | None = None,
                     since: float | None = None,
                     until: float | None = None):
    return c.storage.list_emergencies(
        limit=limit, offset=offset, acknowledged=acknowledged,
        kind=kind, since=since, until=until
    )


@router.get("/api/emergencies/stats")
def emergency_stats(c: Ctx):
    unack = c.storage.unacknowledged_emergencies()
    total = c.storage.list_emergencies(limit=1)["total"]
    return {"total": total, "unacknowledged": unack}


@router.post("/api/emergencies/{emergency_id}/acknowledge")
def acknowledge_emergency(emergency_id: str, c: Ctx):
    if not c.storage.acknowledge_emergency(emergency_id):
        raise HTTPException(404, f"emergency '{emergency_id}' not found")
    return {"ok": True}


@router.post("/api/emergencies/acknowledge-all")
def acknowledge_all(c: Ctx):
    n = c.storage.acknowledge_all_emergencies()
    return {"acknowledged": n}


@router.delete("/api/emergencies/{emergency_id}", status_code=204)
def delete_emergency(emergency_id: str, c: Ctx):
    with c.storage._lock:
        cur = c.storage._db.execute(
            "DELETE FROM emergencies WHERE id = ?", (emergency_id,)
        )
        c.storage._db.commit()
    if cur.rowcount == 0:
        raise HTTPException(404, f"emergency '{emergency_id}' not found")
    return Response(status_code=204)


@router.get("/api/emergencies/{emergency_id}/clip")
def get_audio_clip(emergency_id: str, c: Ctx):
    """Stream the WAV audio clip for an emergency."""
    row = c.storage._r().execute(
        "SELECT clip FROM emergencies WHERE id = ?", (emergency_id,)
    ).fetchone()
    if row is None:
        raise HTTPException(404, "emergency not found")
    if not row["clip"]:
        raise HTTPException(404, "no audio clip for this emergency")
    path = c.storage.audio_clip_path(row["clip"])
    if path is None:
        raise HTTPException(404, "audio clip file not found")
    from fastapi.responses import FileResponse
    return FileResponse(str(path), media_type="audio/wav",
                        headers={"Content-Disposition": f'inline; filename="{row["clip"]}"'})

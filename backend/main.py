"""FastAPI app: serves the frontend and exposes POST /analyze,
POST /analyze-youtube and GET /audio/{video_id}."""

from __future__ import annotations

import hashlib
import json
import tempfile
from pathlib import Path

import anyio
from fastapi import Body, FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel

from backend import chords
from backend import library
from backend import youtube as yt

# ---------------------------------------------------------------------------
# Paths (pathlib everywhere, no hardcoded slashes)
# ---------------------------------------------------------------------------
ROOT_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = ROOT_DIR / "frontend"
CACHE_DIR = ROOT_DIR / "cache"
CACHE_DIR.mkdir(exist_ok=True)

app = FastAPI(title="Chordit")

# Static frontend (Phase 2) -- mounted after routes are defined below.
FRONTEND_DIR.mkdir(exist_ok=True)

# song library (creates schema + migrates existing cache on first start)
library.init_db()


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _file_hash(data: bytes) -> str:
    """SHA256 of raw file content -- cache key."""
    return hashlib.sha256(data).hexdigest()


def _cached_result(cache_key: str) -> dict | None:
    """Return cached analysis JSON for a key, or None."""
    path = CACHE_DIR / f"{cache_key}.json"
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    return None


def _store_result(cache_key: str, result: dict) -> None:
    path = CACHE_DIR / f"{cache_key}.json"
    path.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")


def _analyze_bytes(data: bytes, filename: str) -> dict:
    """Save upload to a temp file (librosa needs a real file), analyze, clean up."""
    suffix = Path(filename).suffix or ".mp3"
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
        tmp.write(data)
        tmp_path = Path(tmp.name)
    try:
        return chords.analyze_with_engine(tmp_path)
    finally:
        # Windows locks open files: analyze() has returned, so it's closed.
        try:
            tmp_path.unlink()
        except OSError:
            pass


def _serve(result: dict) -> dict:
    """Apply the per-engine time offset; returns a plain dict."""
    offset = chords.ENGINE_TIME_OFFSET.get(result.get("engine", "template"),
                                           chords.CHORD_TIME_OFFSET)
    return chords.apply_time_offset(result, offset)


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------

@app.post("/analyze")
async def analyze(file: UploadFile = File(...)) -> JSONResponse:
    """Upload an MP3/WAV, get chords JSON back."""
    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="上传的文件为空")

    file_hash = _file_hash(data)
    # cache key includes the engine so template/BTC results never mix
    cache_key = f"{file_hash}_{chords.CHORD_ENGINE}"
    cached = _cached_result(cache_key)

    if cached is not None:
        # offset applied at serving time; cache keeps raw times
        library.touch_song(file_hash)
        resp = _serve(cached)
        resp["title"] = file.filename or file_hash[:12]
        resp["library_id"] = file_hash
        resp["audio_url"] = f"/audio/{file_hash}"
        row = library.get_song(file_hash)
        resp["settings"] = row["settings"] if row else {}
        return JSONResponse(resp)

    # keep a copy of the audio so the song can be reopened from the library
    suffix = Path(file.filename or "upload.mp3").suffix or ".mp3"
    audio_path = CACHE_DIR / f"{file_hash}{suffix}"
    audio_path.write_bytes(data)

    try:
        result = await anyio.to_thread.run_sync(
            chords.analyze_with_engine, audio_path
        )
    except Exception as exc:  # librosa raises many shapes of errors
        raise HTTPException(status_code=500, detail=f"分析失败: {exc}") from exc

    _store_result(cache_key, result)
    library.add_song(
        song_id=file_hash,
        title=file.filename or file_hash[:12],
        source="upload",
        original_url=None,
        audio_path=str(audio_path),
        duration=result.get("duration"),
        key=result.get("key"),
        tempo=result.get("tempo"),
    )
    resp = _serve(result)
    resp["title"] = file.filename or file_hash[:12]
    resp["library_id"] = file_hash
    resp["audio_url"] = f"/audio/{file_hash}"
    resp["settings"] = {}
    return JSONResponse(resp)


@app.get("/")
async def index() -> FileResponse:
    return FileResponse(FRONTEND_DIR / "index.html")


# ---------------------------------------------------------------------------
# YouTube
# ---------------------------------------------------------------------------

class AnalyzeYouTubeRequest(BaseModel):
    url: str


@app.post("/analyze-youtube")
async def analyze_youtube(req: AnalyzeYouTubeRequest) -> JSONResponse:
    """Download audio from a YouTube URL and analyze it (cached by video id)."""
    try:
        # run blocking download/analysis in a worker thread
        path, video_id, title, _dur = await anyio.to_thread.run_sync(
            yt.download_audio, req.url
        )
    except yt.YouTubeError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc

    # cache key includes the engine so template/BTC results never mix
    cache_key = f"yt_{video_id}_{chords.CHORD_ENGINE}"
    cached = _cached_result(cache_key)
    if cached is None:
        try:
            result = await anyio.to_thread.run_sync(
                chords.analyze_with_engine, path
            )
        except yt.YouTubeError as exc:
            raise HTTPException(status_code=exc.status, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"分析失败: {exc}") from exc
        _store_result(cache_key, result)
        cached = result

    library.add_song(
        song_id=video_id,
        title=title,
        source="youtube",
        original_url=req.url,
        audio_path=str(path),
        duration=cached.get("duration"),
        key=cached.get("key"),
        tempo=cached.get("tempo"),
    )
    library.touch_song(video_id)

    # apply the per-engine time offset at serving time (cache stays raw)
    shifted = dict(cached)
    offset = chords.ENGINE_TIME_OFFSET.get(
        cached.get("engine", "template"), chords.CHORD_TIME_OFFSET
    )
    shifted = chords.apply_time_offset(shifted, offset)
    shifted["title"] = title
    shifted["video_id"] = video_id
    shifted["library_id"] = video_id
    shifted["audio_url"] = f"/audio/{video_id}"
    song_row = library.get_song(video_id)
    shifted["settings"] = song_row["settings"] if song_row else {}
    return JSONResponse(shifted)


@app.get("/audio/{audio_id}")
async def get_audio(audio_id: str) -> FileResponse:
    """Serve cached audio (YouTube mp3 or uploaded copy). FileResponse
    supports Range requests so seeking in the <audio> player works."""
    import re

    # accept sha256 hashes (64 hex) or 11-char YouTube ids
    if not (re.fullmatch(r"[A-Za-z0-9_-]{11}", audio_id)
            or re.fullmatch(r"[0-9a-f]{64}", audio_id)):
        raise HTTPException(status_code=400, detail="无效的音频 ID")

    # direct id.mp3 (youtube) or id.<ext> (upload copy)
    candidates = sorted(CACHE_DIR.glob(f"{audio_id}.*"))
    candidates = [c for c in candidates if c.suffix.lower() in
                  (".mp3", ".wav", ".m4a", ".ogg", ".flac")]
    if not candidates:
        # fall back to the library's recorded audio_path
        row = library.get_song(audio_id)
        if row and row.get("audio_path") and Path(row["audio_path"]).exists():
            candidates = [Path(row["audio_path"])]
    if not candidates:
        raise HTTPException(status_code=404, detail="音频尚未下载")
    path = candidates[0]
    media = "audio/mpeg" if path.suffix.lower() == ".mp3" else "audio/wav"
    return FileResponse(path, media_type=media, filename=path.name)


# ---------------------------------------------------------------------------
# Library
# ---------------------------------------------------------------------------

@app.get("/library")
async def get_library() -> JSONResponse:
    """List all songs, most recently opened first."""
    songs = library.list_songs()
    for s in songs:
        # convenience for the frontend: has the analysis been cached?
        s["has_audio"] = bool(
            s.get("audio_path") and Path(s["audio_path"]).exists()
        )
    return JSONResponse(songs)


@app.get("/library/{song_id}")
async def get_library_song(song_id: str) -> JSONResponse:
    """Full analysis + settings for one song (instant open, no re-analysis)."""
    row = library.get_song(song_id)
    if row is None:
        raise HTTPException(status_code=404, detail="歌曲不在曲库中")

    # find the cached analysis for the CURRENT engine
    cache_key = (f"yt_{song_id}_{chords.CHORD_ENGINE}"
                 if row["source"] == "youtube"
                 else f"{song_id}_{chords.CHORD_ENGINE}")
    cached = _cached_result(cache_key)
    if cached is None:
        raise HTTPException(status_code=404, detail="分析缓存缺失，请重新分析")

    library.touch_song(song_id)
    offset = chords.ENGINE_TIME_OFFSET.get(
        cached.get("engine", "template"), chords.CHORD_TIME_OFFSET
    )
    shifted = chords.apply_time_offset(cached, offset)
    shifted["title"] = row["title"]
    shifted["library_id"] = song_id
    shifted["source"] = row["source"]
    shifted["audio_url"] = f"/audio/{song_id}"
    shifted["settings"] = json.loads(row.get("settings") or "{}")
    if row["source"] == "youtube":
        shifted["video_id"] = song_id
    return JSONResponse(shifted)


@app.put("/library/{song_id}/settings")
async def put_settings(song_id: str, settings: dict = Body(...)) -> JSONResponse:
    """Merge-update the per-song settings JSON (debounced saves from UI)."""
    if library.get_song(song_id) is None:
        raise HTTPException(status_code=404, detail="歌曲不在曲库中")
    library.update_settings(song_id, settings)
    return JSONResponse({"ok": True})


@app.put("/library/{song_id}/rename")
async def put_rename(song_id: str, body: dict = Body(...)) -> JSONResponse:
    """Rename a song's title."""
    title = (body.get("title") or "").strip()
    if not title:
        raise HTTPException(status_code=400, detail="标题不能为空")
    if library.get_song(song_id) is None:
        raise HTTPException(status_code=404, detail="歌曲不在曲库中")
    library.rename_song(song_id, title)
    return JSONResponse({"ok": True})


@app.delete("/library/{song_id}")
async def delete_library_song(song_id: str) -> JSONResponse:
    """Remove the song from the library and delete cached files."""
    if library.get_song(song_id) is None:
        raise HTTPException(status_code=404, detail="歌曲不在曲库中")
    library.delete_song(song_id)
    return JSONResponse({"ok": True})


# ---------------------------------------------------------------------------
# Static frontend files (registered LAST so the catch-all never shadows API routes)
# ---------------------------------------------------------------------------

_STATIC_FILES = {
    "/styles.css": ("styles.css", "text/css"),
    "/midi.js": ("midi.js", "text/javascript"),
    "/diagrams.js": ("diagrams.js", "text/javascript"),
    "/state.js": ("state.js", "text/javascript"),
    "/app.js": ("app.js", "text/javascript"),
    "/views/home.js": ("views/home.js", "text/javascript"),
    "/views/full.js": ("views/full.js", "text/javascript"),
    "/views/focus.js": ("views/focus.js", "text/javascript"),
    "/dock.js": ("dock.js", "text/javascript"),
}


@app.get("/{filename:path}")
async def static_file(filename: str) -> FileResponse:
    """Serve the frontend's static JS/CSS files (no build step)."""
    entry = _STATIC_FILES.get("/" + filename)
    if entry is None:
        raise HTTPException(status_code=404, detail="文件不存在")
    rel, media = entry
    path = FRONTEND_DIR / rel
    if not path.exists():
        raise HTTPException(status_code=404, detail="文件不存在")
    return FileResponse(path, media_type=media)

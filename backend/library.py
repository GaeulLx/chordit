"""Song library: SQLite storage for analyzed songs + per-song settings.

Database: cache/library.db
Schema (v1):
  songs(
    id TEXT PRIMARY KEY,       -- file sha256 hash (upload) or video id (youtube)
    title TEXT NOT NULL,
    source TEXT NOT NULL,      -- "upload" | "youtube"
    original_url TEXT,         -- youtube url if any
    audio_path TEXT,           -- cache/<id>.mp3 (or .wav for uploads)
    duration REAL, key TEXT, tempo REAL,
    analyzed_at TEXT, last_opened_at TEXT,
    settings TEXT NOT NULL DEFAULT '{}'  -- JSON: offset/transpose/capo/...
  )

Analysis JSON stays in cache/<cache_key>.json (as before); the library
tracks the song metadata + settings and lets the frontend reopen songs
without re-analyzing.
"""

from __future__ import annotations

import json
import sqlite3
import time
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
CACHE_DIR = ROOT_DIR / "cache"
CACHE_DIR.mkdir(exist_ok=True)
DB_PATH = CACHE_DIR / "library.db"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS songs (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    source TEXT NOT NULL,
    original_url TEXT,
    audio_path TEXT,
    duration REAL,
    key TEXT,
    tempo REAL,
    analyzed_at TEXT,
    last_opened_at TEXT,
    settings TEXT NOT NULL DEFAULT '{}'
)
"""


def _conn() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    """Create the schema and migrate existing cache JSON files into it."""
    with _conn() as conn:
        conn.execute(_SCHEMA)

    # --- migration: existing cache entries -> library rows -----------------
    # patterns: <sha256>_<engine>.json (upload) and yt_<vid>_<engine>.json
    migrated = 0
    for jf in CACHE_DIR.glob("*.json"):
        if jf.name == "library.db":
            continue
        try:
            data = json.loads(jf.read_text(encoding="utf-8"))
        except Exception:
            continue

        # derive (id, source) from the cache filename
        stem = jf.stem  # e.g. "abc123..._template" or "yt_vidX_template"
        if stem.startswith("yt_"):
            parts = stem.split("_")
            song_id = parts[1]
            source = "youtube"
            original_url = f"https://youtu.be/{song_id}"
        else:
            # strip trailing _engine suffix
            song_id = stem.rsplit("_", 1)[0]
            source = "upload"
            original_url = None

        if get_song(song_id) is not None:
            continue  # already in the library

        # audio: youtube caches <vid>.mp3; uploads have none yet (old runs)
        audio_path = None
        yt_audio = CACHE_DIR / f"{song_id}.mp3"
        if source == "youtube" and yt_audio.exists():
            audio_path = str(yt_audio)

        title = data.get("title") or (song_id if source == "upload" else song_id)
        add_song(
            song_id=song_id,
            title=title,
            source=source,
            original_url=original_url,
            audio_path=audio_path,
            duration=data.get("duration"),
            key=data.get("key"),
            tempo=data.get("tempo"),
        )
        migrated += 1
    if migrated:
        print(f"[library] migrated {migrated} cached analyses into library.db")


# ---------------------------------------------------------------------------
# CRUD
# ---------------------------------------------------------------------------

def add_song(song_id: str, title: str, source: str, original_url: str | None,
             audio_path: str | None, duration: float | None, key: str | None,
             tempo: float | None) -> None:
    """Insert a song row (or update title/metadata if it already exists)."""
    now = time.strftime("%Y-%m-%d %H:%M:%S")
    with _conn() as conn:
        conn.execute(
            """INSERT INTO songs (id, title, source, original_url, audio_path,
                                  duration, key, tempo, analyzed_at, last_opened_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET
                 title=excluded.title,
                 audio_path=COALESCE(excluded.audio_path, songs.audio_path),
                 duration=excluded.duration,
                 key=excluded.key,
                 tempo=excluded.tempo,
                 analyzed_at=excluded.analyzed_at""",
            (song_id, title, source, original_url, audio_path,
             duration, key, tempo, now, now),
        )


def get_song(song_id: str) -> dict | None:
    with _conn() as conn:
        row = conn.execute("SELECT * FROM songs WHERE id = ?", (song_id,)).fetchone()
    return dict(row) if row else None


def list_songs() -> list[dict]:
    """All songs, most recently opened first."""
    with _conn() as conn:
        rows = conn.execute(
            "SELECT * FROM songs ORDER BY last_opened_at DESC"
        ).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["settings"] = json.loads(d.get("settings") or "{}")
        out.append(d)
    return out


def touch_song(song_id: str) -> None:
    """Update last_opened_at."""
    now = time.strftime("%Y-%m-%d %H:%M:%S")
    with _conn() as conn:
        conn.execute(
            "UPDATE songs SET last_opened_at = ? WHERE id = ?", (now, song_id)
        )


def rename_song(song_id: str, title: str) -> None:
    with _conn() as conn:
        conn.execute(
            "UPDATE songs SET title = ? WHERE id = ?", (title, song_id)
        )


def update_settings(song_id: str, settings: dict) -> None:
    """Merge-persist the settings JSON for a song."""
    current = get_song(song_id)
    if current is None:
        return
    merged = json.loads(current.get("settings") or "{}")
    merged.update(settings)
    with _conn() as conn:
        conn.execute(
            "UPDATE songs SET settings = ? WHERE id = ?",
            (json.dumps(merged, ensure_ascii=False), song_id),
        )


def delete_song(song_id: str) -> None:
    """Remove the DB row plus any cached audio and analysis JSONs."""
    with _conn() as conn:
        conn.execute("DELETE FROM songs WHERE id = ?", (song_id,))
    # cached audio: <id>.mp3 (youtube) or <id>.<ext> (upload copy)
    for audio in CACHE_DIR.glob(f"{song_id}.*"):
        if audio.suffix == ".json" or audio.name == "library.db":
            continue
        try:
            audio.unlink()
        except OSError:
            pass
    # analysis JSONs (any engine suffix)
    for jf in CACHE_DIR.glob(f"{song_id}*.json"):
        if jf.stem == song_id or jf.stem.startswith(song_id + "_") or \
           jf.stem.startswith(f"yt_{song_id}_"):
            try:
                jf.unlink()
            except OSError:
                pass

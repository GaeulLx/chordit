"""YouTube audio download via yt-dlp (used as a Python module).

download_audio(url) -> (path, video_id, title, duration)
Audio is saved to cache/<video_id>.mp3 (extracted with ffmpeg); an existing
file is reused as-is, so re-analyzing the same link is instant.
"""

from __future__ import annotations

import re
from pathlib import Path

import yt_dlp

# ---------------------------------------------------------------------------
# Paths
# ---------------------------------------------------------------------------
ROOT_DIR = Path(__file__).resolve().parent.parent
CACHE_DIR = ROOT_DIR / "cache"
CACHE_DIR.mkdir(exist_ok=True)

# ---------------------------------------------------------------------------
# URL validation
# ---------------------------------------------------------------------------
# watch?v=..., youtu.be/..., music.youtube.com/watch?v=..., /shorts/, /embed/
_VIDEO_RE = re.compile(
    r"^https?://"
    r"(?:www\.|m\.|music\.)?"
    r"(?:youtube\.com|youtu\.be)"
    r"(?:/watch\?(?:[^#]*&)?v=([A-Za-z0-9_-]{11})"
    r"|/shorts/([A-Za-z0-9_-]{11})"
    r"|/embed/([A-Za-z0-9_-]{11})"
    r"|/live/([A-Za-z0-9_-]{11})"
    r"|/([A-Za-z0-9_-]{11})"  # bare youtu.be/<id> path
    r")"
    r"(?:[?&][^#]*)?$"
)

# safe id for serving files (prevents path traversal)
VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")


class YouTubeError(Exception):
    """User-facing error with a readable Chinese message."""

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


def extract_video_id(url: str) -> str:
    """Validate a single-video YouTube URL and return its 11-char video id.

    Raises YouTubeError for anything that is not a single video URL
    (watch / youtu.be / shorts / music.youtube.com).
    """
    url = (url or "").strip()
    if not url:
        raise YouTubeError("请输入 YouTube 链接")
    if not re.match(r"^https?://", url, re.I):
        url = "https://" + url

    m = _VIDEO_RE.match(url)
    if not m:
        raise YouTubeError(
            "不是有效的 YouTube 单视频链接（支持 youtube.com/watch、youtu.be、"
            "music.youtube.com；不支持纯播放列表链接）"
        )
    vid = next(g for g in m.groups() if g)  # exactly one alternative matched
    if not VIDEO_ID_RE.match(vid):
        raise YouTubeError("视频 ID 格式不正确")
    return vid


# ---------------------------------------------------------------------------
# Download
# ---------------------------------------------------------------------------

def download_audio(url: str) -> tuple[Path, str, str, float]:
    """Download (or reuse) the audio of a YouTube video as cache/<id>.mp3.

    Returns (path, video_id, title, duration_seconds).
    Raises YouTubeError with a readable message on failure.
    """
    video_id = extract_video_id(url)

    # fast path: a previous download is already in the cache
    cached = CACHE_DIR / f"{video_id}.mp3"
    if cached.exists() and cached.stat().st_size > 0:
        # fetch metadata only, for title/duration
        try:
            info = _probe(url)
            return cached, video_id, info.get("title", video_id), float(info.get("duration") or 0)
        except Exception:
            return cached, video_id, video_id, 0.0

    outtmpl = str(CACHE_DIR / f"{video_id}.%(ext)s")
    ydl_opts = {
        "format": "bestaudio/best",
        "outtmpl": outtmpl,
        "noplaylist": True,          # playlist link -> just the one video
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        # extract to mp3 via ffmpeg
        "postprocessors": [{
            "key": "FFmpegExtractAudio",
            "preferredcodec": "mp3",
            "preferredquality": "192",
        }],
    }

    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(url, download=True)
    except yt_dlp.utils.DownloadError as exc:
        msg = str(exc).lower()
        if "ffmpeg" in msg or "postprocessing" in msg:
            raise YouTubeError("ffmpeg 不可用或转换失败，请确认 ffmpeg 已安装并在 PATH 中") from exc
        if "age" in msg or "sign in" in msg or "login" in msg or "private" in msg:
            raise YouTubeError("该视频有年龄限制或需要登录，无法下载") from exc
        if "unavailable" in msg or "removed" in msg or "not a video" in msg:
            raise YouTubeError("视频不可用或已被删除") from exc
        if "copyright" in msg:
            raise YouTubeError("该视频因版权原因无法下载") from exc
        raise YouTubeError(f"下载失败: {exc}") from exc

    # yt-dlp may write <id>.mp3 directly (postprocessor renames the temp file)
    final_path = CACHE_DIR / f"{video_id}.mp3"
    if not final_path.exists():
        raise YouTubeError("下载完成但找不到输出文件（ffmpeg 转换可能失败）")

    title = info.get("title") or video_id
    duration = float(info.get("duration") or 0)
    return final_path, video_id, title, duration


def _probe(url: str) -> dict:
    """Fetch metadata without downloading."""
    opts = {"quiet": True, "no_warnings": True, "noplaylist": True, "extract_flat": False}
    with yt_dlp.YoutubeDL(opts) as ydl:
        return ydl.extract_info(url, download=False)

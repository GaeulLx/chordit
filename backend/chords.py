"""Chord recognition pipeline.

Takes an audio file (MP3/WAV), returns a JSON-friendly dict with the
detected key, tempo, duration and a list of chord segments in seconds.

Pipeline (see analyze() at the bottom):
  1. Load audio (mono, SR_HZ)
  2. Estimate tuning offset and feed it into the chroma step
  3. HPSS: keep only the harmonic part (drops drums/percussive noise)
  4. CQT chroma on the harmonic signal
  5. Beat tracking; aggregate chroma between beats (median) via sync
  6. Cosine similarity against 24 major/minor triad templates + "N"
  7. Viterbi smoothing with a strong self-transition bias
  8. Merge consecutive identical beats into segments
  9. Key estimation with Krumhansl-Schmuckler profiles
"""

from __future__ import annotations

import sys
from pathlib import Path

import librosa
import numpy as np
from scipy import stats

# ---------------------------------------------------------------------------
# Tunable parameters -- adjust these to taste
# ---------------------------------------------------------------------------
SR_HZ = 22050            # sample rate for analysis
HOP_LENGTH = 2048        # chroma hop (frames -> time resolution)
BPM_MIN, BPM_MAX = 60, 180  # beat tracking tempo range (lognormal prior)
SELF_TRANSITION = 0.9    # Viterbi self-transition probability (higher = calmer)
OBS_SHARPEN = 40.0       # exponent that sharpens per-beat scores into probabilities
# Tuned on real pop music: per-beat cosine gaps are small (~0.03-0.10), so
# observations must be sharpened strongly or the self-transition bias
# collapses everything into a few giant segments.
NO_CHORD_THRESHOLD = 0.45  # max template score below which a beat becomes "N"
# Note: real music scores much lower than clean synthetic audio
# (per-beat best score typically 0.55-0.70), so keep this conservative.
SEVENTH_PENALTY = 0.08     # cosine-score penalty applied to 7th-chord templates
# 7th templates contain their triad (Cmaj7 ⊇ C) and overlap others (Cmaj7
# shares 2 of 3 notes with Em), so without a penalty they win too often.
# Tuning on 3 songs + a synthetic ii-V-I:
#   0.03-0.05 -> ~70% of segments labeled 7th (way too many)
#   0.08      -> 13-42% 7ths, synthetic Dm7-G7-Cmaj7 recognized correctly
#   0.12      -> real songs clean (~4-14% 7ths) but genuine 7ths missed
# 0.08 keeps real 7ths detectable while suppressing spurious ones.
KEY_PROFILES = "krumhansl"  # key estimation profile set
CHORD_TIME_OFFSET = 0.0    # seconds; shifts all segment times in the API
# response only (cache stores raw times). Positive = segments later, so
# set negative if highlights lag behind the audio.
SUBDIVISIONS = 2           # chroma aggregation per beat: 1 = per beat, 2 = half-beat
# Finer subdivisions let chord boundaries land on half-beats (less quantization
# lateness) at the cost of more, shorter segments.
CHORD_ENGINE = "template"  # "template" (librosa pipeline) or "btc" (transformer)
# Per-engine default calibration offset (seconds): if the highlight runs late
# for an engine, set a negative value. BTC's CQT features are computed from
# window centers (no beat quantization), so its timing needs no extra shift;
# the template engine quantizes to half-beats which adds ~0.1s average lag.
ENGINE_TIME_OFFSET = {"template": 0.0, "btc": 0.0}

# ---------------------------------------------------------------------------
# Chord vocabulary: 12 majors + 12 minors + 12 maj7 + 12 m7 + 12 dominant 7
# + "N" (no chord)
# ---------------------------------------------------------------------------
NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]

# Template = which chroma bins (scale degrees) are active, with weights.
# Index follows librosa pitch classes: 0=C, 1=C#, ... 11=B.
_MAJOR_TEMPLATE = np.array([1.0, 0, 0, 0, 1.0, 0, 0, 1.0, 0, 0, 0, 0])
_MINOR_TEMPLATE = np.array([1.0, 0, 0, 1.0, 0, 0, 0, 1.0, 0, 0, 0, 0])
_MAJ7_TEMPLATE = np.array([1.0, 0, 0, 0, 1.0, 0, 0, 1.0, 0, 0, 0, 1.0])   # root-3-5-7
_MIN7_TEMPLATE = np.array([1.0, 0, 0, 1.0, 0, 0, 0, 1.0, 0, 0, 1.0, 0])   # root-b3-5-b7
_DOM7_TEMPLATE = np.array([1.0, 0, 0, 0, 1.0, 0, 0, 1.0, 0, 0, 1.0, 0])   # root-3-5-b7

# Ordered list of chord labels, one per template (indexable by state id).
# Template list is parallel: (template, is_seventh) pairs.
CHORD_LABELS: list[str] = []
TEMPLATES: list[np.ndarray] = []
TEMPLATE_IS_SEVENTH: list[bool] = []


def _add_chords(template: np.ndarray, suffix: str, is_seventh: bool) -> None:
    for root in range(12):
        CHORD_LABELS.append(f"{NOTE_NAMES[root]}{suffix}")
        TEMPLATES.append(np.roll(template, root))
        TEMPLATE_IS_SEVENTH.append(is_seventh)


_add_chords(_MAJOR_TEMPLATE, "", False)
_add_chords(_MINOR_TEMPLATE, "m", False)
_add_chords(_MAJ7_TEMPLATE, "maj7", True)
_add_chords(_MIN7_TEMPLATE, "m7", True)
_add_chords(_DOM7_TEMPLATE, "7", True)
# Final state = "N" (no chord) -- handled separately in scoring.
N_CHORD_LABEL = "N"
N_STATES = len(TEMPLATES) + 1  # 61 including "N"

# ---------------------------------------------------------------------------
# Krumhansl-Schmuckler key profiles (major / minor), indexed from tonic
# ---------------------------------------------------------------------------
_KS_MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
_KS_MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])


# ---------------------------------------------------------------------------
# Step helpers
# ---------------------------------------------------------------------------

def _score_beats(beat_chroma: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Cosine similarity of each beat's chroma against every template.

    7th-chord templates are penalized by SEVENTH_PENALTY because they are
    supersets of their triads and would otherwise win too often.

    Returns (scores, best_indices) with shape (n_beats, 60) and (n_beats,).
    """
    scores = np.zeros((beat_chroma.shape[1], len(TEMPLATES)))
    norms = np.linalg.norm(beat_chroma, axis=0)
    for i, tmpl in enumerate(TEMPLATES):
        # cosine similarity per beat; guard against zero vectors
        num = beat_chroma.T @ tmpl
        den = norms * np.linalg.norm(tmpl)
        den[den == 0] = 1e-9
        cos = num / den
        if TEMPLATE_IS_SEVENTH[i]:
            cos = cos - SEVENTH_PENALTY
        scores[:, i] = cos
    best = np.argmax(scores, axis=1)
    return scores, best


def _viterbi_smoothing(scores: np.ndarray, best: np.ndarray) -> np.ndarray:
    """Viterbi-decode a sequence of chord states from per-beat scores.

    Transition matrix: strong self-transition, small uniform jumps.
    "N" gets its own state so silence never competes with real chords.
    """
    n_beats, n_chords = scores.shape
    n_states = n_chords + 1  # + "N"

    # Observation probability for real chords: raw cosine scores are very
    # flat (best ~0.12 vs runner-up ~0.08), so sharpen them with a softmax
    # at temperature 1/OBS_SHARPEN before Viterbi -- otherwise the strong
    # self-transition dominates and the decoder never leaves state 0.
    sharp = np.exp(scores * OBS_SHARPEN)
    obs = np.zeros((n_beats, n_states))
    obs[:, :n_chords] = sharp
    obs[:, :n_chords] /= sharp.sum(axis=1, keepdims=True)

    # "N" observation: strongest when the best score is low.
    best_score = scores[np.arange(n_beats), best]
    n_obs = np.clip(1.0 - best_score / NO_CHORD_THRESHOLD, 0.0, 1.0)
    # combine with the chord mass: renormalize so rows sum to 1
    obs[:, n_chords] = n_obs
    obs = obs / obs.sum(axis=1, keepdims=True)

    # Transition matrix: self-transition bias + uniform spread.
    trans = np.full((n_states, n_states), (1.0 - SELF_TRANSITION) / (n_states - 1))
    np.fill_diagonal(trans, SELF_TRANSITION)
    # "N" is sticky too (silence tends to stay silence)
    trans[n_states - 1, n_states - 1] = SELF_TRANSITION

    # viterbi expects prob[s, t]: (n_states, n_beats)
    states = librosa.sequence.viterbi(obs.T, trans)
    return states


def subdivide_frames(beat_frames: np.ndarray, n_frames: int) -> np.ndarray:
    """Insert SUBDIVISIONS-1 evenly spaced boundaries between consecutive beats.

    Returns the full boundary list (beats + midpoints), clipped to n_frames
    and de-duplicated/sorted, for use with librosa.util.sync.
    """
    beats = np.asarray(beat_frames, dtype=float)
    if len(beats) < 2 or SUBDIVISIONS <= 1:
        return np.asarray(beat_frames)

    # build positions on the beat timeline: 0, 1/2, 1, 3/2, 2, ...
    positions = np.arange(0, len(beats), 1.0 / SUBDIVISIONS)
    boundaries = np.interp(positions, np.arange(len(beats)), beats)
    # keep integer frame indices within range, unique & sorted
    boundaries = np.unique(np.clip(np.round(boundaries), 0, n_frames - 1))
    return boundaries.astype(int)


def _merge_segments(
    states: np.ndarray, boundary_frames: np.ndarray, duration: float
) -> list[dict]:
    """Merge consecutive identical Viterbi states into chord segments.

    ``states`` has one entry per sync column. Column 0 covers
    [0, boundary_frames[0]) and column i>0 covers
    [boundary_frames[i-1], boundary_frames[i]) -- this is librosa.util.sync
    semantics with padding. A segment starting at column i therefore
    starts at time(boundary_frames[i-1]), or 0.0 for i == 0.
    """
    chord_labels = CHORD_LABELS + [N_CHORD_LABEL]
    boundary_times = librosa.frames_to_time(
        boundary_frames, sr=SR_HZ, hop_length=HOP_LENGTH
    )
    # column time table: t[0] = 0, t[i] = time of boundary i-1
    col_start = np.concatenate(([0.0], boundary_times))
    n_cols = len(states)

    # last column extends to the end of the audio
    col_end = np.concatenate((col_start[1:], [duration]))

    segments: list[dict] = []
    seg_start = 0
    for i in range(1, n_cols + 1):
        if i == n_cols or states[i] != states[seg_start]:
            start = float(col_start[seg_start])
            end = float(col_end[i - 1])
            if end - start >= 0.05:  # drop sub-frame slivers
                chord = chord_labels[states[seg_start]]
                segments.append(
                    {"start": round(start, 2), "end": round(end, 2), "chord": chord}
                )
            seg_start = i
    return segments


def _estimate_key(chroma: np.ndarray) -> str:
    """Krumhansl-Schmuckler: correlate mean chroma with 24 rotated profiles."""
    mean_chroma = chroma.mean(axis=1)
    mean_chroma = mean_chroma - mean_chroma.mean()
    norm = np.linalg.norm(mean_chroma)
    if norm == 0:
        return "unknown"
    mean_chroma = mean_chroma / norm

    best_corr, best_key = -2.0, "unknown"
    for root in range(12):
        for mode, profile in (("major", _KS_MAJOR), ("minor", _KS_MINOR)):
            p = np.roll(profile, root)
            p = p - p.mean()
            p = p / np.linalg.norm(p)
            corr = float(np.dot(mean_chroma, p))
            if corr > best_corr:
                best_corr = corr
                best_key = f"{NOTE_NAMES[root]} {mode}"
    return best_key


# ---------------------------------------------------------------------------
# Main entry point
# ---------------------------------------------------------------------------

def analyze(audio_path: str | Path) -> dict:
    """Run the full chord-recognition pipeline on an audio file."""
    audio_path = Path(audio_path)

    # 1. load mono at fixed rate
    y, sr = librosa.load(str(audio_path), sr=SR_HZ, mono=True)
    duration = float(librosa.get_duration(y=y, sr=sr))

    # 2. estimate tuning (fractional semitone offset, e.g. +0.15)
    tuning = float(librosa.estimate_tuning(y=y, sr=sr))

    # 3. HPSS: harmonic component only
    y_harmonic, _ = librosa.effects.hpss(y)

    # 4. CQT chroma (tuning-aware)
    chroma = librosa.feature.chroma_cqt(
        y=y_harmonic, sr=sr, hop_length=HOP_LENGTH, tuning=tuning
    )

    # 5. beat tracking + median aggregation between beats.
    # In librosa 1.x, bpm=(min, max) means per-frame values, so we instead
    # build a lognormal prior centered at 120 with 1 sigma = BPM range/2,
    # which keeps the tracker inside [BPM_MIN, BPM_MAX] in practice.
    prior = stats.lognorm(
        s=(BPM_MAX - BPM_MIN) / 120.0 / 2.0,
        scale=np.sqrt(BPM_MIN * BPM_MAX),  # geometric mean ~ 103.9
    )
    tempo, beat_frames = librosa.beat.beat_track(
        y=y, sr=sr, hop_length=HOP_LENGTH, trim=False, prior=prior
    )
    beat_frames = np.asarray(beat_frames)
    # keep beats that fall inside the chroma matrix
    beat_frames = beat_frames[beat_frames < chroma.shape[1]]
    if len(beat_frames) < 2:
        # no reliable beats: treat whole file as one segment
        beat_frames = np.array([0, chroma.shape[1] - 1])

    # 5b. subdivide beats: with SUBDIVISIONS=2, boundaries also land on
    # half-beats, so chord changes can be resolved at half the beat period.
    if SUBDIVISIONS > 1:
        boundaries = subdivide_frames(beat_frames, chroma.shape[1])
    else:
        boundaries = beat_frames

    beat_chroma = librosa.util.sync(chroma, boundaries, aggregate=np.median)

    # 6. template scoring
    scores, best = _score_beats(beat_chroma)

    # 7. Viterbi smoothing
    states = _viterbi_smoothing(scores, best)

    # 8. merge into segments (raw times -- offset is applied by the API layer)
    segments = _merge_segments(states, boundaries, duration)

    # 9. key estimation (on the full chroma, not beat-aggregated)
    key = _estimate_key(chroma)

    # tempo may come back as an array depending on librosa version
    tempo_val = float(np.atleast_1d(tempo)[0])

    return {
        "key": key,
        "tempo": round(tempo_val, 1),
        "duration": round(duration, 1),
        "chords": segments,
        "engine": "template",
    }


def get_engine(name: str):
    """Return the analyze() function for the named engine.

    "template" is always available; "btc" falls back to "template" if the
    model/PyTorch cannot be loaded (with a note in the result).
    """
    if name == "btc":
        try:
            from backend import btc
            return btc.analyze, "btc"
        except Exception:
            return analyze, "template"
    return analyze, "template"


def analyze_with_engine(audio_path: str | Path) -> dict:
    """Analyze using the configured CHORD_ENGINE, with template fallback."""
    fn, used = get_engine(CHORD_ENGINE)
    result = fn(audio_path)
    result["engine"] = used
    if used != CHORD_ENGINE:
        result["engine_fallback"] = True  # requested engine unavailable
    return result


def apply_time_offset(result: dict, offset: float) -> dict:
    """Return a copy of the result with all segment times shifted by offset.

    The cache stores raw (unshifted) times; this is applied when serving the
    response so CHORD_TIME_OFFSET can change without re-analyzing.
    """
    duration = result.get("duration", 0.0)
    shifted = dict(result)
    shifted["chords"] = [
        {
            "start": round(max(0.0, seg["start"] + offset), 2),
            "end": round(min(duration, seg["end"] + offset), 2),
            "chord": seg["chord"],
        }
        for seg in result["chords"]
    ]
    return shifted


# ---------------------------------------------------------------------------
# CLI: python backend/chords.py path\to\song.mp3
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("用法: python backend/chords.py path\\to\\song.mp3")
        sys.exit(1)
    path = Path(sys.argv[1])
    if not path.exists():
        print(f"文件不存在: {path}")
        sys.exit(1)

    result = analyze(path)
    print(f"调性 (Key): {result['key']}")
    print(f"速度 (Tempo): {result['tempo']} BPM")
    print(f"时长 (Duration): {result['duration']} 秒")
    print(f"和弦数: {len(result['chords'])}")
    print("-" * 40)
    for seg in result["chords"]:
        print(f"{seg['start']:7.2f} - {seg['end']:7.2f}  {seg['chord']}")

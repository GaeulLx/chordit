"""BTC chord recognition engine (Bi-directional Transformer, ISMIR 2019).

Wraps the HuggingFace-hosted packaging `puar-playground/btc-chord` of the
official BTC weights. trust_remote_code runs only the code reviewed in this
repo (model definition + CQT feature extraction, no network calls at
inference); the repo revision is pinned below so it cannot change silently.

Analysis result format matches the template engine exactly:
  {"key", "tempo", "duration", "chords": [{"start", "end", "chord"}]}
"""

from __future__ import annotations

from pathlib import Path

import librosa
import numpy as np

# ---------------------------------------------------------------------------
# Pinned model source (commit = "Upload BTC chord recognition model..." lineage;
# latest commit d436f2f6: device resolution fix, no model changes)
# ---------------------------------------------------------------------------
MODEL_REPO = "puar-playground/btc-chord"
MODEL_REVISION = "d436f2f664f5107cd987774279b8ce171846e376"

# Time resolution of BTC frames (inst_len=10s / 108 timesteps).
FRAME_SECONDS = 10.0 / 108

# Segments shorter than this are merged into a neighbor (anti-flicker).
MIN_SEGMENT_SECONDS = 0.4

_model = None  # lazy singleton


def _get_model():
    """Load the pinned BTC model once and cache it in-process."""
    global _model
    if _model is not None:
        return _model
    from transformers import AutoModel

    _model = AutoModel.from_pretrained(
        MODEL_REPO, revision=MODEL_REVISION, trust_remote_code=True
    )
    return _model


# ---------------------------------------------------------------------------
# Harte notation -> our display notation
# ---------------------------------------------------------------------------

def harte_to_display(label: str) -> str:
    """Convert BTC's Harte chord labels to our compact display format.

    Mapping (explicit, one place to change):
      "N" / "X"        -> "N"          (no chord / unknown)
      "A#"             -> "A#"         (major triad, bare name)
      "A#:min"         -> "A#m"        (minor triad)
      "A#:maj7"        -> "A#maj7"     (major 7th)
      "A#:min7"        -> "A#m7"       (minor 7th)
      "A#:7"           -> "A#7"        (dominant 7th)
      "A#:min6"        -> "A#m6"       (minor 6th)
      "A#:maj6"        -> "A#6"        (major 6th)
      "A#:dim"         -> "A#dim"      (diminished)
      "A#:aug"         -> "A#aug"      (augmented)
      "A#:dim7"        -> "A#dim7"     (diminished 7th)
      "A#:hdim7"       -> "A#m7b5"     (half-diminished)
      "A#:sus2"        -> "A#sus2"     (suspended 2nd)
      "A#:sus4"        -> "A#sus4"     (suspended 4th)
      "A#:minmaj7"     -> "A#mMaj7"    (minor-major 7th)
    (maj quality is written as the bare note name by the model)
    """
    if label in ("N", "X", ""):
        return "N"
    if ":" not in label:
        return label  # bare root = major triad
    root, quality = label.split(":", 1)
    suffix = {
        "maj": "",
        "min": "m",
        "maj7": "maj7",
        "min7": "m7",
        "7": "7",
        "maj6": "6",
        "min6": "m6",
        "dim": "dim",
        "aug": "aug",
        "dim7": "dim7",
        "hdim7": "m7b5",
        "sus2": "sus2",
        "sus4": "sus4",
        "minmaj7": "mMaj7",
    }.get(quality)
    if suffix is None:
        return label  # unknown quality: pass through untouched
    return root + suffix


# ---------------------------------------------------------------------------
# Simplification: map complex chords to the nearest triad
# ---------------------------------------------------------------------------

def simplify_chord(label: str) -> str:
    """Map any chord label to the nearest plain triad (major/minor/dim/aug).

    Rules (documented in one place; "simplify" toggle in the frontend):
      "maj7"  (1-3-5-7)      -> major      (drop the 7th)
      "7"     (1-3-5-b7)     -> major      (drop the 7th)
      "m7"    (1-b3-5-b7)    -> minor      (drop the 7th)
      "mMaj7" (1-b3-5-7)     -> minor      (drop the 7th)
      "m7b5"  (1-b3-b5-b7)   -> dim        (drop the 7th)
      "dim7"  (1-b3-b5-bb7)  -> dim        (drop the 7th)
      "6"/"m6" (adds a 6th)  -> major/minor (drop the 6th)
      "sus2"  (1-2-5)        -> major      (2nd resolves up to 3rd)
      "sus4"  (1-4-5)        -> major      (4th resolves down to 3rd)
      "maj"/"min"/"dim"/"aug"        -> unchanged
      "N"                              -> unchanged
    """
    if label == "N":
        return label
    # find the root (note name possibly with #) and the rest
    import re
    m = re.match(r"^([A-G]#?)(.*)$", label)
    if not m:
        return label
    root, suffix = m.groups()
    mapping = {
        "": "",        # major triad
        "m": "m",      # minor triad
        "maj7": "",    # Cmaj7  -> C
        "7": "",       # C7     -> C
        "m7": "m",     # Cm7    -> Cm
        "mMaj7": "m",  # CmMaj7 -> Cm
        "m7b5": "dim", # Cm7b5  -> Cdim
        "dim7": "dim", # Cdim7  -> Cdim
        "6": "",       # C6     -> C
        "m6": "m",     # Cm6    -> Cm
        "sus2": "",    # Csus2  -> C
        "sus4": "",    # Csus4  -> C
        "dim": "dim",  # unchanged
        "aug": "aug",  # unchanged
    }
    return root + mapping.get(suffix, suffix)  # unknown suffix: pass through


# ---------------------------------------------------------------------------
# Post-processing: merge short segments
# ---------------------------------------------------------------------------

def merge_short_segments(
    segments: list[dict], min_seconds: float = MIN_SEGMENT_SECONDS
) -> list[dict]:
    """Merge segments shorter than min_seconds into a neighbor.

    BTC emits frame-aligned boundaries (every ~0.093s); tiny slivers make
    the chord grid flicker. Strategy: repeatedly take the shortest segment
    below the threshold and merge it into whichever neighbor is longer
    (keeping that neighbor's chord), until no segment is too short.
    """
    import copy

    segs = [dict(s) for s in segments]  # defensive copy
    if not segs:
        return segs

    # first merge consecutive identical chords (exact duplicates)
    merged: list[dict] = [dict(segs[0])]
    for s in segs[1:]:
        if s["chord"] == merged[-1]["chord"]:
            merged[-1]["end"] = s["end"]
        else:
            merged.append(dict(s))

    # then absorb short segments into the longer neighbor
    changed = True
    while changed:
        changed = False
        for i, s in enumerate(merged):
            if s["end"] - s["start"] < min_seconds:
                # pick neighbor: previous if it's longer (or no next), else next
                prev = merged[i - 1] if i > 0 else None
                nxt = merged[i + 1] if i < len(merged) - 1 else None
                if prev is None and nxt is None:
                    continue  # single tiny segment: keep
                if nxt is None or (prev is not None and
                                   (prev["end"] - prev["start"]) >=
                                   (nxt["end"] - nxt["start"])):
                    # merge into previous: extend previous over this one
                    prev["end"] = s["end"]
                else:
                    nxt["start"] = s["start"]
                merged.pop(i)
                changed = True
                break
    return merged


# ---------------------------------------------------------------------------
# Main entry point (same contract as template engine's analyze())
# ---------------------------------------------------------------------------

def analyze(audio_path: str | Path) -> dict:
    """Run BTC chord recognition on an audio file. Same JSON as template."""
    audio_path = Path(audio_path)
    model = _get_model()

    raw = model.predict(str(audio_path))

    # 1. Harte -> display notation
    segments = [
        {"start": float(s["start"]), "end": float(s["end"]),
         "chord": harte_to_display(s["chord"])}
        for s in raw
    ]

    # 2. merge flickery short segments
    segments = merge_short_segments(segments)

    # 3. duration + audio for shared metadata (key via template engine's
    #    Krumhansl estimation, tempo via beat tracking -- BTC outputs neither)
    y, sr = librosa.load(str(audio_path), sr=22050, mono=True)
    duration = float(librosa.get_duration(y=y, sr=sr))

    from backend.chords import _estimate_key, SR_HZ, HOP_LENGTH, BPM_MIN, BPM_MAX
    from scipy import stats

    chroma = librosa.feature.chroma_cqt(y=y, sr=sr, hop_length=HOP_LENGTH)
    key = _estimate_key(chroma)

    prior = stats.lognorm(
        s=(BPM_MAX - BPM_MIN) / 120.0 / 2.0, scale=np.sqrt(BPM_MIN * BPM_MAX)
    )
    tempo, _ = librosa.beat.beat_track(
        y=y, sr=sr, hop_length=HOP_LENGTH, trim=False, prior=prior
    )
    tempo_val = float(np.atleast_1d(tempo)[0])

    return {
        "key": key,
        "tempo": round(tempo_val, 1),
        "duration": round(duration, 1),
        "chords": [
            {"start": round(s["start"], 2), "end": round(s["end"], 2),
             "chord": s["chord"]}
            for s in segments
        ],
        "engine": "btc",
    }

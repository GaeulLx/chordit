"""Compare the template and BTC chord engines side by side on one audio file.

Usage:
    python tools/compare.py path\\to\\song.mp3

Prints both chord timelines aligned by time (one line per boundary from either
engine), plus a summary: segment counts and how many seconds the two engines
disagree on (comparing simplified triad names so 7th/sus detail doesn't count
as disagreement).
"""

from __future__ import annotations

import sys
from pathlib import Path

# allow running from project root without installation
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from backend import btc, chords


def timeline(segments: list[dict]) -> list[tuple[float, float, str]]:
    """[(start, end, chord_simplified)] in seconds."""
    return [
        (s["start"], s["end"], btc.simplify_chord(s["chord"]))
        for s in segments
    ]


def chord_at(timeline: list[tuple], t: float) -> str:
    """Which chord is active at time t (simplified)."""
    for start, end, chord in timeline:
        if start <= t < end:
            return chord
    return "N"


def disagreement_seconds(tl_a: list[tuple], tl_b: list[tuple], duration: float) -> float:
    """Total seconds where the two engines name a different (simplified) chord.

    Sampled at 0.1s resolution: cheap and plenty accurate for a summary number.
    """
    step = 0.1
    t = 0.0
    bad = 0.0
    while t < duration:
        if chord_at(tl_a, t) != chord_at(tl_b, t):
            bad += step
        t += step
    return bad


def print_side_by_side(segs_a: list[dict], segs_b: list[dict]) -> None:
    """One row per boundary event from either engine, aligned by time."""
    events = []  # (time, label_a, label_b)
    ia, ib = 0, 0
    while ia < len(segs_a) or ib < len(segs_b):
        ta = segs_a[ia]["start"] if ia < len(segs_a) else float("inf")
        tb = segs_b[ib]["start"] if ib < len(segs_b) else float("inf")
        if ta <= tb:
            events.append(ta)
            ia += 1
        else:
            events.append(tb)
            ib += 1

    print(f"{'时间':>7}  {'模板引擎':<10} {'BTC 引擎':<10}")
    print("-" * 34)
    for t in events:
        ca = chord_at(timeline(segs_a), t)
        cb = chord_at(timeline(segs_b), t)
        mark = "" if ca == cb else "   <-- 不同"
        print(f"{t:7.2f}  {ca:<10} {cb:<10}{mark}")


def main() -> None:
    if len(sys.argv) < 2:
        print("用法: python tools/compare.py path\\to\\song.mp3")
        sys.exit(1)
    path = Path(sys.argv[1])
    if not path.exists():
        print(f"文件不存在: {path}")
        sys.exit(1)

    print(f"分析中: {path.name}")
    print("(1/2) 模板引擎…")
    r_tpl = chords.analyze(path)
    print(f"      {len(r_tpl['chords'])} 段, key={r_tpl['key']}")
    print("(2/2) BTC 引擎…")
    r_btc = btc.analyze(path)
    print(f"      {len(r_btc['chords'])} 段, key={r_btc['key']}")
    print()

    tl_a = timeline(r_tpl["chords"])
    tl_b = timeline(r_btc["chords"])
    dur = r_tpl["duration"]
    dis = disagreement_seconds(tl_a, tl_b, dur)

    print("=" * 60)
    print(f"段数:  模板 {len(r_tpl['chords'])} | BTC {len(r_btc['chords'])}")
    print(f"调性:  模板 {r_tpl['key']} | BTC {r_btc['key']}")
    print(f"总时长: {dur}s")
    print(f"不一致时长: {dis:.1f}s ({dis / max(dur, 1e-9):.0%})  [按简化三和弦比较]")
    print("=" * 60)
    print()

    print_side_by_side(r_tpl["chords"], r_btc["chords"])


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()

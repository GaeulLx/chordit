# Chordit

**Find the chords in any song, then play them.**

Chordit runs entirely on your machine. Paste a YouTube link or drop in an MP3,
and it detects the chords, lays them out on a timeline that follows the music
while you play it back, and gives you the practice tools to actually learn
them: loops, slow-down, transposing, capo helper, chord diagrams and live
MIDI keyboard feedback.

## Features

- **Chord recognition with two engines**
  - Template engine: librosa chroma + beat-synced template matching + Viterbi smoothing, with major/minor/7th/sus/dim/aug chord support
  - BTC engine: Bi-directional Transformer for Chord Recognition (ISMIR 2019), 170-chord vocabulary, runs on CPU
  - Switch with `CHORD_ENGINE` in `backend/chords.py`; the template engine is the automatic fallback
- **YouTube and file upload** — paste a link (yt-dlp downloads audio to cache) or drag & drop MP3/WAV; results are cached so reopening a song is instant
- **Song library** — analyzed songs are saved in a local SQLite database with per-song settings (calibration, transpose, capo, speed, loop), rename, search and delete
- **Practice tools**
  - A-B loop (buttons, shift+click on chords, or `[` / `]` / `L` keys)
  - Playback speed 0.5x–1.5x without pitch change
  - Transpose -6..+6 semitones (display only), sharp/flat spelling
  - Capo helper showing the shapes to actually play
  - Simplified-chords toggle (map 7ths/sus to triads)
- **MIDI keyboard input** (Chrome/Edge, Web MIDI API) — live note display on an on-screen piano, live chord detection with slash chords, sustain-pedal support
  - **Wait mode**: playback pauses at each chord until you play it correctly
  - **Play-along mode**: play during each chord's window, get graded green/red with an end-of-song accuracy summary
- **Chord diagrams** for guitar (open + movable barre shapes, multiple voicings), piano (highlighted keys with note names) and ukulele, with a live next-chord preview while playing

## Requirements

- Python 3.15 (developed and tested on 3.15.2, Windows 10/11)
- [ffmpeg](https://ffmpeg.org/download.html) installed and on PATH (YouTube audio extraction)
- Chrome or Edge (required for Web MIDI; the rest of the app works in any browser)

## Setup (Windows, cmd)

```bat
cd chorddd
python -m venv venv
venv\Scripts\activate
pip install -r requirements.txt
```

Optional but recommended on Windows — the smaller CPU-only PyTorch build:

```bat
pip install torch --index-url https://download.pytorch.org/whl/cpu
```

Run:

```bat
uvicorn backend.main:app --reload
```

Then open http://127.0.0.1:8000/ in your browser.

## Configuration

- **Chord engine**: open `backend/chords.py` and set
  `CHORD_ENGINE = "template"` (default) or `"btc"`.
  Other tuning constants (hop length, self-transition probability, seventh-chord
  penalty, no-chord threshold) are documented at the top of the same file.
- **Keep yt-dlp current**: YouTube changes its internals frequently; if
  downloads start failing, update it:

  ```bat
  pip install -U yt-dlp
  ```

## Troubleshooting

- **MIDI device not connecting** — close other apps that may hold the MIDI port
  (DAWs, piano teaching software), then click "Connect MIDI" again. Web MIDI
  requires Chrome/Edge.
- **yt-dlp failing / videos not downloading** — update yt-dlp
  (`pip install -U yt-dlp`). Age-restricted or login-required videos cannot be
  downloaded. Playlists are not supported; only single-video links.
- **ffmpeg not found** — make sure `ffmpeg -version` works in your terminal.
  YouTube audio extraction requires it.
- **Chords look wrong or out of sync** — use the "Chord Time Calibration"
  slider under the player; it is remembered per engine. Try the other engine
  (`CHORD_ENGINE`), and compare both with `python tools/compare.py song.mp3`.

## Known limitations

- Chord detection is not perfect. The template engine approximates complex
  chords (e.g. a Gmaj7 may show as G before enabling 7th support tuning), and
  minor keys can be reported as their relative major (they share the same
  notes). The two engines can disagree on the same song.
- The MIDI practice mode was developed with the on-screen keyboard
  simulation; it has not been tested against every real MIDI device.

## Personal use / copyright note

This project is for personal, educational use. You are responsible for the
content you download and for respecting copyright law and YouTube's Terms of
Service. Do not redistribute downloaded audio.

## Credits

- [BTC: Bi-directional Transformer for Chord Recognition](https://github.com/jayg996/BTC-ISMIR19)
  (ISMIR 2019) — model weights via the HuggingFace packaging
  `puar-playground/btc-chord`, pinned to revision
  `d436f2f664f5107cd987774279b8ce171846e376`
- [librosa](https://librosa.org/) — audio analysis
- [yt-dlp](https://github.com/yt-dlp/yt-dlp) — YouTube audio downloads
- [FastAPI](https://fastapi.tiangolo.com/) + uvicorn — the server

/* Chord diagrams: guitar / piano / ukulele SVG renderers.
 *
 * Loaded by index.html. Public API (window.ChordDiagrams):
 *   chordTones(name) -> ["C","E","G"]        (pitch-class names)
 *   guitarShapes(name) -> [{frets:[...], barre, baseFret}]
 *   ukuleleShapes(name) -> [...]
 *   renderDiagram(el, name, instrument, {small}) -- draws SVG into el
 *
 * Guitar shape policy:
 *   - built-in open-position table for common chords
 *   - movable E-shape / A-shape barre templates for everything else
 *   - 1-3 alternative voicings, browsable with next/prev
 */
(() => {
  "use strict";

  const SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const NOTE_TO_PC = { C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, F: 5,
                       "F#": 6, Gb: 6, G: 7, "G#": 8, Ab: 8, A: 9, "A#": 10, Bb: 10, B: 11 };

  // quality -> intervals from root
  const QUALITY = {
    "": [0, 4, 7], "m": [0, 3, 7], "dim": [0, 3, 6], "aug": [0, 4, 8],
    "7": [0, 4, 7, 10], "maj7": [0, 4, 7, 11], "m7": [0, 3, 7, 10],
    "m7b5": [0, 3, 6, 10], "dim7": [0, 3, 6, 9],
    "6": [0, 4, 7, 9], "m6": [0, 3, 7, 9],
    "sus2": [0, 2, 7], "sus4": [0, 5, 7], "mMaj7": [0, 3, 7, 11],
  };

  // ---------------------------------------------------------------------------
  // Chord tones
  // ---------------------------------------------------------------------------

  function parseChord(name) {
    const m = String(name).match(/^([A-G][#b]?)([^/]*)(?:\/([A-G][#b]?))?$/);
    if (!m) return null;
    const root = NOTE_TO_PC[m[1]];
    if (root === undefined) return null;
    return { root, quality: m[2] || "", bass: m[3] ? NOTE_TO_PC[m[3]] : null };
  }

  /** Pitch-class note names of the chord, root first. [] if unknown. */
  function chordTones(name) {
    const p = parseChord(name);
    if (!p) return [];
    const intervals = QUALITY[p.quality];
    if (!intervals) return [];
    return intervals.map(iv => SHARP[(p.root + iv) % 12]);
  }

  /**
   * Compact close-position voicing for piano display, MIDI note numbers.
   * Root lands near C3-C4; for slash chords the bass note is added one
   * octave below the root. Single pure function so the docked piano and the
   * MIDI practice target highlight can never disagree.
   * @param {string} name chord name, e.g. "C", "Am", "G/B"
   * @returns {number[]} MIDI notes, ascending; [] if unknown.
   */
  function chordVoicing(name) {
    const p = parseChord(name);
    if (!p) return [];
    const intervals = QUALITY[p.quality];
    if (!intervals) return [];
    // root MIDI note: the C3(48)..B3(59) octave
    const rootMidi = 48 + p.root;
    const notes = intervals.map(iv => rootMidi + iv);
    if (p.bass !== null && p.bass !== p.root) {
      // slash bass: same pitch class, placed below the root
      notes.unshift(rootMidi - 12 + ((p.bass - p.root + 12) % 12));
    }
    return notes.slice().sort((a, b) => a - b);
  }

  // ---------------------------------------------------------------------------
  // Guitar shapes
  // ---------------------------------------------------------------------------
  // frets arrays: 6 entries, low E (string 6) first. -1 = muted (x),
  // 0 = open. Numbers are absolute frets (baseFret = 1 unless barre).
  // barre: { fret, from, to } string indices (0 = low E).

  // open-position forms for the most common roots
  const OPEN_GUITAR = {
    "C":   { frets: [-1, 3, 2, 0, 1, 0] },
    "Cmaj7": { frets: [-1, 3, 2, 0, 0, 0] },
    "C7":  { frets: [-1, 3, 2, 3, 1, 0] },
    "Cm":  { frets: [-1, 3, 5, 5, 4, 3], barre: { fret: 3, from: 5, to: 1 } },
    "Csus2": { frets: [-1, 3, 0, 0, 1, 0] },
    "Csus4": { frets: [-1, 3, 3, 0, 1, 0] },
    "C6":  { frets: [-1, 3, 2, 2, 1, 0] },
    "Cdim":  { frets: [-1, 3, 2, 3, 2, -1] },
    "Caug":  { frets: [-1, 3, 2, 1, 1, -1] },
    "D":   { frets: [-1, -1, 0, 2, 3, 2] },
    "Dmaj7": { frets: [-1, -1, 0, 2, 0, 2] },
    "D7":  { frets: [-1, -1, 0, 2, 1, 2] },
    "Dm":  { frets: [-1, -1, 0, 2, 3, 1] },
    "Dm7": { frets: [-1, -1, 0, 2, 1, 1] },
    "Dsus2": { frets: [-1, -1, 0, 2, 3, 0] },
    "Dsus4": { frets: [-1, -1, 0, 2, 3, 3] },
    "D6":  { frets: [-1, -1, 0, 2, 0, 2] },
    "Ddim":  { frets: [-1, -1, 0, 1, 0, 1] },
    "E":   { frets: [0, 2, 2, 1, 0, 0] },
    "Emaj7": { frets: [0, 2, 1, 1, 0, 0] },
    "E7":  { frets: [0, 2, 0, 1, 0, 0] },
    "Em":  { frets: [0, 2, 2, 0, 0, 0] },
    "Em7": { frets: [0, 2, 0, 0, 0, 0] },
    "Esus4": { frets: [0, 2, 2, 2, 0, 0] },
    "Edim":  { frets: [0, 1, 2, 0, -1, -1] },
    "F":   { frets: [1, 3, 3, 2, 1, 1], barre: { fret: 1, from: 0, to: 5 } },
    "Fmaj7": { frets: [-1, -1, 3, 2, 1, 0] },
    "Fm":  { frets: [1, 3, 3, 1, 1, 1], barre: { fret: 1, from: 0, to: 5 } },
    "G":   { frets: [3, 2, 0, 0, 0, 3] },
    "G7":  { frets: [3, 2, 0, 0, 0, 1] },
    "Gm":  { frets: [3, 3, 5, 5, 3, 3], barre: { fret: 3, from: 0, to: 5 } },
    "A":   { frets: [-1, 0, 2, 2, 2, 0] },
    "Amaj7": { frets: [-1, 0, 2, 1, 2, 0] },
    "A7":  { frets: [-1, 0, 2, 0, 2, 0] },
    "Am":  { frets: [-1, 0, 2, 2, 1, 0] },
    "Am7": { frets: [-1, 0, 2, 0, 1, 0] },
    "Asus2": { frets: [-1, 0, 2, 2, 0, 0] },
    "Asus4": { frets: [-1, 0, 2, 2, 3, 0] },
    "A6":  { frets: [-1, 0, 2, 2, 2, 2] },
    "B":   { frets: [-1, 2, 4, 4, 4, 2], barre: { fret: 2, from: 5, to: 1 } },
    "B7":  { frets: [-1, 2, 1, 2, 0, 2] },
    "Bm":  { frets: [-1, 2, 4, 4, 3, 2], barre: { fret: 2, from: 5, to: 1 } },
    "Bm7": { frets: [-1, 2, 0, 2, 0, 2] },
  };

  // movable barre templates. relative intervals; root at fret f.
  // E-shape: root on 6th string (low E). frets relative to f:
  const E_SHAPE = {
    "":   { rel: [0, 2, 2, 1, 0, 0] },      // major
    "m":  { rel: [0, 2, 2, 0, 0, 0] },
    "7":  { rel: [0, 2, 0, 1, 0, 0] },
    "m7": { rel: [0, 2, 0, 0, 0, 0] },
    "maj7": { rel: [0, 2, 1, 1, 0, 0] },
    "m7b5": { rel: [0, 1, 0, 0, -1, -1] },  // approx: m7b5 shape
    "dim":  { rel: [0, 1, 2, 0, -1, -1] },
    "sus4": { rel: [0, 2, 2, 2, 0, 0] },
    "sus2": { rel: [0, 2, 4, 4, 0, 0] },
    "6":  { rel: [0, 2, 2, 1, 2, 0] },
    "aug":  { rel: [0, 3, 2, 1, 1, 0] },
  };
  // A-shape: root on 5th string (A). string 6 muted or same root at f-5+...
  const A_SHAPE = {
    "":   { rel: [-1, 0, 2, 2, 2, 0] },
    "m":  { rel: [-1, 0, 2, 2, 1, 0] },
    "7":  { rel: [-1, 0, 2, 0, 2, 0] },
    "m7": { rel: [-1, 0, 2, 0, 1, 0] },
    "maj7": { rel: [-1, 0, 2, 1, 2, 0] },
    "dim":  { rel: [-1, 0, 1, 2, 1, 0] },
    "sus2": { rel: [-1, 0, 2, 2, 0, 0] },
    "sus4": { rel: [-1, 0, 2, 2, 3, 0] },
    "6":  { rel: [-1, 0, 2, 2, 2, 2] },
    "aug":  { rel: [-1, 0, 3, 2, 2, 0] },
  };

  const GUITAR_OPEN_PC = { 6: 4, 5: 9, 4: 2, 3: 7, 2: 11, 1: 4 };  // EADGBE

  // translate a movable shape to a root pitch class
  function movableShape(shape, rootPc, rootString) {
    // find the fret where the root sits on that string
    const openPc = GUITAR_OPEN_PC[rootString];
    const rootFret = ((rootPc - openPc) % 12 + 12) % 12;
    const f = rootFret === 0 ? 12 : rootFret;  // avoid fret 0 "barre"
    const frets = shape.rel.map((v, i) => v === -1 ? -1 : v + f);
    return {
      frets,
      barre: { fret: f, from: rootString === 6 ? 0 : 1,
               to: rootString === 6 ? 5 : 5 },
      baseFret: 1,
    };
  }

  /** Guitar shapes for a chord name; 1-3 alternatives. */
  function guitarShapes(name) {
    const p = parseChord(name);
    if (!p) return [];
    const label = SHARP[p.root] + p.quality;

    const out = [];
    if (OPEN_GUITAR[label]) out.push({ ...OPEN_GUITAR[label], baseFret: 1 });

    // movable shapes for quality (both E and A)
    if (E_SHAPE[p.quality] !== undefined && !out.length) {
      out.push(movableShape(E_SHAPE[p.quality], p.root, 6));
    }
    if (A_SHAPE[p.quality] !== undefined) {
      const s = movableShape(A_SHAPE[p.quality], p.root, 5);
      if (!out.some(o => JSON.stringify(o.frets) === JSON.stringify(s.frets))) {
        out.push(s);
      }
    }
    if (!out.length && E_SHAPE[p.quality] !== undefined) {
      out.push(movableShape(E_SHAPE[p.quality], p.root, 6));
    }
    return out.slice(0, 3);
  }

  // ---------------------------------------------------------------------------
  // Ukulele shapes (GCEA tuning: strings 4=G, 3=C, 2=E, 1=A, low-to-high;
  // we store frets arrays in the order [G, C, E, A])
  // ---------------------------------------------------------------------------

  const OPEN_UKE = {
    "C":   { frets: [0, 0, 0, 3] },
    "Cm":  { frets: [0, 3, 3, 3], barre: { fret: 3, from: 1, to: 3 } },
    "C7":  { frets: [0, 0, 0, 1] },
    "Cmaj7": { frets: [0, 0, 0, 2] },
    "D":   { frets: [2, 2, 1, 0] },
    "Dm":  { frets: [2, 2, 1, 0] },  // same as D? no: Dm = [2,2,1,0] is D6...
    "Dm7": { frets: [2, 2, 1, 3] },
    "E":   { frets: [1, 4, 0, 2] },
    "Em":  { frets: [0, 4, 3, 2] },
    "E7":  { frets: [1, 2, 0, 2] },
    "F":   { frets: [2, 0, 1, 0] },
    "Fm":  { frets: [1, 3, 1, 1], barre: { fret: 1, from: 0, to: 3 } },
    "G":   { frets: [0, 2, 3, 2] },
    "G7":  { frets: [0, 2, 1, 2] },
    "Gm":  { frets: [0, 2, 3, 1] },
    "A":   { frets: [2, 1, 0, 0] },
    "Am":  { frets: [2, 0, 0, 0] },
    "A7":  { frets: [0, 1, 0, 0] },
    "Am7": { frets: [0, 0, 0, 0] },
    "B":   { frets: [2, 3, 2, 2], barre: { fret: 2, from: 0, to: 3 } },
    "Bm":  { frets: [2, 2, 2, 2], barre: { fret: 2, from: 0, to: 3 } },
    "B7":  { frets: [2, 1, 2, 0] },
    "Bmaj7": { frets: [2, 1, 2, 3] },
  };
  // Dm correction (GCEA): Dm = A D F: G-string 2 (A), C 2 (D), E 1 (F), A 0 (A)
  OPEN_UKE["Dm"] = { frets: [2, 2, 1, 0] };
  // that IS the same as D... no: D = D F# A -> [2,2,2,0]. Fix:
  OPEN_UKE["D"] = { frets: [2, 2, 2, 0] };

  // ukulele movable shapes (root on E string or A string)
  const UKE_OPEN_PC = { 4: 7, 3: 0, 2: 4, 1: 9 };  // G C E A
  const UKE_E_SHAPE = {   // root on E string (index 2 of [G,C,E,A])
    "": [0, 0, 0, 3], "m": [0, 0, 0, 1], "7": [0, 0, 0, 1],
    "m7": [0, 0, 0, 1], "maj7": [0, 0, 0, 2],
  };
  const UKE_A_SHAPE = {   // root on A string (index 3)
    "": [-1, 2, 1, 0], "m": [-1, 2, 0, 0], "7": [-1, 1, 0, 0],
    "m7": [-1, 0, 0, 0], "maj7": [-1, 2, 1, 0],
  };

  function ukeMovable(shape, rootPc, rootIdx) {
    const openPc = UKE_OPEN_PC[rootIdx === 2 ? 2 : 1];
    // root fret relative to the root string's open pc
    const rootStringPc = rootIdx === 2 ? 4 : 9;  // E or A string pc
    const f = ((rootPc - rootStringPc) % 12 + 12) % 12;
    const base = f === 0 ? 1 : f;
    const frets = shape.map((v, i) => {
      if (v === -1) return -1;
      // shift the whole shape so the root lands on fret f
      return v + base - shape[rootIdx];
    });
    return { frets, baseFret: base > 4 ? base - 2 : 1 };
  }

  function ukuleleShapes(name) {
    const p = parseChord(name);
    if (!p) return [];
    const label = SHARP[p.root] + p.quality;
    const out = [];
    if (OPEN_UKE[label]) out.push({ ...OPEN_UKE[label], baseFret: 1 });
    // movable alternatives
    const eShape = UKE_E_SHAPE[p.quality];
    const aShape = UKE_A_SHAPE[p.quality];
    if (aShape) {
      const s = ukeMovable(aShape, p.root, 3);
      if (!out.some(o => JSON.stringify(o.frets) === JSON.stringify(s.frets))) out.push(s);
    }
    if (eShape && !out.length) {
      out.push(ukeMovable(eShape, p.root, 2));
    }
    return out.slice(0, 2);
  }

  // ---------------------------------------------------------------------------
  // SVG renderers
  // ---------------------------------------------------------------------------

  const SVGNS = "http://www.w3.org/2000/svg";

  function el(tag, attrs, parent) {
    const e = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v);
    if (parent) parent.appendChild(e);
    return e;
  }

  /** Fretboard diagram (guitar or ukulele). */
  function renderFretboard(svg, shape, nStrings, opts = {}) {
    svg.innerHTML = "";
    const small = !!opts.small;
    const S = small ? 0.6 : 1;
    const nut = shape.baseFret === 1;
    // layout: 1 string spacing per column
    const W = 30 * (nStrings) + 30, H = 130 * S + 34;
    const x0 = 12, y0 = 26;
    const dx = (W - 24) / nStrings;
    const dy = 20 * S + 2;   // fret spacing
    const nFrets = 5;
    const frets = shape.frets;
    // min/max played fret
    const played = frets.filter(f => f > 0);
    const maxF = played.length ? Math.max(...played) : 1;

    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.style.maxWidth = small ? "130px" : "240px";

    // strings (vertical lines)
    for (let i = 0; i < nStrings; i++) {
      el("line", { x1: x0 + i * dx, y1: y0, x2: x0 + i * dx, y2: y0 + nFrets * dy,
                   stroke: "#9aa0a6", "stroke-width": 1 * S }, svg);
    }
    // frets (horizontal lines); nut thicker
    for (let f = 0; f <= nFrets; f++) {
      el("line", { x1: x0, y1: y0 + f * dy, x2: x0 + (nStrings - 1) * dx,
                   y2: y0 + f * dy, stroke: "#9aa0a6",
                   "stroke-width": (f === 0 && nut) ? 4 * S : 1 * S }, svg);
    }
    // fret number label when diagram starts above fret 1
    if (!nut) {
      el("text", { x: 4, y: y0 + dy - 4, class: "dg-label" }, svg)
        .textContent = String(shape.baseFret);
    }
    // barre
    if (shape.barre) {
      const b = shape.barre;
      const y = y0 + (b.fret - shape.baseFret + 0.5) * dy;
      el("line", {
        x1: x0 + Math.min(b.from, b.to) * dx, y1: y,
        x2: x0 + Math.max(b.from, b.to) * dx, y2: y,
        stroke: "#4f9cff", "stroke-width": 9 * S, "stroke-linecap": "round",
        opacity: 0.9,
      }, svg);
    }
    // dots / open / muted markers
    for (let i = 0; i < nStrings; i++) {
      const f = frets[i];
      const cx = x0 + i * dx;
      if (f === -1) {
        // muted: x above nut
        el("text", { x: cx, y: y0 - 8, "text-anchor": "middle", class: "dg-top" }, svg)
          .textContent = "×";
      } else if (f === 0) {
        el("circle", { cx, cy: y0 - 12 * S - 2, r: 4.5 * S, fill: "none",
                       stroke: "#4f9cff", "stroke-width": 1.5 * S }, svg);
      } else {
        const cy = y0 + (f - shape.baseFret + 0.5) * dy;
        el("circle", { cx, cy, r: 8 * S, fill: "#4f9cff" }, svg);
      }
    }
  }

  /** Piano keyboard with chord tones highlighted. */
  const PIANO_ROOT = 48;  // C3
  function renderPiano(svg, tones, opts = {}) {
    svg.innerHTML = "";
    const small = !!opts.small;
    const S = small ? 0.55 : 1;
    // two octaves C3..B4
    const isBlack = pc => [1, 3, 6, 8, 10].includes(pc);
    const pcs = tones.map(t => NOTE_TO_PC[t]).filter(v => v !== undefined);
    const pcSet = new Set(pcs);

    const WW = 26 * S, WH = 92 * S, BW = 16 * S, BH = 56 * S;
    const whites = [];
    for (let pc = 0; pc < 24; pc++) {
      if (!isBlack(pc % 12)) whites.push(PIANO_ROOT + pc);
    }
    const W = whites.length * WW, H = WH;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.style.maxWidth = small ? "260px" : "480px";

    let x = 0;
    const drawn = new Set();
    for (let n = PIANO_ROOT; n < PIANO_ROOT + 24; n++) {
      const pc = n % 12;
      if (isBlack(pc)) continue;
      const on = pcSet.has(pc);
      const r = el("rect", { x: x + 0.5, y: 0, width: WW - 1, height: WH,
                             fill: on ? "#4f9cff" : "#e8eaed",
                             stroke: "#2d3138" }, svg);
      // label C notes (small only)
      if (pc === 0) {
        el("text", { x: x + WW / 2, y: WH - 5, "text-anchor": "middle",
                     class: "dg-label" }, svg).textContent = "C";
      }
      if (on && !small) {
        el("text", { x: x + WW / 2, y: WH - 18, "text-anchor": "middle",
                     class: "dg-notename" }, svg).textContent = SHARP[pc];
      }
      x += WW;
    }
    // black keys
    let wx = 0;
    for (let n = PIANO_ROOT; n < PIANO_ROOT + 24; n++) {
      const pc = n % 12;
      if (!isBlack(pc)) { continue; }
      const on = pcSet.has(pc);
      el("rect", { x: wx - BW / 2, y: 0, width: BW, height: BH,
                   fill: on ? "#2f6dc9" : "#26292e", stroke: "#14161a" }, svg);
      if (on && !small) {
        el("text", { x: wx, y: BH - 6, "text-anchor": "middle",
                     class: "dg-notename-b" }, svg).textContent = SHARP[pc];
      }
      wx += WW;  // advance only... wait, black keys sit between whites
    }
    // fix: black keys positioned after each white that PRECEDES them
    svg.querySelectorAll("rect").forEach(r => r.remove());
    // redraw properly
    x = 0;
    for (let n = PIANO_ROOT; n < PIANO_ROOT + 24; n++) {
      const pc = n % 12;
      if (isBlack(pc)) continue;
      const on = pcSet.has(pc);
      el("rect", { x: x + 0.5, y: 0, width: WW - 1, height: WH,
                   fill: on ? "#4f9cff" : "#e8eaed", stroke: "#2d3138" }, svg);
      if (pc === 0) {
        el("text", { x: x + WW / 2, y: WH - 5, "text-anchor": "middle",
                     class: "dg-label" }, svg).textContent = "C";
      }
      if (on && !small) {
        el("text", { x: x + WW / 2, y: WH - 18, "text-anchor": "middle",
                     class: "dg-notename" }, svg).textContent = SHARP[pc];
      }
      // black key after this white?
      const next = n + 1;
      const npc = next % 12;
      if (next < PIANO_ROOT + 24 && isBlack(npc)) {
        const non = pcSet.has(npc);
        el("rect", { x: x + WW - BW / 2, y: 0, width: BW, height: BH,
                     fill: non ? "#2f6dc9" : "#26292e", stroke: "#14161a" }, svg);
        if (non && !small) {
          el("text", { x: x + WW, y: BH - 6, "text-anchor": "middle",
                       class: "dg-notename-b" }, svg).textContent = SHARP[npc];
        }
      }
      x += WW;
    }
  }

  /** Render a chord diagram into an SVG element. */
  function renderDiagram(svg, name, instrument, opts = {}) {
    const tones = chordTones(name);
    if (instrument === "piano") {
      if (tones.length) renderPiano(svg, tones, opts);
      else renderFallbackText(svg, name, opts);
      return;
    }
    const shapes = instrument === "guitar" ? guitarShapes(name) : ukuleleShapes(name);
    if (shapes.length && shapes[opts.voicing || 0]) {
      renderFretboard(svg, shapes[opts.voicing || 0],
                      instrument === "guitar" ? 6 : 4, opts);
    } else {
      renderFallbackText(svg, name, opts);
    }
  }

  function renderFallbackText(svg, name, opts) {
    svg.innerHTML = "";
    const tones = chordTones(name);
    const text = tones.length ? tones.join(" – ") : "未知和弦";
    svg.setAttribute("viewBox", "0 0 200 40");
    svg.style.maxWidth = opts.small ? "130px" : "200px";
    el("text", { x: 100, y: 25, "text-anchor": "middle", class: "dg-fallback" }, svg)
      .textContent = text;
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------
  window.ChordDiagrams = {
    chordTones, chordVoicing, guitarShapes, ukuleleShapes, renderDiagram, parseChord,
  };
})();

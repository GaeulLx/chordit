/* MIDI input panel: Web MIDI connection, live note display, chord detection.
 *
 * Loaded by index.html (plain <script> tag, no build step).
 * Exposes window.MidiPanel.init() once; everything else is internal.
 *
 * Simulation: clicking the on-screen keys calls the SAME noteOn/noteOff
 * handlers as real MIDI messages, so the display + chord detection code
 * path is identical with or without a piano.
 */
(() => {
  "use strict";

  // Public API object -- created up front so later assignments can extend it.
  window.MidiPanel = {};

  // ---------------------------------------------------------------------------
  // Pure chord detection — same vocabulary as the app (triads + 7ths + sus)
  // ---------------------------------------------------------------------------

  const NOTE_NAMES_SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

  // quality -> intervals (semitones from root)
  const CHORD_SHAPES = [
    ["",        [0, 4, 7]],          // major
    ["m",       [0, 3, 7]],          // minor
    ["dim",     [0, 3, 6]],          // diminished
    ["aug",     [0, 4, 8]],          // augmented
    ["sus2",    [0, 2, 7]],          // suspended 2nd
    ["sus4",    [0, 5, 7]],          // suspended 4th
    ["6",       [0, 4, 7, 9]],       // major 6
    ["7",       [0, 4, 7, 10]],      // dominant 7
    ["maj7",    [0, 4, 7, 11]],      // major 7
    ["m7",      [0, 3, 7, 10]],      // minor 7
    ["m7b5",    [0, 3, 6, 10]],      // half-diminished
    ["dim7",    [0, 3, 6, 9]],       // diminished 7
    ["m6",      [0, 3, 7, 9]],       // minor 6
    ["mMaj7",   [0, 3, 7, 11]],      // minor-major 7
  ];

  /**
   * Detect a chord from held MIDI note numbers.
   * @param {number[]} midiNotes - MIDI note numbers (60 = C4) currently held.
   * @returns {{name: string, root: number, quality: string, bass: number,
   *            pitchClasses: number[], notesText: string}}
   *   name: display name ("C", "Am", "C/E", …), "-" if <2 notes,
   *   "" (empty) if no unique match; notesText always describes the held notes.
   */
  function detectChord(midiNotes) {
    const notes = [...midiNotes].sort((a, b) => a - b);
    const bass = notes.length ? notes[0] : null;
    const pcs = [...new Set(notes.map(n => n % 12))];  // pitch classes

    if (notes.length < 2) {
      return { name: "-", root: null, quality: "", bass, pitchClasses: pcs,
               notesText: notes.map(noteName).join(" ") };
    }

    // Try every pitch class as the root, match the FULL set against shapes.
    // Require the shape's intervals to be exactly the held set (no missing,
    // no extra) so "C+E+G+B" isn't also read as some other 4-note chord.
    const matches = [];
    for (const root of pcs) {
      const rel = new Set(pcs.map(p => (p - root + 12) % 12));
      for (const [quality, intervals] of CHORD_SHAPES) {
        const shape = new Set(intervals);
        if (rel.size !== shape.size) continue;
        let ok = true;
        for (const iv of shape) if (!rel.has(iv)) { ok = false; break; }
        if (ok) matches.push({ root, quality, intervals });
      }
    }

    const notesText = notes.map(noteName).join(" ");

    if (matches.length === 0) {
      return { name: "", root: null, quality: "", bass, pitchClasses: pcs, notesText };
    }

    // Rank: prefer the match whose root IS the bass (root position), then
    // fewer notes, then earlier entry in CHORD_SHAPES (maj/min before exotic).
    const bassPc = bass % 12;
    matches.sort((a, b) => {
      const aRoot = a.root === bassPc ? 0 : 1;
      const bRoot = b.root === bassPc ? 0 : 1;
      if (aRoot !== bRoot) return aRoot - bRoot;
      if (a.intervals.length !== b.intervals.length)
        return a.intervals.length - b.intervals.length;
      return CHORD_SHAPES.findIndex(s => s[1] === a.intervals) -
             CHORD_SHAPES.findIndex(s => s[1] === b.intervals);
    });

    const m = matches[0];
    const name = NOTE_NAMES_SHARP[m.root] + m.quality +
                 (m.root === bassPc ? "" : "/" + NOTE_NAMES_SHARP[bassPc]);
    return { name, root: m.root, quality: m.quality, bass, pitchClasses: pcs, notesText };
  }

  function noteName(midi) {
    return NOTE_NAMES_SHARP[midi % 12] + (Math.floor(midi / 12) - 1);
  }

  // ---------------------------------------------------------------------------
  // Chord matching (practice mode) -- pure function
  // ---------------------------------------------------------------------------

  /**
   * Does the player's held notes match the target chord?
   *
   * @param {string} targetName - display name, e.g. "C", "Am", "F#m7", "Bm/E", "N"
   *   (the DISPLAYED chord: transpose + simplify already applied by the caller;
   *   slash bass is parsed but ignored for matching -- we compare by pitch class
   *   and inversion/octave don't matter on piano practice)
   * @param {number[]} playedNotes - MIDI note numbers currently held
   * @param {"strict"|"lenient"} mode
   *   strict: played pitch classes must EQUAL the target's set
   *   lenient: must contain root + third (or the sus note for sus chords);
   *   extra notes allowed; the 7th of 7th chords is optional
   * @returns {{ok: boolean, reason: string}}
   *   ok: matched; reason: human-readable explanation for misses
   */
  function matchChord(targetName, playedNotes, mode) {
    if (targetName === "N" || !targetName) {
      return { ok: false, reason: "N 段落（无和弦，跳过）" };
    }
    // parse: root + quality (ignore "/bass")
    const m = String(targetName).match(/^([A-G]#?)([^/]*)/);
    if (!m) return { ok: false, reason: "无法解析目标和弦" };
    const NOTE_TO_PC = { C: 0, "C#": 1, D: 2, "D#": 3, E: 4, F: 5, "F#": 6,
                         G: 7, "G#": 8, A: 9, "A#": 10, B: 11 };
    const root = NOTE_TO_PC[m[1]];
    const quality = m[2];
    if (root === undefined) return { ok: false, reason: "无法解析根音" };

    // interval template for the quality
    const Q = {
      "": [0, 4, 7], "m": [0, 3, 7], "dim": [0, 3, 6], "aug": [0, 4, 8],
      "sus2": [0, 2, 7], "sus4": [0, 5, 7],
      "6": [0, 4, 7, 9], "m6": [0, 3, 7, 9],
      "7": [0, 4, 7, 10], "maj7": [0, 4, 7, 11], "m7": [0, 3, 7, 10],
      "mMaj7": [0, 3, 7, 11], "m7b5": [0, 3, 6, 10], "dim7": [0, 3, 6, 9],
    };
    const intervals = Q[quality];
    if (!intervals) return { ok: false, reason: `未知和弦后缀: ${quality}` };

    const targetPcs = intervals.map(iv => (root + iv) % 12);
    const played = [...new Set(playedNotes.map(n => n % 12))];  // pitch classes

    if (played.length === 0) {
      return { ok: false, reason: "尚未按键" };
    }

    // required notes per mode
    if (mode === "strict") {
      const tset = new Set(targetPcs);
      const pset = new Set(played);
      const missing = targetPcs.filter(p => !pset.has(p));
      const extra = played.filter(p => !tset.has(p));
      if (missing.length === 0 && extra.length === 0) return { ok: true, reason: "" };
      if (missing.length) return { ok: false, reason: `缺少音: ${missing.map(pcName).join(" ")}` };
      return { ok: false, reason: `多余音: ${extra.map(pcName).join(" ")}` };
    }

    // lenient: root + third (or sus note); 7th optional for 7th chords
    const third = intervals[1];  // 3, 4, or the sus interval (2/5)
    const required = new Set([root, (root + third) % 12]);
    const missing = [...required].filter(p => !played.includes(p));
    if (missing.length) {
      return { ok: false, reason: `缺少音: ${missing.map(pcName).join(" ")}` };
    }
    return { ok: true, reason: "" };
  }

  function pcName(pc) {
    return NOTE_NAMES_SHARP[pc];
  }

  // Export for tests
  const _testables = { detectChord, matchChord, noteName };

  // ---------------------------------------------------------------------------
  // DOM + state
  // ---------------------------------------------------------------------------

  let midiAccess = null;
  let activeInput = null;        // selected MIDIInput
  let selectedDeviceId = null;   // remembered in localStorage
  const heldNotes = new Set();   // physically held keys
  const sustained = new Set();   // kept sounding by the pedal
  let pedalDown = false;
  const noteListeners = [];   // docked-piano subscribers (called from render)
  let windowPointerBound = false;  // makeKeyboard's window listener, once

  // ---------------------------------------------------------------------------
  // DOM helpers -- all elements are created by init() into #midiPanel
  // ---------------------------------------------------------------------------

  const PANEL = {};  // filled by init()

  function midiSupported() {
    return "requestMIDIAccess" in navigator;
  }

  // compact controls (e.g. the Focus view) mirror the SAME connection state
  const compactControls = [];

  function status(text, kind) {
    if (PANEL.status) {   // init() may not have run yet (compact-only use)
      PANEL.status.textContent = text;
      PANEL.status.className = "midi-status " + (kind || "");
    }
    for (const c of compactControls) {
      c.statusEl.textContent = text;
      c.statusEl.className = "midi-status " + (kind || "");
    }
  }

  function syncCompact() {
    // reflect current connection into all compact controls
    let deviceText = "(未连接)";
    if (activeInput) deviceText = activeInput.name || activeInput.id;
    for (const c of compactControls) {
      c.deviceEl.textContent = deviceText;
      c.connectBtn.textContent = activeInput ? "断开" : "连接 MIDI";
    }
  }

  function refreshDeviceList() {
    if (!midiAccess) return;
    const inputs = [...midiAccess.inputs.values()];
    // compact-only mode (init() not run yet): skip the panel DOM updates
    if (PANEL.deviceSel) {
      PANEL.deviceSel.innerHTML = "";
      if (inputs.length === 0) {
        const opt = document.createElement("option");
        opt.textContent = "(没有检测到 MIDI 设备)";
        opt.value = "";
        PANEL.deviceSel.appendChild(opt);
        PANEL.deviceSel.disabled = true;
      } else {
        PANEL.deviceSel.disabled = false;
        for (const inp of inputs) {
          const opt = document.createElement("option");
          opt.value = inp.id;
          opt.textContent = inp.name || inp.id;
          PANEL.deviceSel.appendChild(opt);
        }
        // show the current selection
        if (activeInput && inputs.some(i => i.id === activeInput.id)) {
          PANEL.deviceSel.value = activeInput.id;
        }
      }
    }
    // auto-reconnect to remembered device if present and nothing is active
    const remembered = localStorage.getItem("midiDeviceId");
    if (!activeInput && remembered && inputs.some(i => i.id === remembered)) {
      connectTo(remembered);
    } else if (activeInput) {
      if (!inputs.some(i => i.id === activeInput.id)) {
        // our device was unplugged
        disconnectInput();
        status("设备已断开，请重新选择", "");
        syncCompact();
      }
    }
    setDiag(inputs);
  }

  function connectTo(id) {
    if (!midiAccess) return;
    const inp = midiAccess.inputs.get(id);
    if (!inp) return;
    disconnectInput();
    activeInput = inp;
    inp.onmidimessage = onMidiMessage;
    selectedDeviceId = id;
    localStorage.setItem("midiDeviceId", id);
    status(`已连接：${inp.name || inp.id}`, "ok");
    syncCompact();
  }

  function disconnectCompact() {
    // user pressed 断开 on a compact control: drop the connection but keep
    // the device remembered for quick reconnect
    disconnectInput();
    status("已断开", "");
    syncCompact();
  }

  function disconnectInput() {
    if (activeInput) activeInput.onmidimessage = null;
    activeInput = null;
  }

  function onMidiMessage(ev) {
    const [cmd, note, velocity] = ev.data;
    const type = cmd & 0xf0;
    if (type === 0x90 && velocity > 0) {
      noteOn(note);
    } else if (type === 0x80 || (type === 0x90 && velocity === 0)) {
      noteOff(note);
    } else if (type === 0xb0 && note === 64) {
      // sustain pedal
      pedalDown = velocity >= 64;
      if (!pedalDown) {
        sustained.clear();
        render();
      }
    }
  }

  // --- the single note on/off code path (also used by simulation clicks) ---
  // set on ANY noteOn (real MIDI or on-screen keyboard): once true, wait
  // mode may pause playback even without a connected device
  let keyboardEverUsed = false;

  function noteOn(note) {
    keyboardEverUsed = true;
    heldNotes.add(note);
    if (pedalDown) sustained.add(note);
    render();
  }

  function noteOff(note) {
    heldNotes.delete(note);
    if (!pedalDown) sustained.delete(note);
    // with pedal down, the note keeps sounding (stays in `sustained`)
    render();
  }

  // ---------------------------------------------------------------------------
  // Piano rendering (SVG)
  // ---------------------------------------------------------------------------

  const KEY_RANGES = { 49: [48, 84], 61: [36, 96], 76: [28, 103], 88: [21, 108] };
  let keyboardSize = parseInt(localStorage.getItem("midiKeyboardSize") || "61", 10);
  let keyEls = new Map();  // midi note -> svg element

  /**
   * Build an SVG piano keyboard into `svg`. Shared factory: the MIDI panel's
   * interactive keyboard AND the docked chord-piano use the same renderer.
   * @param {SVGElement} svg target
   * @param {{onKeyDown?: (n:number)=>void, onKeyDownUp?: (n:number)=>void,
   *          interactive?: boolean}} opts  pointer events (simulation path)
   * @returns {Map<number, Element>} midi note -> rect element
   */
  function makeKeyboard(svg, opts = {}) {
    const [lo, hi] = KEY_RANGES[keyboardSize] || KEY_RANGES[61];
    const whiteKeys = [];
    for (let n = lo; n <= hi; n++) if (!isBlack(n)) whiteKeys.push(n);
    const WW = 24, WH = 100, BW = 14, BH = 62;
    const width = whiteKeys.length * WW;

    svg.innerHTML = "";
    const els = new Map();

    const svgNS = "http://www.w3.org/2000/svg";
    let wx = 0;
    for (const n of whiteKeys) {
      const r = document.createElementNS(svgNS, "rect");
      r.setAttribute("x", wx); r.setAttribute("y", 0);
      r.setAttribute("width", WW - 1); r.setAttribute("height", WH);
      r.setAttribute("class", "key key-white");
      r.dataset.note = n;
      svg.appendChild(r);
      els.set(n, r);
      if (n % 12 === 0) {
        const t = document.createElementNS(svgNS, "text");
        t.setAttribute("x", wx + WW / 2); t.setAttribute("y", WH - 6);
        t.setAttribute("class", "key-label");
        t.textContent = noteName(n);
        svg.appendChild(t);
      }
      wx += WW;
    }
    for (let n = lo; n <= hi; n++) {
      if (!isBlack(n)) continue;
      const px = whiteX(n, lo, whiteKeys);
      const r = document.createElementNS(svgNS, "rect");
      r.setAttribute("x", px - BW / 2); r.setAttribute("y", 0);
      r.setAttribute("width", BW); r.setAttribute("height", BH);
      r.setAttribute("class", "key key-black");
      r.dataset.note = n;
      svg.appendChild(r);
      els.set(n, r);
    }
    svg.setAttribute("viewBox", `0 0 ${width} ${WH}`);
    svg.style.maxWidth = "100%";

    // optional interactive keys (same code path as real MIDI input)
    if (opts.interactive && !windowPointerBound) {
      windowPointerBound = true;  // one window listener forever (re-inits leak)
      let simNote = null;
      svg.onpointerdown = e => {
        const t = e.target.dataset && e.target.dataset.note;
        if (t === undefined) return;
        simNote = parseInt(t, 10);
        noteOn(simNote);
      };
      window.addEventListener("pointerup", () => {
        if (simNote !== null) { noteOff(simNote); simNote = null; }
      });
    } else if (opts.interactive) {
      // re-init: rebind only the pointerdown on this (new) svg
      let simNote = null;
      svg.onpointerdown = e => {
        const t = e.target.dataset && e.target.dataset.note;
        if (t === undefined) return;
        simNote = parseInt(t, 10);
        noteOn(simNote);
      };
    }
    return els;
  }

  function buildKeyboard() {
    keyEls = makeKeyboard(PANEL.svg, { interactive: true });
  }

  function isBlack(n) {
    return [1, 3, 6, 8, 10].includes(n % 12);
  }

  // x position of the white key to the LEFT of black key n
  function whiteX(n, lo, whiteKeys) {
    // count white keys below n
    let count = 0;
    for (let w = lo; w < n; w++) if (!isBlack(w)) count++;
    return count * 24;  // boundary between white[count-1] and white[count]
  }

  // ---------------------------------------------------------------------------
  // Render held notes + chord
  // ---------------------------------------------------------------------------

  function render() {
    // sounding = physically held OR sustained by pedal
    const sounding = new Set([...heldNotes, ...sustained]);
    if (PANEL.chordEl) {  // init() not run yet (unit-test harness): skip DOM
      for (const [n, el] of keyEls) {
        const pc = n % 12;
        const isTarget = practice.targetHighlight.has(pc);
        const isOn = sounding.has(n);
        el.classList.toggle("key-on", isOn);
        el.classList.toggle("key-target", isTarget && !isOn);
      }
      const notes = [...sounding];
      const det = detectChord(notes);
      PANEL.chordEl.textContent = det.name === "" ? det.notesText : det.name;
      PANEL.chordEl.classList.toggle("no-match", det.name === "");
      PANEL.notesEl.textContent = notes.length
        ? notes.sort((a, b) => a - b).map(noteName).join("  ")
        : "（未按任何键）";
    }
    practiceOnNotes();
    // notify docked-piano subscribers (held notes changed)
    for (const fn of noteListeners) fn(sounding);
  }

  // ---------------------------------------------------------------------------
  // Practice mode (Phase 9): wait mode + play-along mode
  // ---------------------------------------------------------------------------

  const practice = {
    mode: "off",          // "off" | "wait" | "along"
    matchMode: "lenient",
    latencyMs: 0,         // MIDI input latency compensation
    // state shared with the app page (set via window.MidiPanel hooks):
    songSegments: null,   // DISPLAYED segments [{start, end, chord}] (simplified+transposed)
    getAudioTime: null,   // () => currentTime in seconds
    pauseAudio: null, resumeAudio: null, seekAudio: null,
    lastSegIdx: -1,
    // wait mode:
    waiting: false, waitTimer: null, heldSince: null, attempts: 0,
    // play-along mode:
    segDone: null,        // per-segment: true/false/null (pending)
    correct: 0, total: 0,
    targetHighlight: new Set(),  // target pitch classes (keys glow on svg)
  };

  // -- app page hooks: index.html calls these to feed the practice engine --
  window.MidiPanel.setSong = function (segments, hooks) {
    practice.songSegments = segments;
    practice.getAudioTime = hooks.getAudioTime;
    practice.pauseAudio = hooks.pauseAudio;
    practice.resumeAudio = hooks.resumeAudio;
    practice.seekAudio = hooks.seekAudio;
    resetPracticeStats();
  };

  function resetPracticeStats() {
    practice.lastSegIdx = -1;
    practice.waiting = false;
    practice.segDone = null;
    practice.correct = 0; practice.total = 0; practice.attempts = 0;
    practice.targetHighlight.clear();
    if (practice.waitTimer) { clearTimeout(practice.waitTimer); practice.waitTimer = null; }
    practice.heldSince = null;
    // clear cell coloring via the page hook
    if (window.MidiPanel._paintCell && practice.songSegments) {
      for (let i = 0; i < practice.songSegments.length; i++) {
        window.MidiPanel._paintCell(i, null);
      }
    }
    updatePracticeUI();
  }

  function currentSegmentIdx() {
    if (!practice.songSegments || !practice.getAudioTime) return -1;
    const t = practice.getAudioTime();
    const segs = practice.songSegments;
    let lo = 0, hi = segs.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (segs[mid].start <= t) { ans = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    if (ans >= 0 && t < segs[ans].end) return ans;
    return -1;
  }

  // called on every noteOn/noteOff (from render())
  function practiceOnNotes() {
    if (practice.mode === "off" || !practice.songSegments) return;

    if (practice.mode === "wait" && practice.waiting) {
      const segIdx = practice.lastSegIdx;
      const target = practice.songSegments[segIdx]?.chord ?? "N";
      const sounding = [...heldNotes, ...sustained];
      const res = matchChord(target, sounding, practice.matchMode);
      if (PANEL.matchDot) PANEL.matchDot.className = "match-dot " + (res.ok ? "match-ok" : "match-no");
      if (res.ok) {
        if (practice.heldSince === null) {
          practice.heldSince = performance.now();
          practice.attempts++;
          // require a steady hold of 150ms, then re-verify and resume
          practice.waitTimer = setTimeout(() => {
            practice.waitTimer = null;
            const still = matchChord(target, [...heldNotes, ...sustained], practice.matchMode);
            if (still.ok && practice.waiting) {
              practice.waiting = false;
              practice.heldSince = null;
              practice.segDone[segIdx] = true;
              practice.correct++;
              clearTargetKeys();
              updatePracticeUI();
              if (practice.resumeAudio) practice.resumeAudio();
            } else {
              practice.heldSince = null;
            }
          }, 150);
        }
      } else {
        if (practice.waitTimer) { clearTimeout(practice.waitTimer); practice.waitTimer = null; }
        practice.heldSince = null;
      }
    }
  }

  // called from the page's tick loop via window.MidiPanel.tickPractice()
  function tickPractice() {
    if (practice.mode === "off" || !practice.songSegments || !practice.getAudioTime) return;

    const segIdx = currentSegmentIdx();

    if (practice.mode === "wait") {
      // gate: wait mode is useless without input -- if no MIDI device is
      // connected AND nothing was ever pressed on the on-screen keyboard,
      // do NOT pause playback; show a warning instead.
      const hasInput = !!activeInput;
      const hasUsedKeyboard = keyboardEverUsed;
      if (!hasInput && !hasUsedKeyboard) {
        if (!practice.noInputWarned) {
          practice.noInputWarned = true;
          status("未连接 MIDI，等待模式已暂停使用", "err");
          updateBadges();
        }
        return;  // let playback continue
      }
      if (segIdx !== practice.lastSegIdx) {
        practice.lastSegIdx = segIdx;
        if (segIdx >= 0) {
          const target = practice.songSegments[segIdx].chord;
          if (target !== "N") {
            if (practice.segDone === null) practice.segDone = [];
            if (practice.segDone[segIdx] === undefined || practice.segDone[segIdx] === null) {
              practice.segDone[segIdx] = null;  // pending
              practice.total++;
            }
            practice.attempts = 0;
            practice.waiting = true;
            practice.heldSince = null;
            if (practice.pauseAudio) practice.pauseAudio();
            showTargetKeys(target);
            updatePracticeUI();
          }
        }
      }
    } else if (practice.mode === "along") {
      // t = perceived audio position: player input at audio time t should
      // match the segment at audio time t; latency shifts the JUDGMENT window
      const t = practice.getAudioTime() + practice.latencyMs / 1000;
      for (let i = 0; i < practice.songSegments.length; i++) {
        const seg = practice.songSegments[i];
        if (seg.chord === "N") continue;
        if (practice.segDone === null) practice.segDone = [];
        const done = practice.segDone[i];
        if (done === true || done === false) continue;  // already graded
        if (t >= seg.start - 0.3 && t <= seg.end) {
          // window open: does the player hold a match right now?
          if (matchChord(seg.chord, [...heldNotes, ...sustained], practice.matchMode).ok) {
            practice.segDone[i] = true;
            practice.correct++;
            practice.total++;
            paintCell(i, true);
            updatePracticeUI();
          }
        } else if (t > seg.end) {
          // window closed without a match
          practice.segDone[i] = false;
          practice.total++;
          paintCell(i, false);
          updatePracticeUI();
        }
      }
      // live indicator for the current segment
      if (segIdx >= 0) {
        const target = practice.songSegments[segIdx].chord;
        const res = matchChord(target, [...heldNotes, ...sustained], practice.matchMode);
        if (PANEL.matchDot) PANEL.matchDot.className = "match-dot " + (res.ok ? "match-ok" : "match-no");
      }
    }
  }

  function showTargetKeys(targetName) {
    practice.targetHighlight.clear();
    if (!targetName || targetName === "N") { render(); return; }
    // SAME voicing function as the docked piano -> the two highlights can
    // never disagree (requirement from Phase 11)
    if (window.ChordDiagrams && window.ChordDiagrams.chordVoicing) {
      const notes = window.ChordDiagrams.chordVoicing(targetName);
      for (const n of notes) practice.targetHighlight.add(n % 12);
    }
    render();
  }

  function clearTargetKeys() {
    practice.targetHighlight.clear();
    render();
  }

  function paintCell(segIdx, ok) {
    if (window.MidiPanel._paintCell) window.MidiPanel._paintCell(segIdx, ok);
  }

  function updatePracticeUI() {
    if (!PANEL.targetEl) return;  // init() not run yet (e.g. in unit tests)
    PANEL.targetEl.textContent =
      (practice.lastSegIdx >= 0 && practice.songSegments)
        ? (practice.songSegments[practice.lastSegIdx]?.chord ?? "-")
        : "-";
    if (practice.mode === "off" || !practice.songSegments) {
      PANEL.practiceRow.style.display = "none";
      return;
    }
    PANEL.practiceRow.style.display = "flex";
    if (practice.mode === "wait") {
      PANEL.practiceCounter.textContent = practice.waiting
        ? `⏸ 等待输入…（正确 ${practice.correct}/${practice.total}）`
        : `正确 ${practice.correct}/${practice.total}`;
      PANEL.attemptCount.textContent = practice.waiting
        ? `尝试: ${practice.attempts}` : "";
      PANEL.skipBtn.style.display = practice.waiting ? "" : "none";
      PANEL.replayBtn.style.display = practice.waiting ? "" : "none";
    } else {
      const pct = practice.total ? Math.round(100 * practice.correct / practice.total) : 100;
      PANEL.practiceCounter.textContent =
        `正确 ${practice.correct}/${practice.total}（${pct}%）`;
      PANEL.skipBtn.style.display = "none";
      PANEL.replayBtn.style.display = "none";
      PANEL.attemptCount.textContent = "";
    }
  }

  // ---- practice mode: public API + badge broadcast ---------------------------
  // Session-scoped: always starts "off" on page load. localStorage only keeps
  // the LAST USED mode as a convenience default for the selector display,
  // but it is never auto-restored into the live state.
  const practiceModeListeners = [];

  function setPracticeMode(mode, opts = {}) {
    if (mode !== "off" && mode !== "wait" && mode !== "along") mode = "off";
    practice.mode = mode;
    practice.noInputWarned = false;  // re-warn once per mode activation
    if (!opts.silent) {
      try { localStorage.setItem("midiPracticeMode", mode); } catch {}
    }
    // keep every mounted selector in sync
    if (PANEL.practiceModeSel) PANEL.practiceModeSel.value = mode;
    for (const c of compactControls) {
      if (c.modeSel) c.modeSel.value = mode;
    }
    resetPracticeStats();
    updatePracticeUI();
    for (const fn of practiceModeListeners) fn(mode);
  }

  function getPracticeMode() { return practice.mode; }

  function onPracticeModeChange(fn) { practiceModeListeners.push(fn); }

  // ---- practice badge (both views show why playback pauses) ------------------
  function updateBadges() {
    const mode = practice.mode;
    for (const fn of practiceModeListeners) fn(mode);
  }

  function setupPracticeControls() {
    PANEL.practiceModeSel.value = practice.mode;
    PANEL.matchModeSel.value = practice.matchMode;
    PANEL.latencySlider.value = String(practice.latencyMs);
    PANEL.latencyVal.textContent = `${practice.latencyMs}ms`;

    PANEL.practiceModeSel.addEventListener("change", () => {
      setPracticeMode(PANEL.practiceModeSel.value);
    });
    PANEL.matchModeSel.addEventListener("change", () => {
      practice.matchMode = PANEL.matchModeSel.value;
      try { localStorage.setItem("midiMatchMode", practice.matchMode); } catch {}
    });
    PANEL.latencySlider.addEventListener("input", () => {
      practice.latencyMs = parseInt(PANEL.latencySlider.value, 10);
      PANEL.latencyVal.textContent = `${practice.latencyMs}ms`;
      try { localStorage.setItem("midiLatency", String(practice.latencyMs)); } catch {}
    });
    PANEL.skipBtn.addEventListener("click", () => {
      if (!practice.waiting) return;
      practice.waiting = false;
      practice.segDone[practice.lastSegIdx] = false;
      clearTargetKeys();
      if (practice.resumeAudio) practice.resumeAudio();
      updatePracticeUI();
    });
    PANEL.replayBtn.addEventListener("click", () => {
      if (!practice.songSegments || practice.lastSegIdx < 0) return;
      practice.attempts++;
      const seg = practice.songSegments[practice.lastSegIdx];
      if (practice.seekAudio) practice.seekAudio(seg.start);
      updatePracticeUI();
    });
  }

  // restore persisted practice settings -- EXCEPT the practice mode itself:
  // wait/along always start OFF on page load (pausing playback unexpectedly
  // is worse than remembering a mode). The stored value is only used as the
  // default DISPLAYED option when the user opens the selector.
  practice.mode = "off";
  try {
    const mm = localStorage.getItem("midiMatchMode");
    if (mm === "strict" || mm === "lenient") practice.matchMode = mm;
    const lat = parseInt(localStorage.getItem("midiLatency") || "0", 10);
    if (Number.isFinite(lat)) practice.latencyMs = lat;
  } catch {}

  // public hooks for index.html
  window.MidiPanel.tickPractice = tickPractice;
  window.MidiPanel._paintCell = null;  // page sets this to color cells
  window.MidiPanel.getPracticeStats = () => ({
    correct: practice.correct, total: practice.total,
    segDone: practice.segDone, segments: practice.songSegments,
  });
  window.MidiPanel._practiceOnNotes = practiceOnNotes;

  // ---------------------------------------------------------------------------
  // init -- called from index.html after DOM ready
  // ---------------------------------------------------------------------------

  let inited = false;  // init() is idempotent across view remounts

  function init(rootArg) {
    const root = rootArg || document.getElementById("midiPanel");
    if (!root) {
      console.warn("[midi] init(): #midiPanel not in the DOM yet");
      return;
    }
    // Re-running init on a remount must not double-bind: listeners live on
    // the freshly re-created elements (innerHTML reset below), but the
    // window-level pointerup listener from a previous init would leak.
    // window.addEventListener("pointerup") is added inside makeKeyboard
    // (interactive) -- buildKeyboard is called below; guard with `inited`.
    root.innerHTML = `
      <button id="midiToggle" class="pbtn">🎹 MIDI</button>
      <div id="midiBody" style="display:none">
        <div class="midi-row">
          <button id="midiConnectBtn" class="pbtn">连接 MIDI</button>
          <select id="midiDeviceSel" class="pbtn" disabled>
            <option>（未连接）</option>
          </select>
          <select id="midiKbSize" class="pbtn" title="键盘范围">
            <option value="49">49 键</option>
            <option value="61">61 键</option>
            <option value="76">76 键</option>
            <option value="88">88 键</option>
          </select>
          <span id="midiStatus" class="midi-status"></span>
          <span id="midiDiag" class="midi-status" style="font-size:11px;width:100%"></span>
        </div>
        <div class="midi-row">
          <span class="glabel">练习模式</span>
          <select id="practiceModeSel" class="pbtn">
            <option value="off">关闭</option>
            <option value="wait">等待模式（弹对才继续）</option>
            <option value="along">跟弹模式（边播边弹）</option>
          </select>
          <select id="matchModeSel" class="pbtn" title="判定方式">
            <option value="strict">严格</option>
            <option value="lenient">宽松</option>
          </select>
          <label class="glabel" style="margin-left:8px">MIDI 延迟</label>
          <input id="midiLatency" type="range" min="-100" max="200" step="10" value="0">
          <span id="midiLatencyVal" class="val">0ms</span>
        </div>
        <div class="midi-chord-line">
          <span class="glabel">当前和弦</span>
          <span id="midiChord" class="midi-chord">-</span>
          <span class="glabel" style="margin-left:24px">目标</span>
          <span id="midiTarget" class="midi-chord midi-target">-</span>
          <span id="midiMatchDot" class="match-dot"></span>
        </div>
        <div class="midi-notes" id="midiNotes">（未按任何键）</div>
        <div class="midi-row" id="practiceRow" style="display:none">
          <span id="practiceCounter" class="midi-status ok"></span>
          <button id="skipBtn" class="pbtn" style="display:none">跳过此和弦</button>
          <button id="replayBtn" class="pbtn" style="display:none">重播此和弦</button>
          <span id="attemptCount" class="midi-status"></span>
        </div>
        <svg id="midiPianoSvg" xmlns="http://www.w3.org/2000/svg"></svg>
        <div class="midi-hint">提示：如果钢琴连不上，请关闭其他正在占用 MIDI 端口的程序
（如 DAW、钢琴教学软件）。点击屏幕键盘同样可以模拟 MIDI 输入。</div>
      </div>`;

    PANEL.toggle = root.querySelector("#midiToggle");
    PANEL.body = root.querySelector("#midiBody");
    PANEL.connectBtn = root.querySelector("#midiConnectBtn");
    PANEL.deviceSel = root.querySelector("#midiDeviceSel");
    PANEL.kbSizeSel = root.querySelector("#midiKbSize");
    PANEL.status = root.querySelector("#midiStatus");
    PANEL.chordEl = root.querySelector("#midiChord");
    PANEL.targetEl = root.querySelector("#midiTarget");
    PANEL.matchDot = root.querySelector("#midiMatchDot");
    PANEL.notesEl = root.querySelector("#midiNotes");
    PANEL.svg = root.querySelector("#midiPianoSvg");
    PANEL.practiceModeSel = root.querySelector("#practiceModeSel");
    PANEL.matchModeSel = root.querySelector("#matchModeSel");
    PANEL.latencySlider = root.querySelector("#midiLatency");
    PANEL.latencyVal = root.querySelector("#midiLatencyVal");
    PANEL.practiceRow = root.querySelector("#practiceRow");
    PANEL.practiceCounter = root.querySelector("#practiceCounter");
    PANEL.skipBtn = root.querySelector("#skipBtn");
    PANEL.replayBtn = root.querySelector("#replayBtn");
    PANEL.attemptCount = root.querySelector("#attemptCount");

    PANEL.kbSizeSel.value = String(keyboardSize);
    PANEL.kbSizeSel.addEventListener("change", () => {
      keyboardSize = parseInt(PANEL.kbSizeSel.value, 10);
      localStorage.setItem("midiKeyboardSize", String(keyboardSize));
      buildKeyboard();
      render();
    });

    PANEL.toggle.addEventListener("click", () => {
      const open = PANEL.body.style.display !== "none";
      PANEL.body.style.display = open ? "none" : "block";
      PANEL.toggle.classList.toggle("active", !open);
    });

    if (!midiSupported()) {
      status("此浏览器不支持 Web MIDI（请使用 Chrome 或 Edge）", "err");
      PANEL.connectBtn.disabled = true;
    } else {
      PANEL.connectBtn.addEventListener("click", () =>
        requestAndConnect().catch(err => recordError("panel click", err)));
    }

    PANEL.deviceSel.addEventListener("change", () => {
      if (PANEL.deviceSel.value) connectTo(PANEL.deviceSel.value);
    });

    buildKeyboard();
    setupPracticeControls();
    updatePracticeUI();
    render();
    // if a connection already exists (compact control connected first),
    // show it in the freshly mounted panel
    if (activeInput) {
      status(`已连接：${activeInput.name || activeInput.id}`, "ok");
      if (PANEL.deviceSel) PANEL.deviceSel.value = activeInput.id;
    }
    if (midiAccess) setDiag([...midiAccess.inputs.values()]);
    syncCompact();
  }

  // ---- connect flow diagnostics (visible next to the status) ---------------
  let lastError = "";

  function setDiag(inputs) {
    const names = inputs ? inputs.map(i => i.name || i.id).join(", ") : "";
    const text = `输入端口：${inputs ? inputs.length : 0}${names ? `（${names}）` : ""}` +
                 (lastError ? ` | 上次错误：${lastError}` : "");
    // full panel diagnostics line
    const d = document.getElementById("midiDiag");
    if (d) d.textContent = text;
    // compact controls' diagnostics
    for (const c of compactControls) {
      if (c.diagEl) c.diagEl.textContent = text;
    }
  }

  function recordError(where, err) {
    lastError = `${where}: ${err && (err.name || "")} ${err && err.message || err}`;
    console.error("[midi]", lastError);
    setDiag(midiAccess ? [...midiAccess.inputs.values()] : null);
  }

  // shared connect flow (full panel button AND compact controls both use it)
  async function requestAndConnect() {
    console.log("[midi] requestAndConnect() start, activeInput =", activeInput);
    try {
      midiAccess = await navigator.requestMIDIAccess();
      console.log("[midi] requestMIDIAccess resolved:",
        midiAccess.inputs ? midiAccess.inputs.size : "?", "input(s)");
    } catch (err) {
      recordError("requestMIDIAccess", err);
      status(`MIDI 访问失败：${err && err.name ? err.name : "错误"}——${err && err.message || ""}`, "err");
      return;
    }
    midiAccess.onstatechange = refreshDeviceList;
    refreshDeviceList();
    const inputs = [...midiAccess.inputs.values()];
    setDiag(inputs);
    if (!activeInput) {
      if (inputs.length === 0) {
        status("未检测到 MIDI 设备（提示：USB 连接后打开钢琴电源）", "err");
      } else {
        // remembered device first; fall back to the first available input.
        // NO name filtering: any input is accepted.
        const remembered = localStorage.getItem("midiDeviceId");
        const target = inputs.find(i => i.id === remembered) || inputs[0];
        console.log("[midi] connecting to:", target.name || target.id,
          "(remembered:", remembered, ")");
        connectTo(target.id);
        if (PANEL.deviceSel) PANEL.deviceSel.value = target.id;
      }
    }
    syncCompact();
  }

  /**
   * Mount a compact MIDI control (connect button, device name, status,
   * latency slider) into a container. Shares the ONE MidiPanel connection:
   * connecting here is the same requestMIDIAccess + connectTo; state changes
   * are mirrored to every mounted control and the full panel.
   */
  function mountCompactControl(container) {
    if (!container || container.dataset.midiCompact === "1") return;
    container.dataset.midiCompact = "1";
    container.className = "midi-row compact-midi";
    container.innerHTML = `
      <button class="pbtn compact-connect">连接 MIDI</button>
      <span class="midi-status compact-device" style="min-width:120px"></span>
      <span class="midi-status compact-state"></span>
      <span class="midi-status compact-diag" style="font-size:11px;width:100%"></span>
      <label class="glabel" style="margin-left:6px">练习模式</label>
      <select class="pbtn compact-mode">
        <option value="off">关闭</option>
        <option value="wait">等待模式（弹对才继续）</option>
        <option value="along">跟弹模式（边播边弹）</option>
      </select>
      <label class="glabel" style="margin-left:6px">MIDI 延迟</label>
      <input class="compact-latency" type="range" min="-100" max="200" step="10">
      <span class="val compact-latency-val">0ms</span>`;
    const c = {
      connectBtn: container.querySelector(".compact-connect"),
      deviceEl: container.querySelector(".compact-device"),
      statusEl: container.querySelector(".compact-state"),
      diagEl: container.querySelector(".compact-diag"),
      modeSel: container.querySelector(".compact-mode"),
      latSlider: container.querySelector(".compact-latency"),
      latVal: container.querySelector(".compact-latency-val"),
    };
    compactControls.push(c);

    // practice mode selector: SAME state, SAME localStorage as the panel
    c.modeSel.value = practice.mode;
    c.modeSel.addEventListener("change", () => {
      setPracticeMode(c.modeSel.value);
    });

    if (!midiSupported()) {
      c.connectBtn.disabled = true;
      c.statusEl.textContent = "浏览器不支持 Web MIDI";
      c.statusEl.className = "midi-status err";
    } else {
      c.connectBtn.addEventListener("click", () => {
        if (activeInput) disconnectCompact();
        else requestAndConnect().catch(err => recordError("compact click", err));
      });
    }
    // latency slider binds the SAME practice.latencyMs state as the panel's
    c.latSlider.value = String(practice.latencyMs);
    c.latVal.textContent = `${practice.latencyMs}ms`;
    // sync the CURRENT connection state + diagnostics on mount (a compact
    // control mounted after a connection was made must show it immediately)
    if (activeInput) {
      c.statusEl.textContent = `已连接：${activeInput.name || activeInput.id}`;
      c.statusEl.className = "midi-status ok";
    }
    if (lastError || midiAccess) {
      c.diagEl.textContent = `输入端口：${midiAccess ? midiAccess.inputs.size : 0}` +
        (midiAccess ? `（${[...midiAccess.inputs.values()].map(i => i.name || i.id).join(", ")}）` : "") +
        (lastError ? ` | 上次错误：${lastError}` : "");
    }
    c.latSlider.addEventListener("input", () => {
      practice.latencyMs = parseInt(c.latSlider.value, 10);
      c.latVal.textContent = `${practice.latencyMs}ms`;
      try { localStorage.setItem("midiLatency", String(practice.latencyMs)); } catch {}
      if (PANEL.latencyVal) {
        PANEL.latencySlider.value = String(practice.latencyMs);
        PANEL.latencyVal.textContent = `${practice.latencyMs}ms`;
      }
    });
    syncCompact();
  }

  // extend the public API (created at the top of the IIFE)
  Object.assign(window.MidiPanel, {
    init, detectChord, matchChord, noteName,
    _noteOn: noteOn, _noteOff: noteOff,
    _testables: () => ({ detectChord, matchChord, noteName }),
    // shared keyboard factory + live held-notes (docked piano uses these)
    makeKeyboard,
    mountCompactControl,
    setPracticeMode, getPracticeMode, onPracticeModeChange,
    isConnected: () => !!activeInput,
    heldNoteSet: () => new Set([...heldNotes, ...sustained]),
    onNotesChanged: fn => { noteListeners.push(fn); },
  });
})();

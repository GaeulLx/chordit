/* Chordit shared state: ONE <audio>, ONE song, settings, loop, practice.
 *
 * Views (home/full/focus) render from this state and register "renderers"
 * that get notified on state changes. The tick loop drives whichever view
 * is visible via App.state listeners -- hidden views do no DOM work.
 */
window.App = (() => {
  "use strict";

  // ---- the ONE audio element (created once, moved between views) ---------
  const player = document.createElement("audio");
  player.id = "player";
  player.controls = true;
  player.preload = "auto";

  // ---- state ---------------------------------------------------------------
  const state = {
    songId: null,          // library id
    title: "",
    segments: [],          // raw [{start, end, chord}]
    starts: [],
    key: "-",
    tempo: 0,
    duration: 0,
    engine: "template",
    settings: {},          // persisted per-song settings

    // display settings
    transpose: 0,
    useFlats: false,
    capo: 0,
    simplifyMode: "full",
    calibOffset: 0,
    currentEngine: "template",

    // loop
    loopA: null, loopB: null,

    // runtime
    currentIndex: -1,
    audioURL: null,        // object URL handle (uploads)
  };

  const SHARP_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const FLAT_NAMES  = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
  const SIMPLIFY_MAP = {
    "": "", "m": "m", "dim": "dim", "aug": "aug",
    "maj7": "", "7": "", "m7": "m", "mMaj7": "m",
    "m7b5": "dim", "dim7": "dim",
    "6": "", "m6": "m",
    "sus2": "", "sus4": "",
  };
  const ENGINE_CALIB_DEFAULT = { template: 0, btc: 0 };

  // ---- settings save/restore ----------------------------------------------
  let settingsSaveTimer = null;
  let restoringSettings = false;

  function beginSettingsRestore() {
    restoringSettings = true;
    clearTimeout(settingsSaveTimer);
    settingsSaveTimer = null;
  }
  function endSettingsRestore() { restoringSettings = false; }

  function queueSettingsSave() {
    if (restoringSettings) return;
    if (!state.songId) return;
    clearTimeout(settingsSaveTimer);
    settingsSaveTimer = setTimeout(() => {
      fetch(`/library/${encodeURIComponent(state.songId)}/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(collectSongSettings()),
      }).catch(() => {});
    }, 500);
  }

  function collectSongSettings() {
    return {
      calib: state.calibOffset,
      transpose: state.transpose, capo: state.capo,
      speed: player.playbackRate,
      accidental: state.useFlats ? "flat" : "sharp",
      simplify: state.simplifyMode,
      loopA: state.loopA, loopB: state.loopB,
    };
  }

  // ---- chord name helpers (display pipeline) --------------------------------
  function parseChord(name) {
    if (!name || name === "N") return null;
    const m = name.match(/^([A-G][#b]?)(.*)$/);
    if (!m) return null;
    const pc = SHARP_NAMES.indexOf(m[1]) !== -1 ? SHARP_NAMES.indexOf(m[1])
              : FLAT_NAMES.indexOf(m[1]);
    if (pc < 0) return null;
    return { root: pc, suffix: m[2] };
  }

  function shiftName(pc, n) {
    const names = state.useFlats ? FLAT_NAMES : SHARP_NAMES;
    return names[((pc + n) % 12 + 12) % 12];
  }

  function simplifyChordJS(name) {
    if (state.simplifyMode !== "triads" || !name || name === "N") return name;
    const m = name.match(/^([A-G]#?)(.*)$/);
    if (!m) return name;
    const root = m[1], suffix = m[2];
    return root + (SIMPLIFY_MAP[suffix] !== undefined ? SIMPLIFY_MAP[suffix] : suffix);
  }

  /** displayed chord = simplify -> transpose; capo shape = transpose - capo */
  function displayChord(name) {
    const p = parseChord(simplifyChordJS(name));
    if (!p) return { main: "N", capoShape: null };
    return {
      main: shiftName(p.root, state.transpose) + p.suffix,
      capoShape: state.capo > 0
        ? shiftName(p.root, state.transpose - state.capo) + p.suffix : null,
    };
  }

  function transposeKeyName(key) {
    if (!key || key === "unknown") return key;
    const m = key.match(/^([A-G][#b]?)\s*(.*)$/);
    if (!m) return key;
    const pc = SHARP_NAMES.indexOf(m[1]) !== -1 ? SHARP_NAMES.indexOf(m[1])
              : FLAT_NAMES.indexOf(m[1]);
    if (pc < 0) return key;
    return `${shiftName(pc, state.transpose)} ${m[2]}`;
  }

  /** displayed segments for MIDI practice (capo ignored). */
  function displayedSegments() {
    return state.segments.map(seg => {
      const p = parseChord(simplifyChordJS(seg.chord));
      let name = seg.chord;
      if (p) name = shiftName(p.root, state.transpose) + p.suffix;
      return { start: seg.start, end: seg.end, chord: name };
    });
  }

  // ---- binary search --------------------------------------------------------
  function findSegmentIndex(t) {
    const starts = state.starts;
    let lo = 0, hi = starts.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (starts[mid] <= t) { ans = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return ans;
  }

  // ---- loop ------------------------------------------------------------------
  function setLoop(a, b) {
    if (a !== null && b !== null && b <= a) return false;  // invalid
    state.loopA = a; state.loopB = b;
    queueSettingsSave();
    notify("loop");
    return true;
  }

  function applyLoop() {
    if (state.loopA !== null && state.loopB !== null &&
        player.currentTime >= state.loopB) {
      player.currentTime = state.loopA;
    }
  }

  // ---- speed ------------------------------------------------------------------
  function setRate(rate) {
    player.playbackRate = rate;
    try { player.preservesPitch = true; } catch {}
    try { player.webkitPreservesPitch = true; } catch {}
    try { player.mozPreservesPitch = true; } catch {}
    notify("rate", rate);
  }

  // ---- calibration ----------------------------------------------------------------
  function loadCalibForEngine(engine) {
    state.currentEngine = engine;
    let val = null;
    try {
      const saved = parseFloat(localStorage.getItem("chordCalib_" + engine));
      if (Number.isFinite(saved)) val = saved;
    } catch {}
    if (val === null) val = ENGINE_CALIB_DEFAULT[engine] ?? 0;
    state.calibOffset = Math.max(-0.5, Math.min(0.5, val));
    notify("calib");
  }

  // ---- shared fetch helpers ------------------------------------------------------
  async function readJsonOrError(res) {
    if (!res.ok) {
      let msg = `服务器返回 ${res.status}`;
      try {
        const j = await res.json();
        if (j.detail) msg = String(j.detail);
      } catch {}
      throw new Error(msg);
    }
    return res.json();
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c =>
      ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  }

  function fmtTime(sec) {
    const m = Math.floor(sec / 60), s = Math.round(sec % 60);
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  // ---- song loading (the only place player.src changes) ----------------------------
  function clearSong() {
    state.songId = null;
    state.title = "";
    state.segments = []; state.starts = [];
    state.key = "-"; state.tempo = 0; state.duration = 0;
    state.settings = {};
    state.currentIndex = -1;
    state.loopA = null; state.loopB = null;
    if (state.audioURL) { URL.revokeObjectURL(state.audioURL); state.audioURL = null; }
    player.removeAttribute("src");
    notify("song");
  }

  /** Load a song analysis into state (from upload, YouTube, or library). */
  function loadSong(file, data) {
    beginSettingsRestore();
    state.songId = data.library_id || data.video_id || null;
    state.title = data.title || "";
    state.segments = data.chords || [];
    state.starts = state.segments.map(s => s.start);
    state.key = data.key || "-";
    state.tempo = data.tempo || 0;
    state.duration = data.duration || 0;
    state.settings = data.settings || {};
    state.currentIndex = -1;

    // reset display settings, then restore the per-song ones
    state.transpose = 0;
    state.capo = 0;
    setRate(1.0);

    const st = state.settings;
    if (st.transpose !== undefined) state.transpose = Math.max(-6, Math.min(6, st.transpose));
    if (st.capo !== undefined) state.capo = Math.max(0, Math.min(11, st.capo));
    if (st.accidental !== undefined) state.useFlats = st.accidental === "flat";
    if (st.simplify === "triads" || st.simplify === "full") state.simplifyMode = st.simplify;
    if (st.loopA !== undefined) { state.loopA = st.loopA; state.loopB = st.loopB ?? null; }

    // audio source: local file (object URL) or server-cached audio
    if (file) {
      state.audioURL = URL.createObjectURL(file);
      player.src = state.audioURL;
    } else if (data.audio_url) {
      player.src = data.audio_url;
    }

    // speed must be applied AFTER the src change (browsers reset playbackRate)
    if (st.speed !== undefined && Number.isFinite(st.speed)) {
      setRate(Math.max(0.5, Math.min(1.5, st.speed)));
    }

    state.engine = data.engine || "template";
    loadCalibForEngine(state.engine);
    if (st.calib !== undefined && Number.isFinite(st.calib)) {
      state.calibOffset = Math.max(-0.5, Math.min(0.5, st.calib));
    }

    requestAnimationFrame(() => requestAnimationFrame(endSettingsRestore));
    notify("song");
  }

  // ---- MIDI practice bridge ------------------------------------------------------
  function feedMidiPractice() {
    if (!window.MidiPanel || !window.MidiPanel.setSong) return;
    let segs = displayedSegments();
    if (state.loopA !== null && state.loopB !== null) {
      segs = segs.map(s => ({
        ...s,
        chord: (s.end > state.loopA && s.start < state.loopB) ? s.chord : "N",
      }));
    }
    window.MidiPanel.setSong(segs, {
      getAudioTime: () => player.currentTime,
      pauseAudio: () => player.pause(),
      resumeAudio: () => player.play(),
      seekAudio: (t) => { player.currentTime = t; },
    });
  }

  // ---- change notification (views subscribe) -----------------------------------
  const listeners = {};
  function on(event, fn) {
    (listeners[event] = listeners[event] || []).push(fn);
  }
  function notify(event, arg) {
    (listeners[event] || []).forEach(fn => fn(arg));
    (listeners["*"] || []).forEach(fn => fn(event, arg));
  }

  // ---- the tick loop: shared engine, view-specific renderers ----------------------
  // Views register a tickFn while visible; the loop calls the ACTIVE one.
  const tickFns = new Map();   // name -> fn
  let rafId = null;

  function addTicker(name, fn) { tickFns.set(name, fn); }
  function removeTicker(name) { tickFns.delete(name); }
  function setActiveTicker(name) { activeTicker = name; tick(); }
  let activeTicker = null;

  function tick() {
    if (!state.segments.length) return;
    applyLoop();
    if (window.MidiPanel) window.MidiPanel.tickPractice();
    const idx = findSegmentIndex(player.currentTime + state.calibOffset);
    if (idx !== state.currentIndex) state.currentIndex = idx;

    const fn = tickFns.get(activeTicker);
    if (fn) fn(state.currentIndex);

    if (!player.paused && !player.ended) {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(tick);
    }
  }

  player.addEventListener("play", tick, { passive: true });
  player.addEventListener("timeupdate", tick);
  player.addEventListener("seeked", tick);
  player.addEventListener("ended", () => { notify("ended"); });
  player.addEventListener("pause", () => { notify("pause"); });

  // ---- restore persisted globals -----------------------------------------------
  try {
    const saved = localStorage.getItem("chordSimplify");
    if (saved === "triads" || saved === "full") state.simplifyMode = saved;
  } catch {}

  // public API
  return {
    player, state,
    // display pipeline
    parseChord, shiftName, simplifyChordJS, displayChord, transposeKeyName,
    displayedSegments, findSegmentIndex,
    // actions
    setLoop, applyLoop, setRate, loadCalibForEngine,
    queueSettingsSave, collectSongSettings,
    loadSong, clearSong, feedMidiPractice,
    // tick registry
    addTicker, removeTicker, setActiveTicker, tick,
    // events
    on, notify,
    // helpers
    readJsonOrError, escapeHtml, fmtTime,
  };
})();

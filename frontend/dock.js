/* Docked piano: chord-aware keyboard visible without opening the MIDI panel.
 *
 * Uses midi.js's makeKeyboard factory (same renderer as the MIDI panel) and
 * ChordDiagrams.chordVoicing (same notes as the practice target highlight).
 *
 * Key colors:
 *   gold  = key of the current chord's ONE compact voicing (absolute notes)
 *   faint gold outline = key of the next chord's voicing (toggle)
 *   blue  = physically pressed (MIDI input), not required by the chord
 *   green = pressed AND its pitch class is in the chord (any octave)
 *   red   = pressed, pitch class NOT in the chord
 */
window.DockPiano = (() => {
  "use strict";

  let keyEls = new Map();       // midi note -> element
  let built = false;
  let currentNotes = new Set(); // pitch classes of current chord
  let nextNotes = new Set();    // pitch classes of next chord
  let pressedNotes = new Set(); // midi notes physically held

  // state (persisted)
  let visible = null;           // per view: full default off, focus default on
  let showNext = true;

  // ---- DOM (two slots: full view bottom, focus view under chords) --------
  const slots = new Map();      // viewName -> {wrap, svg, toggleBtn}

  function makeSlot(viewName) {
    const wrap = document.createElement("div");
    wrap.className = "dock-wrap";
    wrap.style.display = "none";
    wrap.innerHTML = `
      <div class="dock-bar">
        <span class="legend">
          <span class="lg lg-cur"></span>当前和弦
          <span class="lg lg-next"></span>下一和弦
          <span class="lg lg-press"></span>按键
          <span class="lg lg-both"></span>按对
          <span class="lg lg-wrong"></span>按错
        </span>
        <button class="pbtn dock-next-toggle"></button>
      </div>
      <svg xmlns="http://www.w3.org/2000/svg" class="dock-svg"></svg>`;
    return { wrap, svg: wrap.querySelector(".dock-svg"),
             nextBtn: wrap.querySelector(".dock-next-toggle") };
  }

  function registerSlot(viewName, hostEl, opts = {}) {
    const slot = makeSlot(viewName);
    hostEl.appendChild(slot.wrap);
    slots.set(viewName, slot);

    // next-chord outline toggle (shared state across slots)
    slot.nextBtn.textContent = showNext ? "隐藏下一和弦" : "显示下一和弦";
    slot.nextBtn.addEventListener("click", () => {
      showNext = !showNext;
      try { localStorage.setItem("dockShowNext", showNext ? "on" : "off"); } catch {}
      for (const s of slots.values()) {
        s.nextBtn.textContent = showNext ? "隐藏下一和弦" : "显示下一和弦";
      }
      paint();
    });
    return slot;
  }

  // ---- build once (first show), shared key elements across views ---------
  // Because a DOM element lives in ONE place at a time, each slot builds its
  // own keyboard; paint() updates whichever slot is visible.
  function buildSlot(slot) {
    if (!window.MidiPanel || !window.MidiPanel.makeKeyboard) return;
    slot.keyEls = window.MidiPanel.makeKeyboard(slot.svg, {});
  }

  // ---- painting ------------------------------------------------------------
  function paint() {
    for (const [name, slot] of slots) {
      if (slot.wrap.style.display === "none" || !slot.keyEls) continue;
      for (const [n, el] of slot.keyEls) {
        el.classList.remove("dock-cur", "dock-next", "dock-press",
                            "dock-both", "dock-wrong");
        // target = the ONE compact voicing from chordVoicing() (absolute
        // midi notes, e.g. G3 B3 D4 -- NOT the same pitch class in every
        // octave)
        const isTarget = currentNotes.has(n);
        const isNextTarget = showNext && nextNotes.has(n);
        const pressed = pressedNotes.has(n);

        if (pressed) {
          // pressed-key colouring is BY PITCH CLASS: any octave of a chord
          // note counts as "required" for the green/red judgement
          const pc = n % 12;
          const chordPcs = new Set([...currentNotes].map(v => v % 12));
          if (chordPcs.has(pc)) el.classList.add("dock-both");
          else el.classList.add("dock-wrong");
        } else if (isTarget) {
          el.classList.add("dock-cur");
        } else if (isNextTarget) {
          el.classList.add("dock-next");
        }
      }
    }
  }

  // ---- updates from the app ------------------------------------------------
  /** currentChord / nextChord: DISPLAYED chord names (after transpose etc). */
  function setChords(currentChord, nextChord) {
    // store the exact voicing MIDI notes (one compact voicing, not every
    // octave) -- the paint() target highlight and the MIDI practice target
    // both derive from the same chordVoicing() so they can never disagree
    currentNotes = new Set();
    nextNotes = new Set();
    const CD = window.ChordDiagrams;
    if (CD && currentChord && currentChord !== "N" && currentChord !== "·") {
      for (const n of CD.chordVoicing(currentChord)) currentNotes.add(n);
    }
    if (CD && nextChord && nextChord !== "N" && nextChord !== "·") {
      for (const n of CD.chordVoicing(nextChord)) nextNotes.add(n);
    }
    paint();
  }

  // MIDI held notes -> pressed colors (subscribe once)
  function listenMidi() {
    if (!window.MidiPanel || !window.MidiPanel.onNotesChanged) return;
    window.MidiPanel.onNotesChanged(sounding => {
      pressedNotes = sounding;
      paint();
    });
  }

  // ---- visibility (per-view defaults, persisted override) ------------------
  // `visible` is the USER'S explicit choice (null = never touched).
  // Per-view default: focus ON, full OFF.
  function defaultVisible(viewName) {
    return viewName === "focus";
  }

  function setVisible(viewName, on) {
    const slot = slots.get(viewName);
    if (!slot) return;
    if (on && !slot.keyEls) buildSlot(slot);
    slot.wrap.style.display = on ? "block" : "none";
    visible = on;   // once the user toggles in ANY view, remember it globally
    try { localStorage.setItem("dockVisible", on ? "on" : "off"); } catch {}
    if (on) paint();
  }

  /** Apply the right visibility when a view mounts (user choice wins). */
  function applyForView(viewName) {
    const slot = slots.get(viewName);
    if (!slot) return;
    const on = visible !== null ? visible : defaultVisible(viewName);
    if (on && !slot.keyEls) buildSlot(slot);
    slot.wrap.style.display = on ? "block" : "none";
    if (on) paint();
    return on;
  }

  function getVisible() { return visible; }

  // restore persisted state
  try {
    const v = localStorage.getItem("dockVisible");
    if (v === "on") visible = true;
    else if (v === "off") visible = false;
    const sn = localStorage.getItem("dockShowNext");
    if (sn === "off") showNext = false;
  } catch {}

  return { registerSlot, setChords, setVisible, applyForView, getVisible, listenMidi, paint };
})();

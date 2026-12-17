/* Focus view: current chord HUGE + next two, big touch-friendly controls.
 * Shares App.player (moved into this view on activation, playback continues).
 */
window.FocusView = (() => {
  "use strict";

  const el = document.createElement("div");
  el.className = "view";
  el.id = "viewFocus";
  el.innerHTML = `
    <div id="playerSlot" style="display:none"></div>

    <div class="midi-row compact-slot" id="compactMidiSlot"></div>

    <div class="practice-badge" id="focusPracticeBadge">
      <span id="focusPracticeBadgeText">练习模式</span>
      <button class="off-btn" id="focusPracticeBadgeOff">关闭</button>
    </div>

    <div class="focus-stage">
      <div class="focus-current" id="focusCurrent">–</div>
      <div class="focus-notes" id="focusNotes"></div>
      <div class="focus-next-row">
        <div class="focus-next" id="focusNext1"><span class="lbl">下一个</span>–</div>
        <div class="focus-next dim" id="focusNext2"><span class="lbl">之后</span>–</div>
      </div>
      <div class="focus-bar"><div class="fill" id="focusBarFill"></div></div>
    </div>

    <div id="dockSlot"></div>

    <div class="focus-practice" id="focusPractice" style="display:none">
      <span>目标 <span class="tgt" id="focusTarget">-</span></span>
      <span>弹奏 <span class="played" id="focusPlayed">-</span></span>
      <span class="match-dot" id="focusDot"></span>
      <span class="midi-status ok" id="focusCounter"></span>
    </div>

    <div class="focus-controls">
      <button class="focus-play" id="focusPlayBtn">▶</button>
      <button class="pbtn" id="focusBackBtn">« 5s</button>
      <button class="pbtn" id="focusFwdBtn">5s »</button>
      <button class="pbtn speedQuick" data-rate="0.5">0.5x</button>
      <button class="pbtn speedQuick" data-rate="0.75">0.75x</button>
      <button class="pbtn speedQuick" data-rate="1">1.0x</button>
      <button class="pbtn" id="focusLoopA">设 A</button>
      <button class="pbtn" id="focusLoopB">设 B</button>
      <button class="pbtn" id="focusLoopClear">清循环</button>
      <span class="val" id="focusLoopInfo"></span>
    </div>

    <div class="focus-controls" style="margin-top:10px">
      <span class="glabel" style="align-self:center">移调</span>
      <input id="focusTranspose" type="range" min="-6" max="6" step="1" value="0">
      <span class="val" id="focusTransposeVal">0</span>
      <span class="glabel" style="align-self:center">Capo</span>
      <input id="focusCapo" type="number" min="0" max="11" step="1" value="0"
             style="width:64px;background:#2a2e34;color:var(--text);
                    border:1px solid var(--border);border-radius:6px;padding:8px;
                    font-size:16px;text-align:center">
      <button class="pbtn" id="focusSimplifyToggle">仅三和弦</button>
    </div>`;

  const $ = id => el.querySelector("#" + id);
  const playerSlot = $("playerSlot");
  const compactMidiSlot = $("compactMidiSlot");
  const currentEl = $("focusCurrent");
  const notesEl = $("focusNotes");
  const next1El = $("focusNext1"), next2El = $("focusNext2");
  const dockSlot = $("dockSlot");
  const barFill = $("focusBarFill");
  const playBtn = $("focusPlayBtn");
  const backBtn = $("focusBackBtn"), fwdBtn = $("focusFwdBtn");
  const loopABtn = $("focusLoopA"), loopBBtn = $("focusLoopB"), loopClearBtn = $("focusLoopClear");
  const loopInfoEl = $("focusLoopInfo");
  const transposeSlider = $("focusTranspose"), transposeVal = $("focusTransposeVal");
  const capoInput = $("focusCapo");
  const simplifyToggle = $("focusSimplifyToggle");
  const practiceRow = $("focusPractice");
  const targetEl = $("focusTarget"), playedEl = $("focusPlayed");
  const dotEl = $("focusDot"), counterEl = $("focusCounter");

  const S = () => App.state;
  let active = false;
  let lastIdx = -1;
  let dockRegistered = false, pianoBtn = null;

  function chordNameAt(idx) {
    const seg = S().segments[idx];
    if (!seg) return { main: "–", capoShape: null };
    const { main, capoShape } = App.displayChord(seg.chord);
    return { main: main === "N" ? "·" : main, capoShape };
  }

  /** note names of a displayed chord, root first, sharp/flat aware */
  function notesText(chordName) {
    if (!chordName || chordName === "–" || chordName === "·" || chordName === "N") return "";
    const CD = window.ChordDiagrams;
    if (!CD) return "";
    const tones = CD.chordTones(chordName);
    if (!tones.length) return "";
    const names = S().useFlats ? FLAT : SHARP;
    const PC = { C: 0, "C#": 1, D: 2, "D#": 3, E: 4, F: 5, "F#": 6,
                 G: 7, "G#": 8, A: 9, "A#": 10, B: 11 };
    return tones.map(t => {
      const flat = names[PC[t] ?? 0];
      return flat;
    }).join("  ");
  }
  const SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const FLAT  = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];

  // ---- per-view ticker ----
  App.addTicker("focus", idx => {
    if (idx !== lastIdx) {
      lastIdx = idx;
      const { main } = chordNameAt(idx);
      currentEl.textContent = main;
      currentEl.classList.toggle("nochord", main === "·");
      notesEl.textContent = notesText(main);
      const n1 = chordNameAt(idx + 1);
      const n2 = chordNameAt(idx + 2);
      next1El.innerHTML =
        `<span class="lbl">下一个</span>${App.escapeHtml(n1.main)}` +
        (notesText(n1.main)
          ? `<span class="focus-notes">${App.escapeHtml(notesText(n1.main))}</span>` : "");
      next2El.innerHTML =
        `<span class="lbl">之后</span>${App.escapeHtml(n2.main)}` +
        (notesText(n2.main)
          ? `<span class="focus-notes">${App.escapeHtml(notesText(n2.main))}</span>` : "");
      // practice target follows the current segment
      updatePracticeTarget(idx);
      // docked piano: current + next chord notes
      if (window.DockPiano) window.DockPiano.setChords(
        main === "·" ? null : main, n1.main === "·" ? null : n1.main);
    }
    // progress bar
    const dur = App.player.duration || S().duration || 0;
    if (dur > 0) barFill.style.width =
      `${Math.min(100, 100 * App.player.currentTime / dur)}%`;
    updatePracticeDot();
    updatePlayBtn();
  });

  function updatePracticeTarget(idx) {
    if (!window.MidiPanel || !window.MidiPanel.getPracticeStats) return;
    const stats = window.MidiPanel.getPracticeStats();
    const seg = stats.segments && stats.segments[idx];
    targetEl.textContent = seg ? seg.chord : "-";
    const counter = stats.total
      ? `${stats.correct}/${stats.total}（${Math.round(100 * stats.correct / stats.total)}%）`
      : "";
    counterEl.textContent = counter;
  }

  function updatePracticeDot() {
    // reflect the MIDI panel's live match state
    const dot = el.querySelector("#midiMatchDot");  // not in this view; use ours
    const det = window.MidiPanel && window.MidiPanel._lastDetected;
    // played chord: reuse the MIDI panel's live chord element
    if (window.MidiPanel && window.MidiPanel._liveChord !== undefined) {
      playedEl.textContent = window.MidiPanel._liveChord || "-";
    }
  }

  function updatePlayBtn() {
    playBtn.textContent = App.player.paused ? "▶" : "⏸";
  }

  // ---- controls ----
  playBtn.addEventListener("click", () => {
    if (App.player.paused) App.player.play(); else App.player.pause();
  });
  App.on("pause", () => { if (active) updatePlayBtn(); });
  App.on("rate", () => {
    el.querySelectorAll(".speedQuick").forEach(b => {
      b.classList.toggle("active", parseFloat(b.dataset.rate) === App.player.playbackRate);
    });
  });

  backBtn.addEventListener("click", () => {
    App.player.currentTime = Math.max(0, App.player.currentTime - 5);
  });
  fwdBtn.addEventListener("click", () => {
    App.player.currentTime = Math.min(App.player.duration || 0, App.player.currentTime + 5);
  });

  el.querySelectorAll(".speedQuick").forEach(b => {
    b.addEventListener("click", () => { App.setRate(parseFloat(b.dataset.rate)); App.queueSettingsSave(); });
  });

  function doSetLoop(a, b) {
    if (a !== null && b !== null && b <= a) return;
    App.setLoop(a, b);
    loopInfoEl.textContent = fmtLoop();
    App.feedMidiPractice();
  }
  loopABtn.addEventListener("click", () => doSetLoop(App.player.currentTime, S().loopB));
  loopBBtn.addEventListener("click", () => doSetLoop(S().loopA, App.player.currentTime));
  loopClearBtn.addEventListener("click", () => doSetLoop(null, null));

  function fmtLoop() {
    if (S().loopA === null || S().loopB === null) return "";
    return `${S().loopA.toFixed(1)}s → ${S().loopB.toFixed(1)}s`;
  }

  transposeSlider.addEventListener("input", () => {
    S().transpose = parseInt(transposeSlider.value, 10);
    transposeVal.textContent = String(S().transpose);
    lastIdx = -1;  // force re-render of the big chord
    App.queueSettingsSave();
  });
  capoInput.addEventListener("input", () => {
    S().capo = Math.max(0, Math.min(11, parseInt(capoInput.value || "0", 10) || 0));
    App.queueSettingsSave();
  });
  simplifyToggle.addEventListener("click", () => {
    S().simplifyMode = S().simplifyMode === "triads" ? "full" : "triads";
    try { localStorage.setItem("chordSimplify", S().simplifyMode); } catch {}
    simplifyToggle.classList.toggle("active", S().simplifyMode === "triads");
    simplifyToggle.textContent = S().simplifyMode === "triads" ? "完整和弦" : "仅三和弦";
    lastIdx = -1;
  });

  // practice row visible when MIDI practice is on
  function refreshPracticeRow() {
    const mode = window.MidiPanel && window.MidiPanel._practiceMode;
    const show = mode === "wait" || mode === "along";
    practiceRow.style.display = show ? "flex" : "none";
  }

  // ---- song change ----
  App.on("song", () => {
    const st = S();
    lastIdx = -1;
    barFill.style.width = "0";
    if (!st.segments.length) return;
    transposeSlider.value = String(st.transpose);
    transposeVal.textContent = String(st.transpose);
    capoInput.value = String(st.capo);
    simplifyToggle.classList.toggle("active", st.simplifyMode === "triads");
    simplifyToggle.textContent = st.simplifyMode === "triads" ? "完整和弦" : "仅三和弦";
    loopInfoEl.textContent = fmtLoop();
  });

  // ---- practice mode badge: always show why playback pauses -------------
  const fBadge = $("focusPracticeBadge");
  const fBadgeText = $("focusPracticeBadgeText");
  $("focusPracticeBadgeOff").addEventListener("click", () => {
    if (window.MidiPanel && window.MidiPanel.setPracticeMode) {
      window.MidiPanel.setPracticeMode("off");
    }
  });
  function refreshFocusBadge() {
    const mp = window.MidiPanel;
    const mode = mp && mp.getPracticeMode ? mp.getPracticeMode() : "off";
    if (mode === "off") { fBadge.classList.remove("show", "warn"); return; }
    fBadge.classList.add("show");
    fBadge.classList.remove("warn");
    fBadgeText.textContent = mode === "wait"
      ? "练习模式：等待（弹对才继续）" : "练习模式：跟弹";
  }
  if (window.MidiPanel && window.MidiPanel.onPracticeModeChange) {
    window.MidiPanel.onPracticeModeChange(refreshFocusBadge);
  }

  // ---- view lifecycle ----
  return {
    el,
    mount() {
      active = true;
      if (App.player.parentElement !== playerSlot) playerSlot.appendChild(App.player);
      playerSlot.style.display = "none";  // native player hidden; we have our own controls
      refreshFocusBadge();
      // compact MIDI control: shares the ONE MidiPanel connection
      if (window.MidiPanel && window.MidiPanel.mountCompactControl) {
        window.MidiPanel.mountCompactControl(compactMidiSlot);
      }
      // docked piano: large and ON by default in the focus view
      if (window.DockPiano && !dockRegistered) {
        dockRegistered = true;
        window.DockPiano.registerSlot("focus", dockSlot);
        window.DockPiano.listenMidi();
      }
      if (window.DockPiano) {
        // per-view default: focus shows it unless the user turned it off
        window.DockPiano.applyForView("focus");
        // show piano toggle button in controls
        if (!pianoBtn) {
          pianoBtn = document.createElement("button");
          pianoBtn.className = "pbtn";
          pianoBtn.textContent = "🎹 键盘";
          pianoBtn.addEventListener("click", () => {
            const vis = dockSlot.querySelector(".dock-wrap");
            const on = vis && vis.style.display !== "none";
            window.DockPiano.setVisible("focus", !on);
          });
          const row = el.querySelector(".focus-controls");
          row.appendChild(pianoBtn);
        }
      }
      refreshPracticeRow();
      updatePlayBtn();
      lastIdx = -1;
    },
    deactivate() {
      active = false;
    },
  };
})();

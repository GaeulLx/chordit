/* Full view: player, practice toolbar, chord grid, MIDI panel, diagram popup.
 * The audio element is App.player -- moved into this view's player slot on
 * activation (no reload, playback continues).
 */
window.FullView = (() => {
  "use strict";

  const el = document.createElement("div");
  el.className = "view";
  el.id = "viewFull";
  el.innerHTML = `
    <div class="container">
      <div id="info">
        <div class="stat"><div class="label">调性</div><div class="value" id="keyVal">-</div></div>
        <div class="stat"><div class="label">速度</div><div class="value" id="tempoVal">-</div></div>
        <div class="stat"><div class="label">时长</div><div class="value" id="durVal">-</div></div>
      </div>

      <div id="playerSlot"></div>

      <div id="calibRow">
        <label for="calibSlider">和弦时间校准</label>
        <input id="calibSlider" type="range" min="-0.5" max="0.5" step="0.05" value="0">
        <span id="calibVal">0.00s</span>
      </div>

      <div id="practiceBar">
        <div class="group">
          <span class="glabel">A-B 循环</span>
          <button id="setABtn" class="pbtn">设为 A 点</button>
          <button id="setBBtn" class="pbtn">设为 B 点</button>
          <button id="clearLoopBtn" class="pbtn">清除循环</button>
          <span id="loopInfo" class="val" style="min-width:120px"></span>
          <span id="loopWarn">B 必须晚于 A，已忽略</span>
        </div>
        <div class="group">
          <span class="glabel">速度</span>
          <button class="pbtn speedQuick" data-rate="0.5">0.5x</button>
          <button class="pbtn speedQuick" data-rate="0.75">0.75x</button>
          <button class="pbtn speedQuick" data-rate="1">1.0x</button>
          <input id="speedSlider" type="range" min="0.5" max="1.5" step="0.05" value="1">
          <span id="speedVal" class="val">1.00x</span>
        </div>
        <div class="group">
          <span class="glabel">移调</span>
          <input id="transposeSlider" type="range" min="-6" max="6" step="1" value="0">
          <span id="transposeVal" class="val">0</span>
          <select id="accidentalSel" class="pbtn" title="升号/降号">
            <option value="sharp">♯</option>
            <option value="flat">♭</option>
          </select>
        </div>
        <div class="group">
          <span class="glabel">和弦显示</span>
          <button id="simplifyFullBtn" class="pbtn active">完整</button>
          <button id="simplifyTriadBtn" class="pbtn">仅三和弦</button>
          <button id="notesToggleBtn" class="pbtn" title="在格子里显示和弦音名">音名</button>
        </div>
        <div class="group">
          <span class="glabel">Capo</span>
          <input id="capoInput" type="number" min="0" max="11" step="1" value="0">
          <span id="capoNote"></span>
        </div>
      </div>

      <div class="practice-badge" id="practiceBadge">
        <span id="practiceBadgeText">练习模式</span>
        <button class="off-btn" id="practiceBadgeOff">关闭</button>
      </div>

      <div id="grid"></div>

      <div id="dockSlot"></div>

      <div id="practiceSummary">
        <h3>🎹 练习成绩</h3>
        <div id="practiceSummaryBody"></div>
      </div>

      <div id="midiPanel"></div>

      <button id="resumeBtn">回到当前和弦 ▾</button>

      <div id="diagramPopup">
        <div class="card">
          <div class="chordname" id="dgName">C</div>
          <div class="toolbar">
            <select id="dgInstrument" class="pbtn">
              <option value="guitar">🎸 吉他</option>
              <option value="piano">🎹 钢琴</option>
              <option value="ukulele">🏝 尤克里里</option>
            </select>
            <button id="dgPrev" class="pbtn">‹ 上一个</button>
            <span id="dgVoicing" class="midi-status"></span>
            <button id="dgNext" class="pbtn">下一个 ›</button>
            <label style="font-size:12px;color:var(--muted);margin-left:10px">
              <input type="checkbox" id="dgPreviewToggle"> 播放时显示下一和弦图
            </label>
          </div>
          <svg id="dgSvg" xmlns="http://www.w3.org/2000/svg"></svg>
        </div>
      </div>

      <div id="nextDiagramBox">
        <div class="label">下一个</div>
        <div class="name" id="ndgName">-</div>
        <svg id="ndgSvg" xmlns="http://www.w3.org/2000/svg"></svg>
      </div>
    </div>`;

  const $ = id => el.querySelector("#" + id);
  const infoEl = $("info"), grid = $("grid"), playerSlot = $("playerSlot");
  const calibRow = $("calibRow"), calibSlider = $("calibSlider"), calibVal = $("calibVal");
  const setABtn = $("setABtn"), setBBtn = $("setBBtn"), clearLoopBtn = $("clearLoopBtn");
  const loopInfo = $("loopInfo"), loopWarn = $("loopWarn");
  const speedSlider = $("speedSlider"), speedVal = $("speedVal");
  const transposeSlider = $("transposeSlider"), transposeVal = $("transposeVal");
  const accidentalSel = $("accidentalSel");
  const simplifyFullBtn = $("simplifyFullBtn"), simplifyTriadBtn = $("simplifyTriadBtn");
  const capoInput = $("capoInput"), capoNote = $("capoNote");
  const resumeBtn = $("resumeBtn");
  const practiceSummary = $("practiceSummary"), practiceSummaryBody = $("practiceSummaryBody");
  // diagram popup
  const diagramPopup = $("diagramPopup"), dgName = $("dgName");
  const dgInstrument = $("dgInstrument"), dgPrev = $("dgPrev"), dgNext = $("dgNext");
  const dgVoicing = $("dgVoicing"), dgSvg = $("dgSvg");
  const dgPreviewToggle = $("dgPreviewToggle");
  const nextDiagramBox = $("nextDiagramBox"), ndgName = $("ndgName"), ndgSvg = $("ndgSvg");

  const S = () => App.state;
  let cells = [];
  let active = false;
  let shiftClickCount = 0;

  // ---- auto-follow state ----
  let followPausedUntil = 0;
  let lastAutoScroll = 0;
  const SCROLL_KEYS = new Set([
    "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
    "PageUp", "PageDown", "Home", "End", " ",
  ]);
  function pauseFollow(ms) { followPausedUntil = Math.max(followPausedUntil, performance.now() + ms); }
  function followActive() { return performance.now() >= followPausedUntil; }
  function resumeFollow() { followPausedUntil = 0; }

  window.addEventListener("wheel", () => pauseFollow(5000), { passive: true });
  window.addEventListener("touchstart", () => pauseFollow(5000), { passive: true });
  window.addEventListener("touchmove", () => pauseFollow(5000), { passive: true });
  window.addEventListener("mousedown", e => {
    const isScrollbar = e.clientX >= document.documentElement.clientWidth;
    if (isScrollbar && document.documentElement.scrollHeight > innerHeight) pauseFollow(60000);
  });
  window.addEventListener("mouseup", () => {
    followPausedUntil = Math.min(followPausedUntil, performance.now() + 5000);
  });

  // ---- diagram popup ----
  let dgCurrentChord = null, dgVoicingIdx = 0, dgPreviewOn = false;
  try {
    const inst = localStorage.getItem("diagramInstrument");
    if (inst === "guitar" || inst === "piano" || inst === "ukulele") dgInstrument.value = inst;
    dgPreviewOn = localStorage.getItem("diagramPreview") === "on";
    dgPreviewToggle.checked = dgPreviewOn;
  } catch {}

  function countVoicings(name) {
    if (!window.ChordDiagrams || !name) return 1;
    const inst = dgInstrument.value;
    if (inst === "piano") return 1;
    const shapes = inst === "guitar"
      ? window.ChordDiagrams.guitarShapes(name)
      : window.ChordDiagrams.ukuleleShapes(name);
    return Math.max(1, shapes.length);
  }

  function drawDiagram() {
    if (!window.ChordDiagrams || !dgCurrentChord) return;
    window.ChordDiagrams.renderDiagram(dgSvg, dgCurrentChord, dgInstrument.value,
                                       { voicing: dgVoicingIdx });
    const n = countVoicings(dgCurrentChord);
    dgVoicing.textContent = n > 1 ? `${dgVoicingIdx + 1}/${n}` : "";
    dgPrev.disabled = dgVoicingIdx === 0;
    dgNext.disabled = dgVoicingIdx >= n - 1;
    dgName.textContent = dgCurrentChord;
  }

  function openDiagram(chordName) {
    dgCurrentChord = chordName;
    dgVoicingIdx = 0;
    diagramPopup.style.display = "flex";
    drawDiagram();
  }
  function closeDiagram() { diagramPopup.style.display = "none"; }

  dgInstrument.addEventListener("change", () => {
    try { localStorage.setItem("diagramInstrument", dgInstrument.value); } catch {}
    dgVoicingIdx = 0;
    drawDiagram();
  });
  dgPreviewToggle.addEventListener("change", () => {
    dgPreviewOn = dgPreviewToggle.checked;
    try { localStorage.setItem("diagramPreview", dgPreviewOn ? "on" : "off"); } catch {}
    if (!dgPreviewOn) nextDiagramBox.classList.remove("show");
  });
  dgPrev.addEventListener("click", () => { dgVoicingIdx = Math.max(0, dgVoicingIdx - 1); drawDiagram(); });
  dgNext.addEventListener("click", () => {
    const n = countVoicings(dgCurrentChord);
    dgVoicingIdx = Math.min(n - 1, dgVoicingIdx + 1);
    drawDiagram();
  });
  diagramPopup.addEventListener("click", e => { if (e.target === diagramPopup) closeDiagram(); });
  window.addEventListener("keydown", e => {
    if (e.key === "Escape" && diagramPopup.style.display === "flex") closeDiagram();
  });

  // next-chord live preview (called from the ticker)
  let ndgLastIdx = -1;
  function updateNextPreview() {
    if (!dgPreviewOn || !window.ChordDiagrams) return;
    const idx = App.findSegmentIndex(App.player.currentTime + S().calibOffset);
    const nextSeg = S().segments[idx + 1];
    if (!nextSeg) { nextDiagramBox.classList.remove("show"); return; }
    if (idx + 1 !== ndgLastIdx) {
      ndgLastIdx = idx + 1;
      const { main } = App.displayChord(nextSeg.chord);
      ndgName.textContent = main;
      window.ChordDiagrams.renderDiagram(ndgSvg, main, dgInstrument.value, { small: true });
    }
    nextDiagramBox.classList.add("show");
  }

  // ---- toolbar wiring (reads/writes App.state) ----
  function renderCalibVal() {
    calibVal.textContent = `${S().calibOffset >= 0 ? "+" : ""}${S().calibOffset.toFixed(2)}s`;
  }
  calibSlider.addEventListener("input", () => {
    S().calibOffset = parseFloat(calibSlider.value);
    try { localStorage.setItem("chordCalib_" + S().currentEngine, String(S().calibOffset)); } catch {}
    renderCalibVal();
    App.queueSettingsSave();
  });

  function renderSpeed() {
    speedVal.textContent = `${App.player.playbackRate.toFixed(2)}x`;
    speedSlider.value = String(App.player.playbackRate);
    el.querySelectorAll(".speedQuick").forEach(b => {
      b.classList.toggle("active", parseFloat(b.dataset.rate) === App.player.playbackRate);
    });
  }
  App.on("rate", renderSpeed);

  speedSlider.addEventListener("input", () => {
    App.setRate(parseFloat(speedSlider.value));
    App.queueSettingsSave();
  });
  el.querySelectorAll(".speedQuick").forEach(b => {
    b.addEventListener("click", () => { App.setRate(parseFloat(b.dataset.rate)); App.queueSettingsSave(); });
  });

  transposeSlider.addEventListener("input", () => {
    S().transpose = parseInt(transposeSlider.value, 10);
    transposeVal.textContent = String(S().transpose);
    refreshGridText();
    App.queueSettingsSave();
  });
  accidentalSel.addEventListener("change", () => {
    S().useFlats = accidentalSel.value === "flat";
    refreshGridText();
    App.queueSettingsSave();
  });
  capoInput.addEventListener("input", () => {
    S().capo = Math.max(0, Math.min(11, parseInt(capoInput.value || "0", 10) || 0));
    refreshGridText();
    App.queueSettingsSave();
  });

  function renderSimplifyBtns() {
    simplifyFullBtn.classList.toggle("active", S().simplifyMode === "full");
    simplifyTriadBtn.classList.toggle("active", S().simplifyMode === "triads");
  }
  simplifyFullBtn.addEventListener("click", () => {
    S().simplifyMode = "full";
    try { localStorage.setItem("chordSimplify", "full"); } catch {}
    renderSimplifyBtns();
    refreshGridText();
  });
  simplifyTriadBtn.addEventListener("click", () => {
    S().simplifyMode = "triads";
    try { localStorage.setItem("chordSimplify", "triads"); } catch {}
    renderSimplifyBtns();
    refreshGridText();
  });

  // ---- A-B loop ----
  function fmtLoop() {
    if (S().loopA === null || S().loopB === null) return "";
    return `${S().loopA.toFixed(1)}s → ${S().loopB.toFixed(1)}s`;
  }
  function doSetLoop(a, b) {
    if (a !== null && b !== null && b <= a) {
      loopWarn.style.display = "inline";
      setTimeout(() => { loopWarn.style.display = "none"; }, 2500);
      return;
    }
    loopWarn.style.display = "none";
    App.setLoop(a, b);
    loopInfo.textContent = fmtLoop();
    markLoopCells();
    App.feedMidiPractice();
  }
  setABtn.addEventListener("click", () => doSetLoop(App.player.currentTime, S().loopB));
  setBBtn.addEventListener("click", () => doSetLoop(S().loopA, App.player.currentTime));
  clearLoopBtn.addEventListener("click", () => doSetLoop(null, null));

  function handleShiftClick(seg) {
    if (shiftClickCount === 0 || S().loopA === null || S().loopB !== null) {
      doSetLoop(seg.start, null);
      shiftClickCount = 1;
    } else {
      doSetLoop(S().loopA, seg.end);
      shiftClickCount = 0;
    }
  }

  // ---- keyboard shortcuts (work in every view; guarded by song loaded) ----
  window.addEventListener("keydown", e => {
    const tag = (e.target.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select" || e.target.isContentEditable) {
      return;
    }
    if (!S().segments.length) return;
    if (e.key === " ") {
      e.preventDefault();
      if (App.player.paused) App.player.play(); else App.player.pause();
    } else if (e.key === "ArrowLeft" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      App.player.currentTime = Math.max(0, App.player.currentTime - 5);
    } else if (e.key === "ArrowRight" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      App.player.currentTime = Math.min(App.player.duration || 0, App.player.currentTime + 5);
    } else if (e.key === "[") {
      doSetLoop(App.player.currentTime, S().loopB);
    } else if (e.key === "]") {
      doSetLoop(S().loopA, App.player.currentTime);
    } else if (e.key === "l" || e.key === "L") {
      doSetLoop(null, null);
    }
    if (SCROLL_KEYS.has(e.key)) pauseFollow(5000);
  });

  // ---- grid rendering ----
  function markLoopCells() {
    cells.forEach((cell, i) => {
      const seg = S().segments[i];
      const inLoop = S().loopA !== null && S().loopB !== null && seg &&
        seg.end > S().loopA && seg.start < S().loopB;
      cell.classList.toggle("inloop", inLoop);
    });
  }

  // notes display: note names of the DISPLAYED chord (transpose+simplify,
  // capo ignored), spelled with the current sharp/flat setting
  let showNotes = false;
  try { showNotes = localStorage.getItem("cellShowNotes") === "on"; } catch {}
  const notesToggleBtn = $("notesToggleBtn");

  const SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const FLAT  = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
  const PC_OF = { C: 0, "C#": 1, D: 2, "D#": 3, E: 4, F: 5, "F#": 6,
                  G: 7, "G#": 8, A: 9, "A#": 10, B: 11 };

  function chordNotesText(name) {
    if (!showNotes || !window.ChordDiagrams) return "";
    const tones = window.ChordDiagrams.chordTones(name);
    if (!tones.length) return "";
    const names = S().useFlats ? FLAT : SHARP;
    return tones.map(t => names[PC_OF[t] ?? 0]).join(" ");
  }

  function renderNotesToggle() {
    notesToggleBtn.classList.toggle("active", showNotes);
  }
  renderNotesToggle();
  notesToggleBtn.addEventListener("click", () => {
    showNotes = !showNotes;
    try { localStorage.setItem("cellShowNotes", showNotes ? "on" : "off"); } catch {}
    renderNotesToggle();
    refreshGridText();
  });

  function refreshGridText() {
    const st = S();
    st.segments.forEach((seg, i) => {
      const cell = cells[i];
      if (!cell || cell.classList.contains("n")) return;
      const { main, capoShape } = App.displayChord(seg.chord);
      let html = `<div class="chord">${App.escapeHtml(main)}</div>`;
      if (capoShape) html += `<div class="capo">${App.escapeHtml(capoShape)}</div>`;
      const notesLine = chordNotesText(main);
      if (notesLine) html += `<div class="notes">${App.escapeHtml(notesLine)}</div>`;
      html += `<div class="time">${App.fmtTime(seg.start)}</div>`;
      html += `<span class="dgicon" title="查看指法">♩</span>`;
      cell.innerHTML = html;
      cell.querySelector(".dgicon").addEventListener("click", e => {
        e.stopPropagation();
        openDiagram(capoShape || main);
      });
    });
    el.querySelector("#keyVal").textContent = App.transposeKeyName(st.key);
    capoNote.textContent = st.capo > 0 ? `Capo ${st.capo}：按第二行的指法弹` : "";
    App.feedMidiPractice();
  }

  function rebuildGrid() {
    const st = S();
    cells = [];
    grid.innerHTML = "";
    const frag = document.createDocumentFragment();
    st.segments.forEach(seg => {
      const cell = document.createElement("div");
      const isN = seg.chord === "N";
      cell.className = "cell" + (isN ? " n" : "");
      if (!isN) {
        const { main, capoShape } = App.displayChord(seg.chord);
        let html = `<div class="chord">${App.escapeHtml(main)}</div>`;
        if (capoShape) html += `<div class="capo">${App.escapeHtml(capoShape)}</div>`;
        html += `<div class="time">${App.fmtTime(seg.start)}</div>`;
        html += `<span class="dgicon" title="查看指法">♩</span>`;
        cell.innerHTML = html;
        cell.querySelector(".dgicon").addEventListener("click", e => {
          e.stopPropagation();
          openDiagram(capoShape || main);
        });
        cell.addEventListener("click", e => {
          if (e.shiftKey) { handleShiftClick(seg); return; }
          App.player.currentTime = seg.start;
          resumeFollow();
          followNow();
        });
      } else {
        cell.innerHTML = `<div class="chord">·</div>`;
      }
      cells.push(cell);
      frag.appendChild(cell);
    });
    grid.appendChild(frag);
    grid.style.display = "grid";
    shiftClickCount = 0;
    refreshGridText();
    markLoopCells();
  }

  // ---- MIDI practice + summary ----
  function feedPractice() {
    App.feedMidiPractice();
    App.MidiPanelBridge.paintCell = (segIdx, ok) => {
      const cell = cells[segIdx];
      if (!cell) return;
      cell.classList.remove("practice-ok", "practice-miss");
      if (ok === true) cell.classList.add("practice-ok");
      else if (ok === false) cell.classList.add("practice-miss");
    };
  }

  App.on("ended", showPracticeSummary);
  function showPracticeSummary() {
    if (!active) return;  // only show when this view is visible
    if (!window.MidiPanel || !window.MidiPanel.getPracticeStats) return;
    const stats = window.MidiPanel.getPracticeStats();
    if (!stats.segments || !stats.total) return;
    const pct = Math.round(100 * stats.correct / stats.total);
    const missCounts = {};
    stats.segments.forEach((seg, i) => {
      if (stats.segDone && stats.segDone[i] === false) {
        missCounts[seg.chord] = (missCounts[seg.chord] || 0) + 1;
      }
    });
    const topMissed = Object.entries(missCounts)
      .sort((a, b) => b[1] - a[1]).slice(0, 5);
    let html = `<div>准确率 <b>${pct}%</b>（正确 ${stats.correct}/${stats.total}）</div>`;
    if (topMissed.length) {
      html += `<div class="missed">最常错过的和弦：` +
        topMissed.map(([c, n]) => `${App.escapeHtml(c)} ×${n}`).join("　") + `</div>`;
    }
    practiceSummaryBody.innerHTML = html;
    practiceSummary.style.display = "block";
  }

  // ---- scroll helpers ----
  function followNow() {
    const cur = cells[S().currentIndex];
    if (!cur || !cur.scrollIntoView) return;
    cur.scrollIntoView({ block: "center", behavior: "smooth" });
    lastAutoScroll = performance.now();
  }
  function needsScroll(cell) {
    const rect = cell.getBoundingClientRect();
    const margin = innerHeight * 0.2;
    return rect.top < margin || rect.bottom > innerHeight - margin;
  }
  resumeBtn.addEventListener("click", () => {
    resumeFollow();
    followNow();
    resumeBtn.style.display = "none";
  });

  // ---- the per-view ticker (registered with App) ----
  App.addTicker("full", idx => {
    if (!cells.length) return;
    if (idx !== S().currentIndex) return;
    // highlight updates
    if (idx !== lastHighlightIdx) {
      const prev = cells[lastHighlightIdx], cur = cells[idx], next = cells[idx + 1];
      if (prev) { prev.classList.remove("current", "next"); }
      if (cur && !cur.classList.contains("n")) cur.classList.add("current");
      if (next && !next.classList.contains("n")) next.classList.add("next");
      lastHighlightIdx = idx;
      // docked piano follows the current chord (same voicing fn as practice)
      if (window.DockPiano) {
        const curSeg = S().segments[idx];
        const nxtSeg = S().segments[idx + 1];
        const curName = curSeg ? App.displayChord(curSeg.chord).main : null;
        const nxtName = nxtSeg ? App.displayChord(nxtSeg.chord).main : null;
        window.DockPiano.setChords(
          curName === "N" ? null : curName, nxtName === "N" ? null : nxtName);
      }
    }
    const cur = cells[idx];
    const playing = !App.player.paused && !App.player.ended;
    const outOfView = cur && cur.getBoundingClientRect().bottom < 0 ||
                      cur.getBoundingClientRect().top > innerHeight;
    if (!followActive() && outOfView) resumeBtn.style.display = "block";
    else resumeBtn.style.display = "none";
    if (playing && followActive() && cur && needsScroll(cur) &&
        performance.now() - lastAutoScroll > 700) {
      followNow();
    }
    updateNextPreview();
  });
  let lastHighlightIdx = -1;

  // ---- song change: rebuild UI ----
  App.on("song", () => {
    const st = S();
    if (!st.segments.length) {
      // song cleared
      grid.innerHTML = "";
      grid.style.display = "none";
      infoEl.style.display = "none";
      calibRow.style.display = "none";
      el.querySelector("#practiceBar").style.display = "none";
      practiceSummary.style.display = "none";
      return;
    }
    el.querySelector("#keyVal").textContent = st.key;
    el.querySelector("#tempoVal").textContent = st.tempo ? `${Math.round(st.tempo)} BPM` : "-";
    el.querySelector("#durVal").textContent = st.duration ? App.fmtTime(st.duration) : "-";
    infoEl.style.display = "grid";
    calibRow.style.display = "flex";
    el.querySelector("#practiceBar").style.display = "flex";
    practiceSummary.style.display = "none";
    // sync toolbar from state
    transposeSlider.value = String(st.transpose);
    transposeVal.textContent = String(st.transpose);
    capoInput.value = String(st.capo);
    accidentalSel.value = st.useFlats ? "flat" : "sharp";
    renderSimplifyBtns();
    calibSlider.value = String(st.calibOffset);
    renderCalibVal();
    renderSpeed();
    loopInfo.textContent = fmtLoop();
    lastHighlightIdx = -1;
    rebuildGrid();
    feedPractice();
    resumeFollow();
  });

  // ---- practice mode badge: always show why playback pauses -------------
  const practiceBadge = $("practiceBadge");
  const practiceBadgeText = $("practiceBadgeText");
  $("practiceBadgeOff").addEventListener("click", () => {
    if (window.MidiPanel && window.MidiPanel.setPracticeMode) {
      window.MidiPanel.setPracticeMode("off");
    }
  });
  function refreshPracticeBadge() {
    const mp = window.MidiPanel;
    const mode = mp && mp.getPracticeMode ? mp.getPracticeMode() : "off";
    if (mode === "off") {
      practiceBadge.classList.remove("show", "warn");
      return;
    }
    practiceBadge.classList.add("show");
    practiceBadge.classList.remove("warn");
    practiceBadgeText.textContent = mode === "wait"
      ? "练习模式：等待（弹对才继续）" : "练习模式：跟弹";
  }
  if (window.MidiPanel && window.MidiPanel.onPracticeModeChange) {
    window.MidiPanel.onPracticeModeChange(refreshPracticeBadge);
  }

  // ---- view lifecycle ----
  let dockRegistered = false, pianoBtn = null;
  const dockSlot = $("dockSlot");

  return {
    el,
    mount() {
      // the MIDI panel lives in THIS view's DOM; midi.js init() binds to it.
      // Call it on every mount (idempotent: re-binds to the live elements).
      if (window.MidiPanel && window.MidiPanel.init) {
        window.MidiPanel.init(document.getElementById("midiPanel"));
      }
      refreshPracticeBadge();
      if (!active) {
        active = true;
        // move the shared audio element into this view (keeps playing)
        if (App.player.parentElement !== playerSlot) playerSlot.appendChild(App.player);
        playerSlot.style.display = "block";
        // docked piano: registered once, default OFF in the full view
        if (window.DockPiano && !dockRegistered) {
          dockRegistered = true;
          window.DockPiano.registerSlot("full", dockSlot);
          window.DockPiano.listenMidi();
          window.DockPiano.applyForView("full");
          if (!pianoBtn) {
            pianoBtn = document.createElement("button");
            pianoBtn.className = "pbtn";
            pianoBtn.textContent = "🎹 键盘";
            pianoBtn.addEventListener("click", () => {
              const vis = dockSlot.querySelector(".dock-wrap");
              const on = vis && vis.style.display !== "none";
              window.DockPiano.setVisible("full", !on);
            });
            el.querySelector("#practiceBar .group:last-child").appendChild(pianoBtn);
          }
        }
      }
      if (S().songId) {
        // ensure the toolbar reflects current state (e.g. after focus-view edits)
        transposeSlider.value = String(S().transpose);
        transposeVal.textContent = String(S().transpose);
        renderSpeed();
      }
    },
    deactivate() {
      active = false;
    },
  };
})();

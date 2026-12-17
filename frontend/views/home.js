/* Home view: YouTube input, file upload, song library cards. */
window.HomeView = (() => {
  "use strict";

  const el = document.createElement("div");
  el.className = "view";
  el.id = "viewHome";
  el.innerHTML = `
    <div class="container">
      <div id="ytRow">
        <input id="ytInput" type="text" placeholder="粘贴 YouTube 链接，例如 https://youtu.be/..."
               spellcheck="false">
        <button id="ytBtn">分析</button>
      </div>
      <p class="hint">或者拖拽/上传音频文件</p>

      <div id="dropzone">
        <p class="big">点击选择 MP3 / WAV，或拖拽文件到这里</p>
        <p>分析约需 10–60 秒，结果会缓存，同一文件下次秒开</p>
      </div>
      <input id="fileInput" type="file" accept=".mp3,.wav,audio/mpeg,audio/wav">

      <div id="status"></div>

      <h2 style="font-size:18px;margin:28px 0 12px">📚 我的曲库</h2>
      <input id="librarySearch" type="text" placeholder="搜索歌曲…"
             style="width:100%;background:var(--panel);color:var(--text);
                    border:1px solid var(--border);border-radius:8px;
                    padding:10px 14px;font-size:14px;outline:none;margin-bottom:12px">
      <div id="libraryList" class="lib-grid"></div>
    </div>`;

  const $ = id => el.querySelector("#" + id);
  const statusEl = $("status");
  const ytInput = $("ytInput"), ytBtn = $("ytBtn");
  const dropzone = $("dropzone"), fileInput = $("fileInput");
  const librarySearch = $("librarySearch"), libraryList = $("libraryList");
  let librarySongs = [];
  let mounted = false;

  function setLoading(msg) {
    statusEl.innerHTML = `<div class="loading"><div class="spinner"></div><div>${App.escapeHtml(msg)}</div></div>`;
  }
  function showError(msg) {
    statusEl.innerHTML = `<div class="error">${App.escapeHtml(msg)}</div>`;
  }
  function showMessage(msg) { showError(msg); }

  // ---- upload ----
  dropzone.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    if (fileInput.files.length) handleFile(fileInput.files[0]);
  });
  ["dragenter", "dragover"].forEach(ev =>
    dropzone.addEventListener(ev, e => { e.preventDefault(); dropzone.classList.add("drag"); })
  );
  ["dragleave", "drop"].forEach(ev =>
    dropzone.addEventListener(ev, e => { e.preventDefault(); dropzone.classList.remove("drag"); })
  );
  dropzone.addEventListener("drop", e => {
    if (e.dataTransfer.files.length) handleFile(e.dataTransfer.files[0]);
  });

  function handleFile(file) {
    setLoading(`正在分析：${file.name}（约 10–60 秒）`);
    const form = new FormData();
    form.append("file", file);
    fetch("/analyze", { method: "POST", body: form })
      .then(App.readJsonOrError)
      .then(data => {
        App.loadSong(file, data);
        location.hash = `#/song/${data.library_id}`;
      })
      .catch(err => showError(`分析失败：${err.message}`));
  }

  // ---- YouTube ----
  ytBtn.addEventListener("click", () => {
    const url = ytInput.value.trim();
    if (!url) { showError("请先粘贴一个 YouTube 链接"); return; }
    analyzeYouTube(url);
  });
  ytInput.addEventListener("keydown", e => {
    if (e.key === "Enter") {
      e.preventDefault();
      const url = ytInput.value.trim();
      if (url) analyzeYouTube(url);
    }
  });

  function analyzeYouTube(url) {
    setLoading("正在下载并分析 YouTube 音频（可能需要 1–2 分钟）…");
    ytBtn.disabled = true;
    fetch("/analyze-youtube", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    })
      .then(App.readJsonOrError)
      .then(data => {
        App.loadSong(null, data);
        location.hash = `#/song/${data.library_id || data.video_id}`;
      })
      .catch(err => showError(`YouTube 分析失败：${err.message}`))
      .finally(() => { ytBtn.disabled = false; });
  }

  // ---- library cards ----
  function fmtDate(iso) {
    if (!iso) return "";
    const d = new Date(iso.replace(" ", "T"));
    if (isNaN(d)) return iso;
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  }

  async function loadLibrary() {
    try {
      const res = await fetch("/library");
      librarySongs = await App.readJsonOrError(res);
      renderLibrary();
    } catch (err) {
      libraryList.innerHTML = `<div class="lib-empty">加载失败：${App.escapeHtml(err.message)}</div>`;
    }
  }

  function renderLibrary() {
    const q = librarySearch.value.trim().toLowerCase();
    const songs = librarySongs.filter(s =>
      !q || (s.title || "").toLowerCase().includes(q)
    );
    if (!songs.length) {
      libraryList.innerHTML = `<div class="lib-empty">${
        q ? "没有匹配的歌曲" : "曲库为空——上传或分析一首歌后自动保存"}</div>`;
      return;
    }
    const frag = document.createDocumentFragment();
    for (const s of songs) {
      const card = document.createElement("div");
      card.className = "lib-card";
      card.innerHTML =
        `<div class="t">${App.escapeHtml(s.title)}</div>` +
        `<div class="m">${App.escapeHtml(s.key || "-")} · ${Math.round(s.tempo || 0)} BPM · ` +
        `${s.source === "youtube" ? "YouTube" : "上传"} · ${fmtDate(s.last_opened_at)}</div>` +
        `<div class="btns"></div>`;
      const btns = card.querySelector(".btns");

      const renameBtn = document.createElement("button");
      renameBtn.className = "lib-btn";
      renameBtn.textContent = "✎ 重命名";
      renameBtn.addEventListener("click", async e => {
        e.stopPropagation();
        const name = prompt("新的歌曲名：", s.title);
        if (!name || !name.trim()) return;
        await fetch(`/library/${encodeURIComponent(s.id)}/rename`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: name.trim() }),
        });
        s.title = name.trim();
        renderLibrary();
      });
      btns.appendChild(renameBtn);

      const delBtn = document.createElement("button");
      delBtn.className = "lib-btn del";
      delBtn.textContent = "🗑 删除";
      delBtn.addEventListener("click", async e => {
        e.stopPropagation();
        if (!confirm(`确定删除「${s.title}」？缓存的音频和分析结果也会删除。`)) return;
        await fetch(`/library/${encodeURIComponent(s.id)}`, { method: "DELETE" });
        librarySongs = librarySongs.filter(x => x.id !== s.id);
        renderLibrary();
      });
      btns.appendChild(delBtn);

      // open -> Full view
      card.addEventListener("click", () => {
        location.hash = `#/song/${s.id}`;
      });
      frag.appendChild(card);
    }
    libraryList.innerHTML = "";
    libraryList.appendChild(frag);
  }
  librarySearch.addEventListener("input", renderLibrary);

  return {
    el,
    mount() {
      if (!mounted) { mounted = true; }
      loadLibrary();
    },
    deactivate() {},
    showMessage,
  };
})();

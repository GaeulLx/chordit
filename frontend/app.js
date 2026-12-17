/* Chordit app shell: hash router, header/nav, view lifecycle.
 *
 * Routes: #/ (home), #/song/<id> (full), #/focus/<id> (focus).
 * The router asks the active view to deactivate (detach its tickers) and
 * the new view to activate. Views are defined in views/*.js and register
 * themselves here via AppShell.registerView().
 */
window.AppShell = (() => {
  "use strict";

  const views = {};        // name -> {mount, activate, deactivate, el}
  let currentRoute = null;

  // ---- DOM scaffolding (static in index.html) ------------------------------
  const header = document.getElementById("appHeader");
  const viewRoot = document.getElementById("viewRoot");

  function registerView(name, def) {
    views[name] = def;
    if (def.el) viewRoot.appendChild(def.el);
  }

  // ---- header -----------------------------------------------------------------
  function renderHeader(songActive, viewName) {
    const song = App.state;
    header.innerHTML = `
      <span class="logo" id="navLogo">🎸 Chordit</span>
      ${songActive ? `
        <span class="songtitle">${App.escapeHtml(song.title || "")}</span>
        <span class="tabs">
          <button class="tab ${viewName === "full" ? "active" : ""}" id="tabFull">完整</button>
          <button class="tab ${viewName === "focus" ? "active" : ""}" id="tabFocus">专注</button>
        </span>` : ""}
    `;
    document.getElementById("navLogo").addEventListener("click",
      () => { location.hash = "#/"; });
    if (songActive) {
      document.getElementById("tabFull").addEventListener("click",
        () => { location.hash = `#/song/${song.songId}`; });
      document.getElementById("tabFocus").addEventListener("click",
        () => { location.hash = `#/focus/${song.songId}`; });
    }
  }

  // ---- routing -------------------------------------------------------------------
  function parseHash() {
    const h = location.hash || "#/";
    if (h.startsWith("#/song/")) return { name: "full", id: h.slice("#/song/".length) };
    if (h.startsWith("#/focus/")) return { name: "focus", id: h.slice("#/focus/".length) };
    return { name: "home", id: null };
  }

  async function route() {
    const r = parseHash();

    // song routes need a loaded song
    if ((r.name === "full" || r.name === "focus") && r.id) {
      if (App.state.songId !== r.id) {
        // load from library (fresh page / bookmark / different song)
        const ok = await openFromLibrary(r.id);
        if (!ok) return;  // openFromLibrary redirected home with a message
      }
    }

    if (currentRoute) {
      const prev = views[currentRoute];
      if (prev && prev.deactivate) prev.deactivate();
      if (prev && prev.el) prev.el.classList.remove("active");
    }

    const view = views[r.name];
    if (!view) { location.hash = "#/"; return; }

    // switching to Home pauses playback (song stays loaded)
    if (r.name === "home" && !App.player.paused) App.player.pause();

    if (view.mount) view.mount();
    view.el.classList.add("active");
    App.setActiveTicker(r.name);
    renderHeader(r.name === "full" || r.name === "focus", r.name);
    currentRoute = r.name;
  }

  async function openFromLibrary(id) {
    try {
      const res = await fetch(`/library/${encodeURIComponent(id)}`);
      const data = await App.readJsonOrError(res);
      App.loadSong(null, data);
      return true;
    } catch (err) {
      // unknown id: go home with a message
      location.hash = "#/";
      const home = views.home;
      if (home && home.showMessage) home.showMessage(`打开歌曲失败：${err.message}`);
      return false;
    }
  }

  window.addEventListener("hashchange", route);

  return { registerView, route, parseHash };
})();

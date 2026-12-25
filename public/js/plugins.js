// Client plugin framework: loads enabled add-ons from /api/plugins, provides stable hooks, and manages Settings toggles.
// Classic script: shares globals with core.js/icons.js; loaded right after core.js in index.html.
var Plugins = (() => {
  const listeners = new Map(); // eventName -> Set<fn>
  const defs = new Map(); // id -> { mount, unmount }
  const mounted = new Map(); // id -> { def, cleanups: Set<fn>, buttons: HTMLElement[] }
  const catalogById = new Map(); // id -> plugin metadata from /api/plugins
  let catalog = [];
  let activeView = null; // { pluginId, id }
  let loadedOnce = false;

  function on(name, fn) {
    if (typeof fn !== "function") return () => {};
    let set = listeners.get(name);
    if (!set) {
      set = new Set();
      listeners.set(name, set);
    }
    set.add(fn);
    return () => set.delete(fn);
  }

  function emit(name, payload) {
    const set = listeners.get(name);
    if (!set || !set.size) return;
    for (const fn of [...set]) {
      try {
        fn(payload);
      } catch (err) {
        console.error(`Plugins.emit("${name}") handler error:`, err);
      }
    }
  }

  function closeView() {
    const prev = activeView;
    activeView = null;
    const view = $("pluginView");
    if (view) {
      view.hidden = true;
      delete view.dataset.plugin;
      delete view.dataset.view;
    }
    const body = $("pluginViewBody");
    if (body) body.innerHTML = "";
    const logEl = $("log");
    const formEl = $("form");
    if (logEl) logEl.hidden = false;
    if (formEl) formEl.hidden = false;
    if (prev && typeof prev.onClose === "function") {
      try {
        prev.onClose();
      } catch (err) {
        console.error(`Plugin "${prev.pluginId}" view onClose error:`, err);
      }
    }
  }

  function openViewFor(pluginId, opts) {
    const view = $("pluginView");
    const titleEl = $("pluginViewTitle");
    const bodyEl = $("pluginViewBody");
    if (!view || !titleEl || !bodyEl) return;
    if (activeView) {
      const prev = activeView;
      activeView = null;
      if (typeof prev.onClose === "function") {
        try {
          prev.onClose();
        } catch (err) {
          console.error(`Plugin "${prev.pluginId}" view onClose error:`, err);
        }
      }
    }
    const { id = "", title = "", render, onClose } = opts || {};
    const logEl = $("log");
    const formEl = $("form");
    if (logEl) logEl.hidden = true;
    if (formEl) formEl.hidden = true;
    titleEl.textContent = title;
    bodyEl.innerHTML = "";
    view.dataset.plugin = pluginId;
    view.dataset.view = id;
    view.hidden = false;
    activeView = { pluginId, id, onClose };
    if (typeof render === "function") {
      try {
        render(bodyEl);
      } catch (err) {
        console.error(`Plugin "${pluginId}" openView render error:`, err);
      }
    }
  }

  function createApi(pluginId, rec) {
    return {
      on(name, fn) {
        const unsub = on(name, fn);
        rec.cleanups.add(unsub);
        return () => {
          unsub();
          rec.cleanups.delete(unsub);
        };
      },
      state,
      runs,
      perms,
      sessionModels,
      addHeaderButton(opts) {
        const host = $("pluginBtns");
        if (!host) return null;
        const { id = "", icon: ic = "", title = "", onClick } = opts || {};
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "pbtn plugin-btn";
        btn.dataset.plugin = pluginId;
        if (id) btn.dataset.pluginBtn = id;
        const label = title || id || pluginId;
        btn.title = label;
        btn.setAttribute("aria-label", label);
        if (typeof ic === "string" && ic.trim().startsWith("<")) {
          btn.innerHTML = ic;
        } else if (typeof ic === "string" && typeof ICONS !== "undefined" && ICONS[ic]) {
          btn.innerHTML = icon(ic, 20);
        } else {
          btn.textContent = ic || label[0] || "P";
        }
        if (typeof onClick === "function") {
          btn.addEventListener("click", (ev) => {
            try {
              onClick(ev);
            } catch (err) {
              console.error(`Plugin "${pluginId}" header button error:`, err);
            }
          });
        }
        host.append(btn);
        rec.buttons.push(btn);
        return btn;
      },
      openView(opts) {
        openViewFor(pluginId, opts);
      },
      closeView,
      icon,
    };
  }

  function mountPlugin(id) {
    const def = defs.get(id);
    if (!def || mounted.has(id)) return;
    const rec = { def, cleanups: new Set(), buttons: [] };
    mounted.set(id, rec);
    if (typeof def.mount === "function") {
      try {
        def.mount(createApi(id, rec));
      } catch (err) {
        console.error(`Plugin "${id}" mount error:`, err);
      }
    }
  }

  function unloadPlugin(id) {
    const rec = mounted.get(id);
    if (rec) {
      if (typeof rec.def?.unmount === "function") {
        try {
          rec.def.unmount();
        } catch (err) {
          console.error(`Plugin "${id}" unmount error:`, err);
        }
      }
      for (const fn of rec.cleanups) {
        try { fn(); } catch {}
      }
      for (const btn of rec.buttons) btn.remove();
      mounted.delete(id);
    }
    if (activeView?.pluginId === id) closeView();
    document.querySelectorAll(`[data-plugin="${CSS.escape(id)}"]`).forEach((el) => {
      if (el.tagName === "LINK" || el.tagName === "SCRIPT" || el.classList.contains("plugin-btn")) el.remove();
    });
    defs.delete(id);
  }

  function loadScript(id, file) {
    return new Promise((resolve) => {
      const s = document.createElement("script");
      s.src = `/plugins/${encodeURIComponent(id)}/${encodeURIComponent(file)}`;
      s.dataset.plugin = id;
      s.onload = () => resolve(true);
      s.onerror = (err) => {
        console.error(`Plugin "${id}" failed to load script "${file}":`, err);
        resolve(false);
      };
      document.head.append(s);
    });
  }

  async function loadPlugin(p) {
    if (!p || mounted.has(p.id)) return;
    if (defs.has(p.id)) {
      mountPlugin(p.id);
      return;
    }
    for (const file of p.styles || []) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = `/plugins/${encodeURIComponent(p.id)}/${encodeURIComponent(file)}`;
      link.dataset.plugin = p.id;
      document.head.append(link);
    }
    for (const file of p.scripts || []) {
      await loadScript(p.id, file);
    }
    if (defs.has(p.id) && !mounted.has(p.id)) {
      const meta = catalogById.get(p.id);
      if (!meta || meta.enabled) mountPlugin(p.id);
    }
  }

  function register(id, def) {
    if (!id || !def || typeof def !== "object") return;
    defs.set(id, def);
    const meta = catalogById.get(id);
    if (!meta || meta.enabled) {
      mountPlugin(id);
    }
  }

  function renderSettings() {
    const list = $("pluginList");
    if (!list) return;
    if (!catalog.length) {
      list.innerHTML = '<div class="plugin-empty">No plugins installed.</div>';
      return;
    }
    list.innerHTML = catalog
      .map(
        (p) =>
          `<label class="plugin-row" data-plugin-id="${esc(p.id)}">` +
            `<span class="plugin-info">` +
              `<span class="plugin-head">` +
                `<span class="plugin-name">${esc(p.name)}</span>` +
                `${p.version ? `<span class="plugin-ver mono">${esc(p.version)}</span>` : ""}` +
              `</span>` +
              `${p.description ? `<small class="plugin-desc">${esc(p.description)}</small>` : ""}` +
            `</span>` +
            `<input type="checkbox" data-plugin-toggle="${esc(p.id)}" aria-label="Enable ${esc(p.name)}"${p.enabled ? " checked" : ""}>` +
          `</label>`,
      )
      .join("");
  }

  async function refreshCatalog(loadEnabled = false) {
    try {
      const list = await getJson("/api/plugins");
      if (!Array.isArray(list)) return;
      catalog = list;
      catalogById.clear();
      for (const p of catalog) catalogById.set(p.id, p);
      renderSettings();
      if (loadEnabled) {
        for (const p of catalog) {
          if (p.enabled) await loadPlugin(p);
        }
      }
    } catch (err) {
      console.error("Plugins: failed to fetch /api/plugins:", err);
    }
  }

  function bindUi() {
    $("pluginViewClose")?.addEventListener("click", closeView);
    addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Escape" && $("pluginView") && !$("pluginView").hidden) {
          if (document.querySelector("dialog[open]")) return;
          e.preventDefault();
          e.stopImmediatePropagation();
          closeView();
        }
      },
      true,
    );

    $("pluginList")?.addEventListener("change", async (e) => {
      const box = e.target.closest("input[data-plugin-toggle]");
      if (!box) return;
      const id = box.dataset.pluginToggle;
      const enabled = box.checked;
      box.disabled = true;
      try {
        const r = await fetch(`/api/plugins/${encodeURIComponent(id)}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ enabled }),
        });
        await checkAuth(r);
        if (!r.ok) {
          const j = await r.json().catch(() => ({}));
          throw new Error(j.error || `HTTP ${r.status}`);
        }
        const meta = catalogById.get(id);
        if (meta) meta.enabled = enabled;
        if (enabled) await loadPlugin(meta);
        else unloadPlugin(id);
      } catch (err) {
        console.error(`Plugins: failed to toggle "${id}":`, err);
        box.checked = !enabled;
      } finally {
        box.disabled = false;
      }
    });

    const dlg = $("setDlg");
    if (dlg && typeof MutationObserver === "function") {
      new MutationObserver(() => {
        if (dlg.open) refreshCatalog(false);
      }).observe(dlg, { attributes: true, attributeFilter: ["open"] });
    }
  }

  function boot() {
    if (loadedOnce) return;
    loadedOnce = true;
    bindUi();
    refreshCatalog(true);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    queueMicrotask(boot);
  }

  return { register, on, emit, closeView };
})();

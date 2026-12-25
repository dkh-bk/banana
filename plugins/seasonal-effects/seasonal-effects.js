(() => {
  "use strict";

  const PLUGIN_ID = "seasonal-effects";
  const STORAGE_KEY = "seasonalEffect";
  const MUSIC_KEY = "seasonalMusic";
  const FLAKES = 30;
  const PETALS = 18;
  const MASTER_GAIN = 0.12;
  const LOOKAHEAD = 0.6;
  const SNOWFLAKE_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">' +
    '<path d="M12 2v20M4 6l16 12M20 6 4 18M12 2 9 5m3-3 3 3M12 22l-3-3m3 3 3-3M4 6l.2 4M4 6l3.8 1M20 6l-.2 4M20 6l-3.8 1M4 18l3.8-1M4 18l.2-4M20 18l-3.8-1M20 18l-.2-4"/>' +
    "</svg>";
  const SNOWFLAKE_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">' +
    '<path d="M12 2v20M4 6l16 12M20 6 4 18"/></svg>';
  const TET_ICON =
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
    '<path d="M12 3c3 3 3 7 0 9-3-2-3-6 0-9Zm0 18c-3-3-3-7 0-9 3 2 3 6 0 9ZM3 12c3-3 7-3 9 0-2 3-6 3-9 0Zm18 0c-3 3-7 3-9 0 2-3 6-3 9 0Z" opacity=".85"/></svg>';

  // Jingle Bells chorus in C: bars 1-4, bars 5-8, repeat 1-4, bars 9-12.
  const JB_A = [
    ["E4", 1], ["E4", 1], ["E4", 2], ["E4", 1], ["E4", 1], ["E4", 2],
    ["E4", 1], ["G4", 1], ["C4", 1.5], ["D4", 0.5], ["E4", 4],
  ];
  const JB_B = [
    ["F4", 1], ["F4", 1], ["F4", 1.5], ["F4", 0.5], ["F4", 1], ["E4", 1],
    ["E4", 1], ["E4", 0.5], ["E4", 0.5], ["E4", 1], ["D4", 1], ["D4", 1], ["E4", 1],
    ["D4", 2], ["G4", 2],
  ];
  const JB_C = [
    ["F4", 1], ["F4", 1], ["F4", 1.5], ["F4", 0.5], ["F4", 1], ["E4", 1],
    ["E4", 1], ["E4", 0.5], ["E4", 0.5], ["G4", 1], ["G4", 1], ["F4", 1], ["D4", 1],
    ["C4", 4],
  ];
  // Auld Lang Syne in F, pickup C4.
  const ALS_NOTES = [
    ["C4", 1],
    ["F4", 1.5], ["F4", 0.5], ["F4", 1], ["A4", 1],
    ["G4", 1.5], ["F4", 0.5], ["G4", 1], ["A4", 1],
    ["F4", 1.5], ["F4", 0.5], ["A4", 1], ["C5", 1],
    ["D5", 3], ["D5", 1],
    ["C5", 1.5], ["A4", 0.5], ["A4", 1], ["F4", 1],
    ["G4", 1.5], ["F4", 0.5], ["G4", 1], ["A4", 1],
    ["F4", 1.5], ["D4", 0.5], ["D4", 1], ["C4", 1],
    ["F4", 3], [null, 1],
  ];

  let layer = null;
  let viewEl = null;
  let musicInput = null;
  let musicLabel = null;
  let pillHost = null;
  let pillEl = null;
  let track = null;
  let currentId = "off";
  let musicOn = false;

  let audio = null;
  let master = null;
  let activeNotes = [];
  let fileSource = null;
  let musicTimer = null;
  let musicToken = 0;
  let gestureArmed = false;

  const NOTE_OFFSETS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

  function noteFreq(name) {
    const midi = 12 * (Number(name.slice(-1)) + 1) + NOTE_OFFSETS[name[0]];
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  function ensureAudio() {
    if (!audio) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      audio = new Ctx();
      master = audio.createGain();
      master.gain.value = MASTER_GAIN;
      master.connect(audio.destination);
    }
    if (audio.state === "suspended") {
      audio.resume().catch(() => {});
      armGestureResume();
    }
    return audio;
  }

  function onGesture() {
    removeGestureResume();
    if (audio && audio.state === "suspended") audio.resume().catch(() => {});
  }

  function armGestureResume() {
    if (gestureArmed) return;
    gestureArmed = true;
    document.addEventListener("pointerdown", onGesture, true);
    document.addEventListener("keydown", onGesture, true);
  }

  function removeGestureResume() {
    if (!gestureArmed) return;
    gestureArmed = false;
    document.removeEventListener("pointerdown", onGesture, true);
    document.removeEventListener("keydown", onGesture, true);
  }

  function playNote(ctx, freq, time, dur) {
    const decay = Math.max(0.18, Math.min(1.2, dur * 0.95));
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.55, time);
    env.gain.exponentialRampToValueAtTime(0.001, time + decay);
    env.connect(master);
    const sine = ctx.createOscillator();
    sine.type = "sine";
    sine.frequency.value = freq;
    sine.connect(env);
    const overtone = ctx.createOscillator();
    overtone.type = "triangle";
    overtone.frequency.value = freq * 2;
    const overtoneGain = ctx.createGain();
    overtoneGain.gain.value = 0.22;
    overtone.connect(overtoneGain);
    overtoneGain.connect(env);
    const end = time + decay + 0.02;
    sine.start(time);
    overtone.start(time);
    sine.stop(end);
    overtone.stop(end);
    activeNotes.push({ nodes: [sine, overtone], end });
  }

  function playBuiltin(ctx, effect, token) {
    const { title, beat, notes } = effect.tune;
    let index = 0;
    let next = ctx.currentTime + 0.05;
    const pump = () => {
      if (token !== musicToken) return;
      activeNotes = activeNotes.filter((n) => n.end > ctx.currentTime);
      while (next < ctx.currentTime + LOOKAHEAD) {
        const [note, beats] = notes[index];
        const dur = beats * beat;
        if (note) playNote(ctx, noteFreq(note), next, dur);
        next += dur;
        index = (index + 1) % notes.length;
      }
      musicTimer = setTimeout(pump, 200);
    };
    pump();
    setTrack("builtin", `${title} · built-in`);
  }

  function playBuffer(ctx, effect, buffer, token) {
    if (token !== musicToken) return;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.connect(master);
    src.start();
    fileSource = src;
    setTrack("file", `${effect.id}.mp3 · your file`);
  }

  function stopMusic() {
    musicToken++;
    if (musicTimer) {
      clearTimeout(musicTimer);
      musicTimer = null;
    }
    for (const entry of activeNotes) {
      for (const node of entry.nodes) {
        try {
          node.stop();
        } catch {}
      }
    }
    activeNotes = [];
    if (fileSource) {
      try {
        fileSource.stop();
      } catch {}
      fileSource = null;
    }
    clearTrack();
  }

  function startMusic(effect) {
    stopMusic();
    if (!effect || effect.id === "off" || !effect.tune) return;
    const token = musicToken;
    const ctx = ensureAudio();
    if (!ctx) return;
    fetch(`/plugins/seasonal-effects/${effect.id}.mp3`)
      .then(async (res) => {
        if (token !== musicToken) return;
        if (res.ok) {
          try {
            const buffer = await ctx.decodeAudioData(await res.arrayBuffer());
            if (token !== musicToken) return;
            playBuffer(ctx, effect, buffer, token);
            return;
          } catch {}
        }
        if (token !== musicToken) return;
        playBuiltin(ctx, effect, token);
      })
      .catch(() => {
        if (token === musicToken) playBuiltin(ctx, effect, token);
      });
  }

  function syncMusic() {
    stopMusic();
    if (!musicOn || currentId === "off") return;
    const effect = EFFECTS.find((e) => e.id === currentId);
    if (effect) startMusic(effect);
  }

  function createLayer(rootClass, pieceClass, count) {
    if (layer) return;
    const host = document.createElement("div");
    host.className = rootClass;
    host.setAttribute("aria-hidden", "true");
    let seed = 7;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let i = 0; i < count; i++) {
      const piece = document.createElement("span");
      const big = i % 5 === 0;
      piece.className = pieceClass;
      piece.style.setProperty("--x", (rnd() * 98).toFixed(1) + "%");
      piece.style.setProperty("--y", (rnd() * 92).toFixed(1) + "%");
      piece.style.setProperty("--s", (big ? 6 : 4).toFixed(0) + "px");
      piece.style.setProperty("--o", (big ? 0.55 : 0.4).toFixed(2));
      piece.style.setProperty("--d", (9 + rnd() * 8).toFixed(1) + "s");
      piece.style.setProperty("--delay", (-rnd() * 16).toFixed(1) + "s");
      piece.style.setProperty("--drift", ((rnd() - 0.5) * 70).toFixed(0) + "px");
      host.append(piece);
    }
    document.body.append(host);
    layer = host;
  }

  function mountSnow() {
    createLayer("snow-effect", "flake", FLAKES);
  }

  function mountTet() {
    createLayer("tet-effect", "petal", PETALS);
  }

  function unmountLayer() {
    if (layer) {
      layer.remove();
      layer = null;
    }
  }

  // One entry per effect. Adding a seasonal effect adds a row here; the controls are built from this list.
  const EFFECTS = [
    { id: "off", label: "Off", mount() {}, unmount() {} },
    {
      id: "snow",
      label: "Snowfall",
      icon: SNOWFLAKE_ICON,
      mount: mountSnow,
      unmount: unmountLayer,
      tune: { title: "Jingle Bells", beat: 0.32, notes: [...JB_A, ...JB_B, ...JB_A, ...JB_C] },
    },
    {
      id: "tet",
      label: "Tết",
      icon: TET_ICON,
      mount: mountTet,
      unmount: unmountLayer,
      tune: { title: "Auld Lang Syne", beat: 0.45, notes: ALS_NOTES },
    },
  ];

  function savedId() {
    try {
      const id = localStorage.getItem(STORAGE_KEY);
      return EFFECTS.some((e) => e.id === id) ? id : "off";
    } catch {
      return "off";
    }
  }

  function savedMusic() {
    try {
      return localStorage.getItem(MUSIC_KEY) === "1";
    } catch {
      return false;
    }
  }

  function renderPill() {
    if (pillEl) {
      pillEl.remove();
      pillEl = null;
    }
    if (!track || !pillHost) return;
    const pill = document.createElement("span");
    pill.className = "se-track" + (track.source === "file" ? " mine" : "");
    pill.dataset.source = track.source;
    const eq = document.createElement("span");
    eq.className = "eq";
    eq.append(document.createElement("i"), document.createElement("i"), document.createElement("i"));
    pill.append(eq, track.text);
    pillHost.append(pill);
    pillEl = pill;
  }

  function setTrack(source, text) {
    track = { source, text };
    renderPill();
  }

  function clearTrack() {
    track = null;
    renderPill();
  }

  function updateView() {
    if (!viewEl) return;
    for (const btn of viewEl.querySelectorAll(".seg-btn")) {
      const active = btn.dataset.effect === currentId;
      btn.classList.toggle("on", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    }
    const off = currentId === "off";
    if (musicInput) musicInput.disabled = off;
    if (musicLabel) musicLabel.classList.toggle("off", off);
  }

  function apply(id) {
    const effect = EFFECTS.find((e) => e.id === id) || EFFECTS[0];
    const previous = EFFECTS.find((e) => e.id === currentId);
    if (previous && typeof previous.unmount === "function") previous.unmount();
    currentId = effect.id;
    if (effect.id !== "off") effect.mount();
    try {
      localStorage.setItem(STORAGE_KEY, currentId);
    } catch {}
    updateView();
    syncMusic();
  }

  function renderView(el) {
    const view = document.createElement("div");
    view.className = "se-view";

    const effectGroup = document.createElement("div");
    const effectTitle = document.createElement("h4");
    effectTitle.textContent = "Effect";
    const seg = document.createElement("div");
    seg.className = "seg";
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", "Effect");
    for (const effect of EFFECTS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "seg-btn";
      btn.dataset.effect = effect.id;
      if (effect.icon) btn.innerHTML = effect.icon;
      btn.append(document.createTextNode(effect.label));
      btn.addEventListener("click", () => apply(effect.id));
      seg.append(btn);
    }
    effectGroup.append(effectTitle, seg);

    const musicGroup = document.createElement("div");
    const musicTitle = document.createElement("h4");
    musicTitle.textContent = "Music";
    const label = document.createElement("label");
    label.className = "se-music";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = musicOn;
    checkbox.addEventListener("change", () => {
      musicOn = checkbox.checked;
      try {
        if (musicOn) localStorage.setItem(MUSIC_KEY, "1");
        else localStorage.removeItem(MUSIC_KEY);
      } catch {}
      syncMusic();
    });
    const span = document.createElement("span");
    span.append("Play music with the effect");
    const note = document.createElement("small");
    note.textContent = "Quiet, loops. After a page reload it starts on your first click or key press (browser rule).";
    span.append(note);
    label.append(checkbox, span);
    musicGroup.append(musicTitle, label);

    const hint = document.createElement("p");
    hint.className = "hint";
    hint.append("Use your own song: put ");
    const snowCode = document.createElement("code");
    snowCode.textContent = "snow.mp3";
    hint.append(snowCode, " or ");
    const tetCode = document.createElement("code");
    tetCode.textContent = "tet.mp3";
    hint.append(tetCode, " in ");
    const dirCode = document.createElement("code");
    dirCode.textContent = "plugins/seasonal-effects/";
    hint.append(dirCode, ". Not committed to git.");

    view.append(effectGroup, musicGroup, hint);
    el.append(view);

    viewEl = view;
    musicInput = checkbox;
    musicLabel = label;
    pillHost = span;
    pillEl = null;
    updateView();
    renderPill();
  }

  Plugins.register(PLUGIN_ID, {
    mount(api) {
      currentId = savedId();
      musicOn = savedMusic();
      if (currentId !== "off") apply(currentId);
      api.addHeaderButton({
        id: "seasonal",
        icon: SNOWFLAKE_SVG,
        title: "Seasonal effects",
        onClick() {
          api.openView({
            id: "main",
            title: "Seasonal effects",
            render: renderView,
            onClose() {
              viewEl = null;
              musicInput = null;
              musicLabel = null;
              pillHost = null;
              pillEl = null;
            },
          });
        },
      });
    },
    unmount() {
      const effect = EFFECTS.find((e) => e.id === currentId);
      if (effect && typeof effect.unmount === "function") effect.unmount();
      currentId = "off";
      stopMusic();
      removeGestureResume();
      if (audio) {
        audio.close().catch(() => {});
        audio = null;
        master = null;
      }
      viewEl = null;
      musicInput = null;
      musicLabel = null;
      pillHost = null;
      pillEl = null;
    },
  });
})();

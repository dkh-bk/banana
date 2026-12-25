// Voice dictation like Claude Code's /voice: speech is transcribed live into the composer (never auto-sent).
// 🎤 button toggles; on desktop, hold Space in an empty composer to talk and release to stop.
// Uses the browser's Web Speech API (Chrome/Edge/Safari); the button is hidden where it is missing.
// Classic script: shares globals with the other public/js files; load order is in index.html.
const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
const VOICE_LANGS = { "vi-VN": "Tiếng Việt", "en-US": "English" };
const voice = { rec: null, base: "", final: "", holding: false, holdTimer: 0 };
const voiceLang = () => localStorage.voiceLang || "vi-VN";

function voiceStart() {
  if (!SpeechRec || voice.rec) return;
  const p = $("prompt"), rec = new SpeechRec();
  rec.lang = voiceLang(); rec.continuous = true; rec.interimResults = true;
  voice.base = p.value && !/\s$/.test(p.value) ? p.value + " " : p.value;
  voice.final = "";
  rec.onresult = (e) => {
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const t = e.results[i][0].transcript;
      if (e.results[i].isFinal) voice.final += t; else interim += t;
    }
    p.value = voice.base + voice.final + interim;
    p.dispatchEvent(new Event("input")); // resize / slash menu like typing
  };
  rec.onerror = (e) => {
    if (e.error === "no-speech" || e.error === "aborted") return;
    const msg = e.error === "not-allowed" || e.error === "service-not-allowed"
      ? "Microphone access was denied. Allow it in the browser's site settings." : "Voice input error: " + e.error;
    add(`<div class="err">✗ ${esc(msg)}</div>`);
  };
  rec.onend = () => { if (voice.rec === rec) { voice.rec = null; voiceUi(); } };
  voice.rec = rec;
  try { rec.start(); } catch { voice.rec = null; }
  voiceUi(); p.focus();
}
function voiceStop() { voice.rec?.stop(); }
function voiceUi() {
  const on = !!voice.rec;
  $("micBtn").classList.toggle("rec", on);
  $("micBtn").innerHTML = icon(on ? "mic-off" : "mic");
  $("micBtn").title = on ? "Stop dictation" : `Voice input (${VOICE_LANGS[voiceLang()]}) · hold Space in an empty box`;
  $("prompt").placeholder = on ? "Listening… (release Space or click mic to stop)" : `Ask ${AGENT_NAME}`;
}

if (!SpeechRec) $("micBtn").hidden = true;
else {
  voiceUi();
  $("micBtn").addEventListener("click", () => (voice.rec ? voiceStop() : voiceStart()));
  // Hold Space (≥ 300 ms) in an empty composer to talk; a quick tap still types a space.
  $("prompt").addEventListener("keydown", (e) => {
    if (e.key !== " " || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    if (voice.holding || voice.holdTimer) return e.preventDefault(); // key auto-repeat
    if ($("prompt").value.trim() || voice.rec) return;
    e.preventDefault();
    voice.holdTimer = setTimeout(() => { voice.holdTimer = 0; voice.holding = true; voiceStart(); }, 300);
  });
  addEventListener("keyup", (e) => {
    if (e.key !== " ") return;
    if (voice.holdTimer) { // tap: type the space we held back
      clearTimeout(voice.holdTimer); voice.holdTimer = 0;
      const p = $("prompt"); p.setRangeText(" ", p.selectionStart, p.selectionEnd, "end"); p.dispatchEvent(new Event("input"));
    } else if (voice.holding) { voice.holding = false; voiceStop(); }
  });
  $("form").addEventListener("submit", voiceStop, true); // sending stops listening
}

// Settings: dictation language.
$("setVoiceLang").innerHTML = Object.entries(VOICE_LANGS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("");
$("setVoiceLang").value = voiceLang();
$("setVoiceLang").disabled = !SpeechRec;
if (!SpeechRec) $("setVoiceNote").textContent = "Not supported in this browser (use Chrome, Edge or Safari).";
$("setVoiceLang").addEventListener("change", (e) => { localStorage.voiceLang = e.target.value; if (SpeechRec) voiceUi(); });

// /voice [vi|en]: start dictation, optionally switching language first.
function runVoiceCommand(arg) {
  const v = arg.trim().toLowerCase();
  const lang = Object.keys(VOICE_LANGS).find((k) => v && k.toLowerCase().startsWith(v));
  if (v && !lang) return add(`<div class="err">✗ Unknown language: ${esc(arg)}. Use vi|en.</div>`);
  if (lang) { localStorage.voiceLang = $("setVoiceLang").value = lang; }
  if (!SpeechRec) return add(`<div class="err">✗ Voice input is not supported in this browser (use Chrome, Edge or Safari).</div>`);
  voiceUi(); setTimeout(voiceStart); // after submit clears the box
}

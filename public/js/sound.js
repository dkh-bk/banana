// "Sound when done" setting: soft blip plus a light buzz on phones. Classic script: shares globals with the other public/js files; load order is in index.html.
const soundOn = () => { try { return localStorage.getItem("doneSound") === "1"; } catch { return false; } };
let actx = null;
function blip(ok) {
  try {
    actx ??= new AudioContext();
    if (actx.state === "suspended") actx.resume();
    const t0 = actx.currentTime;
    (ok ? [660, 880] : [440, 330]).forEach((f, i) => {
      const o = actx.createOscillator(), g = actx.createGain(), t = t0 + i * 0.09;
      o.type = "sine";
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.05, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.08);
      o.connect(g).connect(actx.destination);
      o.start(t);
      o.stop(t + 0.09);
    });
  } catch {}
}
function doneFeedback(ok) {
  if (!soundOn()) return;
  blip(ok);
  if (matchMedia("(pointer: coarse)").matches) navigator.vibrate?.(ok ? 30 : [40, 60, 40]);
}
const soundBox = $("setSound");
if (soundBox) {
  soundBox.checked = soundOn();
  soundBox.addEventListener("change", () => {
    try { localStorage.setItem("doneSound", soundBox.checked ? "1" : "0"); } catch {}
    if (soundBox.checked) blip(true); // preview, and unlocks audio with this click
  });
}
// Browsers only allow audio after a user gesture: warm the context up on the first tap when sound is on.
addEventListener("pointerdown", () => { if (soundOn() && !actx) { try { actx = new AudioContext(); } catch {} } }, { once: true, passive: true });

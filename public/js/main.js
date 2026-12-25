// boot. Classic script: shares globals with the other public/js files; load order is in index.html.
// Boot in order: empty session -> sidebar -> live events. Opening the SSE stream earlier fires an
// "idle" event whose loadSessions() can race the first one and wipe a session the user just opened.
// New version: the tab remembers the version it loaded with and offers a reload once the server's differs.
// Checked on every SSE reconnect (server restarted), when the tab comes back to the front, and every 5 min.
let pageVersion = getJson("/version").then((v) => v.version, () => null);
async function checkVersion() {
  const [mine, now] = await Promise.all([pageVersion, getJson("/version").then((v) => v.version, () => null)]);
  if (mine && now && mine !== now) $("updBar").hidden = false;
}
$("updReload").addEventListener("click", () => location.reload());
$("updClose").addEventListener("click", () => ($("updBar").hidden = true));
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkVersion(); });
setInterval(checkVersion, 5 * 60_000);

(async () => {
  const deep = new URLSearchParams(location.search).get("session");
  linkedSid = deep;
  const d = await getJson("/sessions" + (deep && !isAcpSid(deep) ? `?with=${encodeURIComponent(deep)}` : ""));
  state.home = d.home;
  if (d.backends) state.backends = d.backends;
  await newSession(d.defaultCwd);
  await loadSessions(d);
  const ds = deep && d.sessions.find((x) => x.id === deep);
  try {
    if (ds) await openSession(ds.id, ds.cwd, ds.branch);
    else if (deep && isAcpSid(deep)) await openSession(deep, state.cwd, state.branch);
    if (state.sessionId) revealSession();
  } catch (err) {
    console.warn("Failed to open deep-linked session:", err);
  } finally { urlReady = true; syncUrl(); }
  connectEvents();
  refreshUsage();
})();

// Live events. EventSource retries by itself only while the server answers with a stream; a 401 or
// proxy error page closes it for good, and a proxy can leave it half-open (no error, no data).
// The server pings every 25 s: no message for 60 s, or a closed stream, means reconnect (backoff).
// Each new stream replays hello, running turns, synced, which drops turns that ended meanwhile.
let es, lastMsg = 0, retry = 0, retryTimer;
function connectEvents() {
  clearTimeout(retryTimer);
  es?.close();
  es = new EventSource("/events");
  lastMsg = Date.now();
  es.onmessage = (m) => {
    lastMsg = Date.now();
    retry = 0;
    if (m.data === '{"type":"ping"}') return;
    onEvent(m);
  };
  es.onerror = () => {
    if (es.readyState !== EventSource.CLOSED) return; // the browser is retrying itself
    fetch("/sessions").then(checkAuth, () => {}); // redirects to login if the session expired
    retryTimer = setTimeout(connectEvents, [1, 2, 5, 10, 30][Math.min(retry++, 4)] * 1000);
  };
}
setInterval(() => { if (es && Date.now() - lastMsg > 60_000) connectEvents(); }, 15_000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && es && (es.readyState === EventSource.CLOSED || Date.now() - lastMsg > 60_000)) connectEvents();
});

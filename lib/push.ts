// Web Push with Node stdlib only: VAPID (RFC 8292) + aes128gcm payload encryption (RFC 8291).
// Keys and browser subscriptions live in ~/.config/claude-sdk-app/push-subs.json (outside the repo);
// PUSH_FILE overrides it (the e2e test server uses a temp file so test sessions never notify real browsers).
import { createECDH, createHmac, createCipheriv, createPrivateKey, randomBytes, sign } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";

type Sub = { endpoint: string; keys: { p256dh: string; auth: string } };
type Store = { publicKey: string; privateKey: string; subs: Sub[] };

// Inside a Playwright worker (TEST_WORKER_INDEX) never fall back to the real store.
// The real store was renamed from push.json: older worktrees whose e2e workers still default to
// push.json then find no subscriptions there and cannot notify the real browsers.
const CONF = join(homedir(), ".config", "claude-sdk-app");
const LEGACY = join(CONF, "push.json");
const FILE = process.env.PUSH_FILE
  || (process.env.TEST_WORKER_INDEX ? join(tmpdir(), "csw-push-e2e.json") : join(CONF, "push-subs.json"));
const DIR = dirname(FILE);
const b64u = (b: Buffer) => b.toString("base64url");
const unb64u = (s: string) => Buffer.from(s, "base64url");
const hmac = (key: Buffer, data: Buffer) => createHmac("sha256", key).update(data).digest();

let store: Promise<Store> | null = null;
function load(): Promise<Store> {
  const read = () => readFile(FILE, "utf8").then(JSON.parse);
  // One-time move of the legacy store (keeps the VAPID keys, so existing subscriptions stay valid).
  const migrate = () => FILE === join(CONF, "push-subs.json") ? rename(LEGACY, FILE).then(read) : Promise.reject();
  return (store ??= read().catch(migrate).catch(async () => {
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    const s: Store = { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()), subs: [] };
    await save(s);
    return s;
  }));
}
async function save(s: Store) {
  await mkdir(DIR, { recursive: true });
  await writeFile(FILE, JSON.stringify(s, null, 1), { mode: 0o600 });
}

export const publicKey = async () => (await load()).publicKey;

export function validSub(x: any): x is Sub {
  return typeof x?.endpoint === "string" && /^https:\/\//.test(x.endpoint) && x.endpoint.length < 2000
    && typeof x.keys?.p256dh === "string" && typeof x.keys?.auth === "string";
}
export async function subscribe(sub: Sub) {
  const s = await load();
  s.subs = [...s.subs.filter((x) => x.endpoint !== sub.endpoint), { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } }];
  await save(s);
}
export async function unsubscribe(endpoint: string) {
  const s = await load();
  s.subs = s.subs.filter((x) => x.endpoint !== endpoint);
  await save(s);
}

function vapidJwt(s: Store, endpoint: string) {
  const pub = unb64u(s.publicKey);
  const key = createPrivateKey({ key: { kty: "EC", crv: "P-256", d: s.privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) }, format: "jwk" });
  const sub = process.env.PUBLIC_HOST ? `https://${process.env.PUBLIC_HOST}` : "mailto:noreply@localhost";
  const head = b64u(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const body = b64u(Buffer.from(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub })));
  const sig = sign("sha256", Buffer.from(`${head}.${body}`), { key, dsaEncoding: "ieee-p1363" });
  return `${head}.${body}.${b64u(sig)}`;
}

function encrypt(sub: Sub, payload: Buffer) {
  const uaPublic = unb64u(sub.keys.p256dh), authSecret = unb64u(sub.keys.auth);
  const ecdh = createECDH("prime256v1");
  const asPublic = ecdh.generateKeys();
  const shared = ecdh.computeSecret(uaPublic);
  const salt = randomBytes(16);
  const ikm = hmac(hmac(authSecret, shared), Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01")).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01")).subarray(0, 12);
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const ct = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, ct]);
}

// Fire and forget: send to every subscribed browser; drop subscriptions the push service says are gone.
export async function notifyAll(data: object) {
  const s = await load();
  if (!s.subs.length) return;
  const payload = Buffer.from(JSON.stringify(data));
  const gone: string[] = [];
  await Promise.all(s.subs.map(async (sub) => {
    try {
      const r = await fetch(sub.endpoint, {
        method: "POST",
        headers: { authorization: `vapid t=${vapidJwt(s, sub.endpoint)}, k=${s.publicKey}`, "content-encoding": "aes128gcm", "content-type": "application/octet-stream", ttl: "86400", urgency: "normal" },
        body: encrypt(sub, payload),
      });
      if (r.status === 404 || r.status === 410) gone.push(sub.endpoint);
      else if (!r.ok) console.error("push", r.status, await r.text().catch(() => ""));
    } catch (e) { console.error("push", e); }
  }));
  if (gone.length) { s.subs = s.subs.filter((x) => !gone.includes(x.endpoint)); await save(s); }
}

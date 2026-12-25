// CLI recovery tool: resets all passkeys, TOTP, and sessions, then generates a 15-minute registration code.
// Usage: npx tsx scripts/auth-reset.ts [--totp]
import crypto from "node:crypto";
import { base32Encode, loadStore, newRegistrationCode, saveStore, totpUri } from "../lib/auth.js";

const withTotp = process.argv.includes("--totp");

const store = loadStore();
store.passkeys = [];
store.totp = null;
store.pendingTotp = null;
store.sessions = [];
store.registrationCode = null;

if (withTotp) {
  const secret = base32Encode(crypto.randomBytes(20));
  store.totp = { secret };
  saveStore(store);
  console.log(`TOTP secret: ${secret}`);
  console.log(`TOTP URI:    ${totpUri(secret)}`);
} else {
  saveStore(store);
}

const code = newRegistrationCode();
console.log(`Registration code (valid 15m): ${code}`);

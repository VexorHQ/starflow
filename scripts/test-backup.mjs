// Round-trip test for the passphrase-encrypted backup crypto in util.js.
import { b64, unb64, backupKey } from "../frontend/js/util.js";
const salt = crypto.getRandomValues(new Uint8Array(16));
const iv = crypto.getRandomValues(new Uint8Array(12));
const key = await backupKey("correct horse battery", salt);
const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key,
  new TextEncoder().encode(JSON.stringify({ username: "maya" })));
const wrong = await backupKey("wrong passphrase", salt);
let rejected = false;
try { await crypto.subtle.decrypt({ name: "AES-GCM", iv }, wrong, unb64(b64(cipher))); }
catch { rejected = true; }
const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, unb64(b64(cipher)));
const ok = JSON.parse(new TextDecoder().decode(plain)).username === "maya" && rejected;
console.log(ok ? "backup crypto round-trip OK (wrong passphrase rejected)" : "FAIL");
process.exit(ok ? 0 : 1);

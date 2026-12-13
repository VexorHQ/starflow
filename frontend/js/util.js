// Small shared helpers, no app state.
export const $ = (id) => document.getElementById(id);
export const lsGet = (k, d) => { try { return JSON.parse(localStorage.getItem(k) ?? "null") ?? d; } catch { return d; } };
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const fmt = (n) => Number.isFinite(Number(n))
  ? Number(n).toLocaleString("en-US",
    { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—";
export const fmtDate = (t) => new Date(t).toLocaleString("en-GB",
  { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

// Passphrase backup crypto (PBKDF2 -> AES-GCM via WebCrypto).
export const b64 = (buf) => {
  const bytes = new Uint8Array(buf); let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};
export const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export async function backupKey(pass, salt) {
  const base = await crypto.subtle.importKey("raw",
    new TextEncoder().encode(pass), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 210000, hash: "SHA-256" },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

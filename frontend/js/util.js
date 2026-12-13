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

// Payroll CSV import: accept what a spreadsheet actually exports —
// header row (username/name, amount, asset/currency), comma, semicolon
// or tab separators, "@name", quoted cells, # comments, blank lines.
// Returns normalized entries plus per-line errors instead of failing
// the whole import on one bad row.
export function parsePayrollCsv(text) {
  const entries = [], errors = [];
  const lines = String(text ?? "").split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const cells = line.split(/[,;\t]/).map((s) =>
      s.trim().replace(/^"|"$/g, "").trim());
    const head = cells.map((c) => c.toLowerCase());
    if (head.some((c) => ["username", "name", "employee", "amount",
      "asset", "currency"].includes(c)) &&
        !/^\d/.test(cells[1] || "")) return; // header row
    const name = (cells[0] || "").replace(/^@/, "").toLowerCase();
    const amt = (cells[1] || "").replace(/[\s_]/g, "");
    const asset = (cells[2] || "XLM").toUpperCase();
    if (!name || !amt) {
      errors.push({ line: i + 1, message: "needs username and amount" });
      return;
    }
    entries.push({ name, amt, asset });
  });
  return { entries, errors };
}
export function payrollTotals(entries) {
  const totals = {};
  for (const e of entries) {
    const n = Number(e.amt);
    if (Number.isFinite(n)) totals[e.asset] = (totals[e.asset] || 0) + n;
  }
  return totals;
}
// History rows: {date, label, amount (signed, null = no movement),
// asset, hash}. Filter + CSV export share the same shape the UI shows.
export function filterHistory(rows, query = "", direction = "all") {
  const q = String(query).trim().toLowerCase();
  return rows.filter((r) => {
    if (direction === "in" && !(r.amount > 0)) return false;
    if (direction === "out" && !(r.amount < 0)) return false;
    if (!q) return true;
    return `${r.label} ${r.asset || ""} ${r.hash || ""}`
      .toLowerCase().includes(q);
  });
}
export function historyCsv(rows) {
  const cell = (v) => `"${String(v ?? "").replaceAll('"', '""')}"`;
  return ["date,label,amount,asset,tx_hash",
    ...rows.map((r) => [r.date || "", r.label,
      r.amount == null ? "" : r.amount, r.asset || "", r.hash || ""]
      .map(cell).join(","))].join("\n") + "\n";
}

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

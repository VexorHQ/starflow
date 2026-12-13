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

// Split a bill fairly: shares in stroops (1e-7) so they always sum
// exactly to the total; leftover stroops go to the first people.
export function splitBill(total, names) {
  const clean = [...new Set((names || []).map((n) =>
    String(n).trim().replace(/^@/, "").toLowerCase()).filter(Boolean))];
  const stroops = Math.round(Number(total) * 1e7);
  if (!clean.length || !Number.isFinite(stroops) || stroops <= 0) return [];
  const base = Math.floor(stroops / clean.length);
  let rest = stroops - base * clean.length;
  return clean.map((name) => {
    const s = base + (rest-- > 0 ? 1 : 0);
    return { name, amount: (s / 1e7).toFixed(7).replace(/\.?0+$/, "") };
  });
}
// 14-day XLM cashflow buckets from Horizon ops (created_at + direction
// already resolved by caller into {at, amount} signed rows).
export function cashflowByDay(rows, days = 14, now = Date.now()) {
  const dayMs = 86400000, start = Math.floor(now / dayMs) * dayMs - (days - 1) * dayMs;
  const buckets = Array.from({ length: days }, (_, i) => ({
    at: start + i * dayMs, in: 0, out: 0 }));
  for (const r of rows || []) {
    const i = Math.floor((new Date(r.at).getTime() - start) / dayMs);
    if (i < 0 || i >= days || !Number.isFinite(r.amount)) continue;
    if (r.amount > 0) buckets[i].in += r.amount;
    else buckets[i].out += -r.amount;
  }
  return buckets;
}

// Home inbox: what needs the operator, soonest first. Pure so the
// ordering is testable; caller renders and wires the panel jumps.
export function attentionItems({ claims = [], recurring = [],
  payrollSchedules = [], subscriptions = [] } = {}, now = Date.now()) {
  const items = [];
  for (const c of claims || []) {
    if (!c.expiresAt) continue;
    if (c.expiresAt <= now) items.push({ panel: "pay", tone: "bad", at: c.expiresAt,
      title: `Claim link to @${c.to} expired`,
      detail: `${c.amount} ${c.asset} is reclaimable by you now.` });
    else if (c.expiresAt - now <= 48 * 3600000) items.push({ panel: "pay", tone: "warn", at: c.expiresAt,
      title: `Claim link to @${c.to} expires soon`,
      detail: `${c.amount} ${c.asset} unclaimed — nudge them or reclaim after expiry.` });
  }
  const due = (list, panel, label) => { for (const r of list || [])
    if (r.nextDue && r.nextDue <= now) items.push({ panel, tone: "warn", at: r.nextDue,
      title: label(r), detail: "Due now — runs while Starflow is open, or run it yourself." }); };
  due(recurring, "pay", (r) => `Recurring ${r.amount} XLM to @${r.to}`);
  due(payrollSchedules, "payroll", (r) => `Payroll “${r.name}” (${(r.entries || []).length} people)`);
  due(subscriptions, "creator", (r) => `Subscription @${r.to} · ${r.tier}`);
  return items.sort((a, b) => a.at - b.at).slice(0, 6);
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

// Reputation classification, pure so it is unit-testable and identical
// for "my score" and "check anyone before you pay them": a tx paying
// 2+ people is payroll, path payments are creator movement, single
// payments/claim links are pay. Sponsor seeding never counts.
export const MODULE_POINTS = { pay: 5, payroll: 10, escrow: 15, creator: 8 };
export function classifyOps(records, me, sponsor = "") {
  const byTx = {};
  for (const r of records) (byTx[r.transaction_hash] ||= []).push(r);
  const counts = { pay: 0, payroll: 0, creator: 0 };
  const volume = { pay: 0, payroll: 0, creator: 0 };
  const counterparties = new Set();
  for (const ops of Object.values(byTx)) {
    const paysOut = ops.filter((r) =>
      (r.type === "payment" && r.from === me) ||
      r.type === "create_claimable_balance");
    const isPayroll = paysOut.length >= 2;
    for (const r of ops) {
      if (r.type === "payment") {
        const amt = Number(r.amount);
        if (r.from === me && r.to !== me) {
          counterparties.add(r.to);
          const mod = isPayroll ? "payroll" : "pay";
          counts[mod]++; volume[mod] += amt;
        } else if (r.to === me && r.from !== sponsor) {
          counterparties.add(r.from);
          counts.creator++; volume.creator += amt;
        }
      } else if (r.type === "create_claimable_balance") {
        const mod = isPayroll ? "payroll" : "pay";
        counts[mod]++; volume[mod] += Number(r.amount);
      } else if (r.type === "claim_claimable_balance") {
        counts.pay++; volume.pay += Number(r.amount || 0);
      } else if (r.type.startsWith("path_payment")) {
        if (r.from === me && r.to !== me) {
          counterparties.add(r.to);
          counts.creator++; volume.creator += Number(r.source_amount || 0);
        } else if (r.to === me) {
          counterparties.add(r.from);
          counts.creator++; volume.creator += Number(r.amount || 0);
        }
      }
    }
  }
  return { counts, volume, counterparties: counterparties.size };
}
export function reputationScore(counts, counterparties) {
  const rows = Object.entries(MODULE_POINTS).map(([mod, pts]) => {
    const n = counts[mod] || 0;
    return { mod, n, pts, total: n * pts };
  });
  const score = rows.reduce((s, r) => s + r.total, 0) +
    Math.min(counterparties, 25) * 2;
  const level = score >= 200 ? "Established" : score >= 100 ? "Trusted"
    : score >= 40 ? "Active" : score > 0 ? "New" : "No activity yet";
  return { score, level, rows };
}

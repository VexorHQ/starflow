import { CONFIG, FLOW, USDC, ASSETS, HORIZON, RPC_URL, PASSPHRASE, NATIVE_SAC } from "./config.js";
import "./alive.js";
import { $, lsGet, esc, fmt, fmtDate, b64, unb64, backupKey,
  parsePayrollCsv, payrollTotals, filterHistory, historyCsv,
  classifyOps, reputationScore, MODULE_POINTS, splitBill, cashflowByDay, attentionItems, lsArray, memoText, toStroops } from "./util.js";
import { createPasskeyVault, unlockPasskeyVault, hasPasskeyVault, passkeySupported } from "./passkey.js";
const StellarSdk = window.StellarSdk;

// Same-origin proxy (see scripts/serve.mjs); production can point these
// at Horizon / Soroban RPC directly.
const horizon = new StellarSdk.Horizon.Server(HORIZON, { allowHttp: location.protocol === "http:", timeout: 30000 });
const rpcServer = new StellarSdk.rpc.Server(RPC_URL, { allowHttp: location.protocol === "http:", timeout: 30000 });
// Backend resilience without hosting (JarvisAI): retry only SAFE reads
// (balance/history/analytics) on transient failures with bounded
// backoff + jitter. Writes are never auto-retried here — an unknown
// submit outcome goes to pending-tx hash recovery instead of a
// duplicate send. 4xx (except 429) is a real answer, not retried.
async function retryRead(fn, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) {
      last = e;
      const status = e?.response?.status || e?.status || 0;
      const transient = !status || status === 429 || status >= 500;
      if (!transient || i === tries - 1) throw e;
      await new Promise((r) => setTimeout(r,
        Math.min(4000, 500 * 2 ** i) + Math.random() * 300));
    }
  }
  throw last;
}
// Settings that live on-chain in the Starflow profile contract.
// localStorage is only a cache; every write below is mirrored to the
// contract (debounced, owner-authorized) and reloaded from it on sign-in,
// so contacts/schedules/tiers follow the account across browsers.
const SYNC_KEYS = {
  "starflow-contacts": "contacts",
  "starflow-recurring": "recurring",
  "starflow-payroll-schedules": "payroll_sched",
  "starflow-payroll-batches": "payroll_batches",
  "starflow-tiers": "tiers",
  "starflow-subscriptions": "subscriptions",
  "starflow-split": "split",
  "starflow-split-processed": "split_done",
  "starflow-ms-escrows": "ms_escrows",
  "starflow-sent-claims": "sent_claims",
};
let syncChain = Promise.resolve();
const syncTimers = {};
const syncMeta = () => { try { return JSON.parse(localStorage.getItem("starflow-sync-meta") || "{}"); } catch { return {}; } };
function kpForOwner(owner) {
  const a = Object.values(store.accounts).find((x) => x.publicKey === owner);
  return a ? StellarSdk.Keypair.fromSecret(a.secret) : myKeypair();
}
function queueProfileSync(localKey) {
  const chainKey = SYNC_KEYS[localKey];
  if (!chainKey || !CONFIG.profileContract || !store.me) return;
  const owner = store.me.publicKey;
  clearTimeout(syncTimers[localKey]);
  const queuedRaw = localStorage.getItem(localKey) ?? "null";
  const queuedT = syncMeta()[localKey] || Date.now();
  syncTimers[localKey] = setTimeout(() => {
    syncChain = syncChain.then(async () => {
      // Timestamped wrapper: deletions must win over the older on-chain
      // copy instead of resurrecting via union-merge on next sign-in.
      let value; try { value = JSON.parse(queuedRaw); } catch { value = null; }
      // Claim links carry secrets: they must NEVER reach the public
      // profile contract, whatever older local data still holds.
      if (localKey === "starflow-payroll-batches" && Array.isArray(value))
        value = value.map((b) => ({ ...b, entries: (b.entries || [])
          .map((e) => ({ ...e, link: null })) }));
      const payload = JSON.stringify({ t: queuedT, v: value });
      if (payload.length > 8000) {
        console.warn("profile sync skipped, value too large", chainKey, payload.length);
        toast("Some settings are too large to sync on-chain — they stay in this browser only.");
        return;
      }
      const args = () => [
        StellarSdk.nativeToScVal(owner, { type: "address" }),
        StellarSdk.nativeToScVal(chainKey, { type: "symbol" }),
        StellarSdk.nativeToScVal(payload, { type: "string" }),
      ];
      try {
        await invokeContract(CONFIG.profileContract, "set", args(), kpForOwner(owner));
      } catch (e) {
        console.warn("profile sync retry", chainKey, errText(e));
        await new Promise((r) => setTimeout(r, 4000));
        try {
          await invokeContract(CONFIG.profileContract, "set", args(), kpForOwner(owner));
        } catch (e2) { console.warn("profile sync", chainKey, errText(e2)); }
      }
    });
  }, 2500);
}
window.starflowSyncIdle = () => syncChain;
const lsSet = (k, v) => {
  localStorage.setItem(k, JSON.stringify(v));
  if (SYNC_KEYS[k]) {
    const meta = syncMeta(); meta[k] = Date.now();
    localStorage.setItem("starflow-sync-meta", JSON.stringify(meta));
  }
  queueProfileSync(k);
};
// Merge, never blindly overwrite: a tier/contact/schedule created seconds
// ago may not have finished its debounced on-chain sync yet, and loading
// the older chain value over it made fresh tiers vanish (the round-4
// "tiers offered: 0" bug). Arrays union by id (or value); the merged
// result is pushed back on-chain so both copies converge.
function mergeSetting(localKey, localRaw, chainRaw) {
  let local, chain;
  try { local = JSON.parse(localRaw ?? "null"); } catch { local = null; }
  try { chain = JSON.parse(chainRaw ?? "null"); } catch { return localRaw; }
  const localT = syncMeta()[localKey] || 0;
  if (chain && typeof chain === "object" && !Array.isArray(chain) && "t" in chain && "v" in chain) {
    if (chain.t > localT) {
      const meta = syncMeta(); meta[localKey] = chain.t;
      localStorage.setItem("starflow-sync-meta", JSON.stringify(meta));
      return JSON.stringify(chain.v);
    }
    return localRaw; // local edit (incl. deletion) is newer
  }
  // Legacy unwrapped chain value: a local edit since upgrade wins;
  // otherwise union arrays so nothing from another browser is lost.
  if (localT) return localRaw;
  if (Array.isArray(local) && Array.isArray(chain)) {
    const key = (x) => (x && typeof x === "object")
      ? (x.id ?? JSON.stringify(x)) : String(x);
    const seen = new Map(chain.map((x) => [key(x), x]));
    for (const x of local) seen.set(key(x), x);
    return JSON.stringify([...seen.values()]);
  }
  return chainRaw ?? localRaw;
}
async function loadProfile() {
  if (!CONFIG.profileContract || !store.me) return 0;
  const ownerPub = store.me.publicKey;
  // All nine keys in parallel: nine sequential RPC round-trips through
  // the proxy was the slowest part of sign-in.
  const entries = await Promise.all(Object.entries(SYNC_KEYS).map(
    async ([localKey, chainKey]) => {
      try {
        const sim = await simulateCall(CONFIG.profileContract, "get", [
          StellarSdk.nativeToScVal(ownerPub, { type: "address" }),
          StellarSdk.nativeToScVal(chainKey, { type: "symbol" }),
        ]);
        return [localKey, StellarSdk.scValToNative(sim.result.retval)];
      } catch { return [localKey, null]; }
    }));
  if (store.me?.publicKey !== ownerPub) return 0; // switched mid-load
  let loaded = 0;
  for (const [localKey, chainValue] of entries) {
    if (chainValue == null) continue;
    const merged = mergeSetting(localKey, localStorage.getItem(localKey), chainValue);
    if (merged !== localStorage.getItem(localKey)) {
      localStorage.setItem(localKey, merged); loaded++;
    }
    let chainV = chainValue;
    try { const c = JSON.parse(chainValue); if (c && "v" in c) chainV = JSON.stringify(c.v); } catch {}
    if (merged !== chainV) queueProfileSync(localKey);
  }
  const legacy = lsArray("starflow-payroll-batches");
  if (legacy.some((b) => (b.entries || []).some((e) => e.link))) {
    lsSet("starflow-payroll-batches", legacy.map((b) => ({ ...b,
      entries: (b.entries || []).map((e) => ({ ...e, link: null })) })));
  }
  if (loaded) renderAllLists();
  return loaded;
}
const store = {
  get users() { return lsGet("starflow-users", {}); },
  set users(v) { lsSet("starflow-users", v); },
  get me() { return lsGet("starflow-me", null); },
  set me(v) { lsSet("starflow-me", v); },
  get accounts() { return lsGet("starflow-accounts", {}); },
  set accounts(v) { lsSet("starflow-accounts", v); },
};
const USERNAME_RE = /^[a-z0-9_]{3,20}$/;
const validUsername = (u) => USERNAME_RE.test(u || "");
function usernameError(u) {
  if (!u) return "Pick a username first — 3 to 20 characters.";
  if (u.length < 3) return "That username is too short — use at least 3 characters.";
  if (u.length > 20) return "That username is too long — 20 characters max.";
  if (!validUsername(u))
    return "Usernames use lowercase letters, numbers and _ only — no spaces or symbols.";
  return "";
}
// One device may create at most 5 usernames. The list lives only in
// this browser's localStorage (raw setItem, never profile-synced —
// it is per-device by definition) and survives sign-outs and reloads.
// Seeded from already-saved accounts so existing devices count what
// they have. Signing in / importing an existing username is not
// creation and is never blocked.
const DEVICE_USERNAME_LIMIT = 5;
function deviceUsernames() {
  let list = lsGet("starflow-device-usernames", null);
  if (!Array.isArray(list)) {
    list = Object.keys(store.accounts);
    localStorage.setItem("starflow-device-usernames", JSON.stringify(list));
  }
  return list.filter((u) => typeof u === "string");
}
function deviceLimitError(username) {
  const list = deviceUsernames();
  if (list.includes(username) || list.length < DEVICE_USERNAME_LIMIT) return "";
  return `This device has already created ${DEVICE_USERNAME_LIMIT} usernames ` +
    `(${list.map((u) => "@" + u).join(", ")}) — that's the limit per device. ` +
    `Sign in with one of those instead; a new username needs a different device.`;
}
function recordDeviceUsername(username) {
  const list = deviceUsernames();
  if (!list.includes(username)) {
    list.push(username);
    localStorage.setItem("starflow-device-usernames", JSON.stringify(list));
  }
}
// Stellar amounts: positive, at most 7 decimal places, sane ceiling.
function validAmount(v) {
  const s = String(v ?? "").trim();
  return /^\d+(\.\d{1,7})?$/.test(s) && Number(s) > 0 && Number(s) <= 1e9;
}
const isSelf = (u) => store.me && u === store.me.username;
const normUser = (v) => String(v ?? "").trim().replace(/^@/, "").toLowerCase();
const explorerTx = (h) => `https://stellar.expert/explorer/testnet/tx/${h}`;
// A same-ticker asset from another issuer is NOT our FLOW/USDC — never
// count it, and never pay out real FLOW/USDC against a fake deposit.
const knownAssetCode = (code, issuer) => !code ? "XLM"
  : (ASSETS[code] && ASSETS[code].getIssuer?.() === issuer) ? code : null;
const errText = (e) =>
  /did not match the expected pattern/i.test(e?.message || "")
    ? "The sponsor service did not answer — please try again in a moment."
    : e?.response?.data?.extras?.result_codes?.operations?.join(", ") ||
  e?.response?.data?.extras?.result_codes?.transaction ||
  e?.message || String(e || "Something went wrong");

const el2text = (html) => { const d = document.createElement("div");
  d.innerHTML = html; return d.textContent.replace(/\s+/g, " ").trim().slice(0, 110); };
function out(id, html, ok = true) {
  if (ok && html && /Sent|Claimed|Welcome|done|Released|locked|paid|sent|live|saved|Subscribed/i.test(html)) {
    const t = el2text(html);
    toast(t.length > 64 ? t.slice(0, 61).trimEnd() + "…" : t);
  }
  const el = $(id); if (!el) return;
  el.className = "out " + (ok ? "ok" : "err");
  el.innerHTML = html;
}
function outErr(id, e) { out(id, esc(errText(e)), false); }
function myKeypair() {
  if (!store.me) throw new Error("Create your account first.");
  return StellarSdk.Keypair.fromSecret(store.me.secret);
}

// QR code rendered locally (vendored qrcode-generator, MIT) — no CDN,
// the link never leaves the browser.
let qrLoading = null;
function loadQrLib() {
  // 57 KB of QR code only loads when a link is actually shown.
  qrLoading ??= new Promise((res, rej) => {
    const el = document.createElement("script");
    el.src = "vendor/qrcode.js"; el.onload = res; el.onerror = rej;
    document.head.appendChild(el);
  });
  return qrLoading;
}
function qrFigure(link, caption) {
  const id = "qr-" + Math.random().toString(36).slice(2, 9);
  queueMicrotask(async () => {
    const host = document.getElementById(id);
    if (!host) return;
    try { await loadQrLib(); } catch { host.textContent = "QR unavailable"; return; }
    if (!window.qrcode) return;
    try {
      const qr = window.qrcode(0, "M");
      qr.addData(link);
      qr.make();
      const n = qr.getModuleCount(), cell = 6, quiet = 2;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = (n + quiet * 2) * cell;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#10233f";
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++)
        if (qr.isDark(r, c)) ctx.fillRect((c + quiet) * cell, (r + quiet) * cell, cell, cell);
      canvas.setAttribute("role", "img");
      canvas.setAttribute("aria-label", "QR code for " + caption);
      host.appendChild(canvas);
    } catch { host.textContent = "QR unavailable for this link length"; }
  });
  return `<figure class="qr"><div id="${id}"></div><figcaption>${esc(caption)}</figcaption></figure>`;
}
function linkBox(link, caption) {
  const id = "copy-" + Math.random().toString(36).slice(2, 9);
  const shareId = "share-" + Math.random().toString(36).slice(2, 9);
  queueMicrotask(() => {
    const btn = document.getElementById(id);
    if (btn) btn.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(link); btn.textContent = "Copied ✓"; toast("Link copied"); }
      catch { btn.textContent = "Copy failed — select the link"; }
      setTimeout(() => { btn.textContent = "Copy link"; }, 2000);
    });
    const share = document.getElementById(shareId);
    if (share) share.addEventListener("click", async () => {
      // Native share sheet on phones (WhatsApp etc.); copy elsewhere.
      if (navigator.share) {
        try { await navigator.share({ title: "Starflow", url: link }); }
        catch { /* user closed the sheet */ }
      } else btn?.click();
    });
  });
  return `<div class="linkbox"><div class="grow"><div class="claimlink">${esc(link)}</div>
    <div class="row-btns">
      <button class="btn ghost small" id="${id}" type="button">Copy link</button>
      <button class="btn secondary small" id="${shareId}" type="button">Share…</button>
    </div>
    <p class="sub linkbox-note">Send it however you normally talk — chat, email,
      or let them scan the QR. No wallet, no gas, no address to copy.</p></div>
    ${qrFigure(link, caption)}</div>`;
}


// Toast success feedback + skeleton loading (motion-design: feedback
// first, premium easing, reduced-motion respected via CSS + matchMedia).
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
let toastTimer = null;
function toast(msg) {
  let el = document.querySelector(".toast");
  if (!el) {
    el = document.createElement("div");
    el.className = "toast"; el.setAttribute("role", "status");
    el.innerHTML = `<span class="toast-text"></span>` +
      `<button class="toast-close" type="button" aria-label="Dismiss">×</button>`;
    el.querySelector(".toast-close").addEventListener("click", () => {
      clearTimeout(toastTimer); el.classList.remove("show");
    });
    document.body.appendChild(el);
  }
  el.querySelector(".toast-text").textContent = msg;
  requestAnimationFrame(() => el.classList.add("show"));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 3200);
}
// Round 18 (JarvisAI): visible session health + review before signing.
let lastSyncAt = null;
function renderSessionStatus(state, detail = "") {
  const el = $("session-status"), txt = $("session-status-text");
  if (!el || !txt) return;
  el.className = "session-status" + (state ? " " + state : "");
  txt.textContent = detail || (!navigator.onLine
    ? "Offline — balances may be stale. Reconnect before signing."
    : store.me
      ? `Connected to Stellar testnet${lastSyncAt ? " · synced " + lastSyncAt : ""}`
      : "Stellar testnet ready — sign in to sync your account.");
}
function reviewTransaction({ title, rows, note, confirmLabel = "Confirm & sign" }) {
  const dlg = $("review-sheet");
  if (!dlg?.showModal) return Promise.resolve(true);
  $("review-title").textContent = title;
  $("review-rows").innerHTML = rows.map(([k, v]) =>
    `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("");
  $("review-note").textContent = note;
  $("review-confirm").textContent = confirmLabel;
  return new Promise((resolve) => {
    const done = () => { dlg.removeEventListener("close", done);
      resolve(dlg.returnValue === "confirm"); };
    dlg.addEventListener("close", done);
    dlg.returnValue = "cancel";
    dlg.showModal();
    $("review-cancel").focus();
  });
}
// A review is only valid for the account that opened it: if the
// session switched/signed out (e.g. in another tab) or went offline
// while the sheet was open, confirming must not sign as someone else.
function reviewStillValid(signerPub) {
  return !!signerPub && store.me?.publicKey === signerPub && navigator.onLine;
}
function skeleton(id, rows = 3) {
  const el = $(id);
  if (el) el.innerHTML = Array.from({ length: rows },
    () => `<div class="skeleton" aria-hidden="true"></div>`).join("");
}
let shownBalance = null;
let balanceAnimGen = 0;
function countUpBalance(target) {
  const el = $("balance");
  const gen = ++balanceAnimGen;
  if (lsGet("starflow-hide-balance", false)) { el.textContent = "••••"; shownBalance = target; return; }
  if (reducedMotion || shownBalance === null || target === shownBalance) {
    el.textContent = fmt(target); shownBalance = target; return;
  }
  const from = shownBalance, start = performance.now(), dur = 700;
  shownBalance = target;
  const tick = (t) => {
    // A sign-out/switch mid-animation must not let the old balance
    // paint itself back over the cleared display.
    if (gen !== balanceAnimGen || !store.me) return;
    const k = Math.min(1, (t - start) / dur);
    const eased = 1 - Math.pow(1 - k, 3);
    el.textContent = fmt(from + (target - from) * eased);
    if (k < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
function clearBalanceDisplay() {
  balanceAnimGen++;
  shownBalance = null;
  $("balance").textContent = "—";
  $("other-balances").textContent = "";
  document.querySelectorAll("[data-asset-bal]").forEach((el) => el.textContent = "—");
  if ($("settings-total")) $("settings-total").textContent = "—";
}
function renderAccount() {
  const me = store.me;
  currentUsername = me?.username || null;
  $("account-card").classList.toggle("signed-in", !!me);
  $("avatar").textContent = me ? me.username[0].toUpperCase() : "✦";
  if (me) {
    $("who").innerHTML = `Signed in as <span class="username">@${esc(me.username)}</span>`;
    $("addr").textContent = me.publicKey;
    $("onboard").classList.add("hidden");
    $("proof-strip").style.display = "none";
  } else {
    $("who").textContent = "No account yet — pick a username to begin.";
    $("addr").textContent = "";
    clearBalanceDisplay();
    $("onboard").classList.remove("hidden");
    $("onboard-form").classList.remove("hidden");
    $("create-account").classList.remove("hidden");
    $("backup-signin").classList.remove("hidden");
    $("proof-strip").style.display = "";
  }
  const sw = $("settings-who"), se = $("settings-explorer");
  if (sw) sw.innerHTML = me
    ? `Signed in as <span class="username">@${esc(me.username)}</span>`
    : "No account yet.";
  if (se) se.innerHTML = me
    ? `<a href="https://stellar.expert/explorer/testnet/account/${me.publicKey}" target="_blank" rel="noopener">View my account on the explorer</a>`
    : "";
  const sa = $("settings-avatar"), saddr = $("settings-addr");
  if (sa) sa.textContent = me ? me.username[0].toUpperCase() : "✦";
  if (saddr) saddr.textContent = me
    ? me.publicKey.slice(0, 8) + "…" + me.publicKey.slice(-8)
    : "Pick a username on Home.";
  const pk = $("settings-passkey-status");
  if (pk) pk.textContent = hasPasskeyVault()
    ? "Vault active on this device — unlock with your passkey."
    : passkeySupported()
      ? "Protect this device with a passkey."
      : "Passkey PRF is not supported in this browser — use the encrypted backup.";
  renderSettingsScheduler();
  renderSavedAccounts();
}

// Settings are per-account: snapshot the outgoing account's synced
// settings, clear the shared slots, restore the incoming account's —
// otherwise a switch could run (and re-sync) the previous account's
// schedules from the new account's balance. Scheduler stays frozen
// until the incoming profile has loaded.
let settingsReady = false;
// Bumped on sign-out: a slow sign-in (link/backup/passkey) that resolves
// after the user signed out must not resurrect the old session.
let authGen = 0;
let currentUsername = null; // localStorage already changed when storage event fires
let switchChain = Promise.resolve();
let switchGen = 0;
function snapshotSettings(username) {
  if (!username) return;
  const all = lsGet("starflow-settings-by-user", {});
  all[username] = { meta: syncMeta() };
  for (const k of Object.keys(SYNC_KEYS)) all[username][k] = localStorage.getItem(k);
  localStorage.setItem("starflow-settings-by-user", JSON.stringify(all));
}
function restoreSettings(username) {
  const snap = lsGet("starflow-settings-by-user", {})[username];
  for (const k of Object.keys(SYNC_KEYS)) {
    if (snap && snap[k] != null) localStorage.setItem(k, snap[k]);
    else localStorage.removeItem(k);
  }
  localStorage.setItem("starflow-sync-meta",
    JSON.stringify(snap?.meta || {}));
}
// Sign-out / switch must leave nothing of the old account on screen
// without a refresh: balances, every module output (several hold QR
// codes and secret claim/sign-in links), history, analytics, toast.
function wipeAccountUI() {
  clearBalanceDisplay();
  document.querySelectorAll(".out").forEach((el) => { el.innerHTML = ""; });
  for (const id of ["history-list", "analytics-body", "reputation-body",
      "creator-analytics", "attention", "username-status",
      "claim-username-status"])
    if ($(id)) $(id).innerHTML = "";
  historyRows = [];
  for (const k of Object.keys(autoLoadState)) delete autoLoadState[k];
  claimSecret = null;
  const toastEl = document.querySelector(".toast");
  if (toastEl) toastEl.classList.remove("show");
  clearTimeout(toastTimer);
}
function switchToAccount(account) {
  const gen = ++switchGen;
  switchChain = switchChain.then(async () => {
    settingsReady = false;
    if (store.me?.username !== account?.username) {
      snapshotSettings(store.me?.username);
      if (store.me) wipeAccountUI();
    }
    store.me = account;
    restoreSettings(account?.username);
    renderAccount(); renderAllLists(); refreshBalance();
    try { if (account) await loadProfile(); }
    finally { if (gen === switchGen) settingsReady = true; }
    if (gen === switchGen) {
      renderAllLists();
      if (account) {
        preloadAccountData();
        renderSettingsScheduler();
        schedulerTick("login");
      }
    }
  });
  return switchChain;
}
function renderSavedAccounts() {
  const names = Object.keys(store.accounts).filter((n) => n !== store.me?.username);
  $("saved-accounts").innerHTML = names.length
    ? `<label>Or switch to a saved account on this browser</label>
       <div class="contacts">${names.map((n) =>
         `<button class="contact" type="button" data-switch="${esc(n)}">
            <span class="avatar">${esc(n[0].toUpperCase())}</span>@${esc(n)}</button>`).join("")}</div>`
    : "";
  $("saved-accounts").querySelectorAll("[data-switch]").forEach((b) =>
    b.addEventListener("click", () =>
      switchToAccount(store.accounts[b.dataset.switch])));
}
async function refreshBalance() {
  renderAccount();
  renderSessionStatus(navigator.onLine ? "" : "bad");
  if (!store.me) return;
  const pub = store.me.publicKey;
  try {
    const acct = await retryRead(() => horizon.loadAccount(pub));
    if (store.me?.publicKey !== pub) return; // switched mid-flight
    const native = acct.balances.find((b) => b.asset_type === "native");
    countUpBalance(native ? Number(native.balance) : 0);
    const others = acct.balances.filter((b) => b.asset_type !== "native");
    $("other-balances").textContent = lsGet("starflow-hide-balance", false) ? "" : others.length
      ? others.map((b) => `${fmt(b.balance)} ${b.asset_code}`).join(" · ")
      : "";
    const hide = lsGet("starflow-hide-balance", false);
    const byCode = { XLM: native ? Number(native.balance) : 0 };
    for (const b of others) {
      const code = knownAssetCode(b.asset_code, b.asset_issuer);
      if (code) byCode[code] = Number(b.balance);
    }
    document.querySelectorAll("[data-asset-bal]").forEach((el) => {
      const v = byCode[el.dataset.assetBal];
      el.textContent = hide ? "••••" : v == null ? "No trustline" : fmt(v);
    });
    const tot = $("settings-total");
    if (tot) tot.textContent = hide ? "••••"
      : Object.entries(byCode).map(([c, v]) => `${fmt(v)} ${c}`).join(" · ");
    // Money moved (or first load): panel data may be stale, so the
    // next panel open auto-reloads instead of trusting the cache.
    for (const k of Object.keys(autoLoadState))
      if (!autoLoadState[k].busy) delete autoLoadState[k];
    lastSyncAt = new Date().toLocaleTimeString("en-GB",
      { hour: "2-digit", minute: "2-digit" });
    renderSessionStatus("ok");
  } catch {
    if (store.me?.publicKey === pub) {
      // A failed fetch must not erase a balance we already showed;
      // the session pill marks it stale instead.
      if (shownBalance === null) $("balance").textContent = "—";
      renderSessionStatus("bad",
        "Could not reach Stellar testnet — check your connection, then Reconnect.");
    }
  }
}
$("copy-address").addEventListener("click", async (ev) => {
  if (!store.me) return;
  try { await navigator.clipboard.writeText(store.me.publicKey);
    ev.target.textContent = "Copied ✓"; toast("Address copied"); }
  catch { ev.target.textContent = "Copy failed"; }
  setTimeout(() => { ev.target.textContent = "Copy address"; }, 2000);
});
$("toggle-balance").addEventListener("click", (ev) => {
  const hide = !lsGet("starflow-hide-balance", false);
  lsSet("starflow-hide-balance", hide);
  ev.target.textContent = hide ? "Show balance" : "Hide balance";
  ev.target.setAttribute("aria-pressed", String(hide));
  if (hide) { $("balance").textContent = "••••"; $("other-balances").textContent = "";
    document.querySelectorAll("[data-asset-bal]").forEach((el) => el.textContent = "••••");
    if ($("settings-total")) $("settings-total").textContent = "••••"; }
  else refreshBalance();
});
if (lsGet("starflow-hide-balance", false)) {
  $("toggle-balance").textContent = "Show balance";
  $("toggle-balance").setAttribute("aria-pressed", "true");
}
$("payroll-template").addEventListener("click", () => {
  const blob = new Blob(["username,amount,asset\nmaya,25,XLM\nkenji,25,USDC\nlucia,25,FLOW\n"],
    { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = "starflow-payroll-template.csv";
  a.click(); URL.revokeObjectURL(a.href);
  toast("Template downloaded");
});
$("escrow-check-rep").addEventListener("click", () => {
  const name = normUser($("escrow-to").value);
  showPanel("reputation");
  if (name) { $("reputation-who").value = name; $("reputation-lookup").click(); }
  else $("reputation-who").focus();
});
$("analytics-copy").addEventListener("click", async (ev) => {
  const txt = $("analytics-body").textContent.replace(/\s+/g, " ").trim();
  if (!txt || txt.startsWith("Load analytics"))
    return out("analytics-out", "Load analytics first, then copy the summary.", false);
  try { await navigator.clipboard.writeText("Starflow analytics — " + txt);
    ev.target.textContent = "Copied ✓"; toast("Summary copied"); }
  catch { ev.target.textContent = "Copy failed"; }
  setTimeout(() => { ev.target.textContent = "Copy summary"; }, 2000);
});
$("sign-out").addEventListener("click", async () => {
  authGen++;
  wipeAccountUI(); // QR/links/balance gone instantly, before the switch settles
  await switchToAccount(null); // saved accounts stay for switch-back
  wipeAccountUI();
  renderAccount();
});
$("switch-account").addEventListener("click", () => {
  $("onboard").classList.remove("hidden");
  $("onboard-form").classList.remove("hidden");
  $("create-account").classList.remove("hidden");
  $("backup-signin").classList.remove("hidden");
  $("onboard").scrollIntoView({ behavior: "smooth", block: "center" });
});

// Live username availability against the on-chain registry (debounced;
// a stale answer never overwrites a newer keystroke).
for (const [inputId, statusId] of [["username", "username-status"],
    ["claim-username", "claim-username-status"]]) {
  let timer, seq = 0;
  $(inputId).addEventListener("input", (ev) => {
    const name = ev.target.value.trim().replace(/^@/, "").toLowerCase();
    const el = $(statusId); const mine = ++seq;
    clearTimeout(timer);
    if (!name) { el.textContent = ""; return; }
    if (!validUsername(name)) {
      el.textContent = "3–20 letters, numbers or underscores.";
      el.dataset.state = "bad"; return;
    }
    if (deviceLimitError(name)) {
      el.textContent = `This device already created ${DEVICE_USERNAME_LIMIT} usernames — the per-device limit.`;
      el.dataset.state = "bad"; return;
    }
    el.textContent = "Checking the registry…"; el.dataset.state = "";
    timer = setTimeout(async () => {
      try {
        const taken = await resolveUsername(name);
        if (mine !== seq) return;
        el.textContent = taken ? `@${name} is taken — try another.`
          : `@${name} is available ✓`;
        el.dataset.state = taken ? "bad" : "good";
      } catch { if (mine === seq) el.textContent = ""; }
    }, 450);
  });
}

// ---- Soroban registry (username <-> address, on-chain) ----
const resolveCache = {};
const simAccountCache = {};
async function simulateCall(contractId, fn, args) {
  const source = store.me?.publicKey || CONFIG.sponsor;
  // Read-only simulation: cache the source account so scanning escrows /
  // profile keys does not refetch it dozens of times through the proxy.
  const account = simAccountCache[source] ||
    (simAccountCache[source] = await rpcServer.getAccount(source));
  const contract = new StellarSdk.Contract(contractId);
  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: "100000", networkPassphrase: PASSPHRASE,
  }).addOperation(contract.call(fn, ...args)).setTimeout(120).build();
  const sim = await rpcServer.simulateTransaction(tx);
  if (StellarSdk.rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return sim;
}
async function resolveUsername(username) {
  if (resolveCache[username]) return resolveCache[username];
  const sim = await simulateCall(CONFIG.registryContract, "resolve",
    [StellarSdk.nativeToScVal(username, { type: "string" })]);
  const addr = StellarSdk.scValToNative(sim.result.retval);
  if (addr) {
    resolveCache[username] = addr;
    const users = store.users; users[username] = addr; store.users = users;
  }
  return addr;
}
async function usernameOf(address) {
  if (address === CONFIG.sponsor) return "Starflow sponsor";
  const local = Object.entries(store.users).find(([, a]) => a === address);
  if (local) return "@" + local[0];
  try {
    const sim = await simulateCall(CONFIG.registryContract, "username_of",
      [StellarSdk.nativeToScVal(address, { type: "address" })]);
    const name = StellarSdk.scValToNative(sim.result.retval);
    if (name) {
      const users = store.users; users[name] = address; store.users = users;
      return "@" + name;
    }
  } catch { /* fall through to short address */ }
  return address.slice(0, 6) + "…" + address.slice(-4);
}

// One transaction at a time per browser: profile sync, escrow actions and
// payments share the account sequence, so they queue instead of racing
// into tx_bad_seq.
let txChain = Promise.resolve();
function withTxLock(fn) {
  const run = txChain.then(async () => {
    // Web Locks serialize across tabs too: two tabs of the same account
    // queue instead of racing the sequence into a double-pay / bad_seq.
    if (navigator.locks?.request)
      return navigator.locks.request("starflow-tx", fn);
    return fn();
  }, async () => {
    if (navigator.locks?.request)
      return navigator.locks.request("starflow-tx", fn);
    return fn();
  });
  txChain = run.then(() => {}, () => {});
  return run;
}
// Pending-transaction recovery: record the hash before submitting so a
// refresh / closed tab mid-flight can check the ledger on return
// instead of the user resending a payment that already landed.
function recordPendingTx(tx) {
  try {
    localStorage.setItem("starflow-pending-tx", JSON.stringify({
      hash: tx.hash().toString("hex"), at: Date.now(),
      owner: store.me?.publicKey || null }));
  } catch {}
}
function clearPendingTx(hash) {
  try {
    const cur = lsGet("starflow-pending-tx", null);
    if (!cur || !hash || cur.hash === hash)
      localStorage.removeItem("starflow-pending-tx");
  } catch {}
}
async function checkPendingTx() {
  const cur = lsGet("starflow-pending-tx", null);
  if (!cur?.hash || !store.me || cur.owner !== store.me.publicKey) return;
  try {
    await horizon.transactions().transaction(cur.hash).call();
    clearPendingTx(cur.hash);
    toast("Recovered: your last transaction landed on-chain — no need to resend.");
    refreshBalance();
  } catch {
    if (Date.now() - (cur.at || 0) > 10 * 60 * 1000) clearPendingTx(cur.hash);
    else toast("A transaction is still settling — check History before sending again.");
  }
}

// Invoke a contract, signed by kp, fees paid by the sponsor fee-bump.
function invokeContract(contractId, fn, args, kp = myKeypair()) {
  return withTxLock(() => invokeContractInner(contractId, fn, args, kp));
}
async function invokeContractInner(contractId, fn, args, kp) {
  const account = await rpcServer.getAccount(kp.publicKey());
  const contract = new StellarSdk.Contract(contractId);
  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: "100000", networkPassphrase: PASSPHRASE,
  }).addOperation(contract.call(fn, ...args)).setTimeout(180).build();
  const sim = await rpcServer.simulateTransaction(tx);
  if (StellarSdk.rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  const prepared = StellarSdk.rpc.assembleTransaction(tx, sim).build();
  prepared.sign(kp);
  const hash = await submitFeeBumped(prepared);
  let value = sim.result?.retval;
  try {
    for (let i = 0; i < 6; i++) {
      const got = await rpcServer.getTransaction(hash);
      if (got.status === "SUCCESS") { value = got.returnValue || value; break; }
      if (got.status === "FAILED") break;
      await new Promise((r) => setTimeout(r, 2000));
    }
  } catch { /* simulation value as fallback */ }
  return { hash, value };
}

// Horizon submission through a flaky proxy can 504 even when the
// transaction landed. On a gateway/timeout error, poll the tx hash
// first; only resubmit when it truly never arrived.
async function submitHorizon(tx) {
  recordPendingTx(tx);
  try {
    const res = await horizon.submitTransaction(tx);
    clearPendingTx(res.hash);
    return res.hash;
  } catch (e) {
    // A 400 with no result_codes means the proxy/upstream gave up, not
    // that the ledger rejected us — the tx may still have landed.
    const codes = e.response?.data?.extras?.result_codes;
    if (codes) { clearPendingTx(tx.hash().toString("hex")); throw e; }
    if (!/400|504|502|timeout|gateway|abort/i.test(e.message || "")) throw e;
    const hash = tx.hash().toString("hex");
    for (let i = 0; i < 6; i++) {
      await new Promise((r) => setTimeout(r, 3000));
      try {
        await horizon.transactions().transaction(hash).call();
        clearPendingTx(hash);
        return hash;
      } catch { /* not landed yet */ }
    }
    const res = await horizon.submitTransaction(tx);
    clearPendingTx(res.hash);
    return res.hash;
  }
}

// Hand a signed transaction to the sponsor service, which wraps it in a
// fee-bump (sponsor pays) and submits. Falls back to direct submission
// when the sponsor service is not reachable (static hosting).
async function submitFeeBumped(tx) {
  recordPendingTx(tx);
  try {
    const r = await fetch("/api/feebump", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ xdr: tx.toXDR() }), signal: AbortSignal.timeout(90000),
    });
    if (!String(r.headers.get("content-type") || "").includes("json"))
      throw new Error("network: no sponsor service");
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.error) throw new Error(data.error || "fee-bump failed");
    if (!data.hash) throw new Error("network: sponsor gave no hash");
    clearPendingTx(tx.hash().toString("hex"));
    return data.hash;
  } catch (e) {
    if (!/fetch|network|abort|timeout|json|pattern/i.test(e.message || "")) throw e;
    const hash = tx.hash().toString("hex");
    for (let i = 0; i < 4; i++) {
      try { await horizon.transactions().transaction(hash).call();
        clearPendingTx(hash); return hash; }
      catch { await new Promise((r) => setTimeout(r, 3000)); }
    }
    return await submitHorizon(tx);
  }
}

function buildAndSubmit(ops, kp = myKeypair(), memo = null) {
  return withTxLock(() => buildAndSubmitInner(ops, kp, memo));
}
async function buildAndSubmitInner(ops, kp, memo = null) {
  const account = await horizon.loadAccount(kp.publicKey());
  const builder = new StellarSdk.TransactionBuilder(account, {
    fee: StellarSdk.BASE_FEE, networkPassphrase: PASSPHRASE,
  });
  ops.forEach((op) => builder.addOperation(op));
  if (memo) builder.addMemo(StellarSdk.Memo.text(memoText(memo)));
  const tx = builder.setTimeout(180).build();
  tx.sign(kp);
  return { hash: await submitFeeBumped(tx) };
}

// Sponsored onboarding: sponsor covers reserves (account + FLOW trustline)
// and the transaction fee. seedXlm is demo balance from the sponsor so a
// new sender can transact immediately; claimants get 0 and live off the
// claimed amount. The new account co-signs and submits.
async function onboardSponsored(kp, seedXlm) {
  try {
    const r = await fetch("/api/onboard", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ publicKey: kp.publicKey(), seedXlm }),
      signal: AbortSignal.timeout(90000),
    });
    if (!String(r.headers.get("content-type") || "").includes("json"))
      throw new Error("network: no sponsor service");
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || "onboarding failed");
    if (data.exists) return null;
    const tx = StellarSdk.TransactionBuilder.fromXDR(data.xdr, PASSPHRASE);
    tx.sign(kp);
    return await submitHorizon(tx);
  } catch (e) {
    if (!/fetch|network|abort|timeout/i.test(e.message || "")) throw e;
    // Static hosting fallback (GitHub Pages demo): Friendbot funds the
    // testnet account, then it adds its own FLOW trustline.
    try { await horizon.loadAccount(kp.publicKey()); return null; } catch {}
    const fb = await fetch("https://friendbot.stellar.org/?addr=" + encodeURIComponent(kp.publicKey()));
    if (!fb.ok) throw new Error("Friendbot funding failed");
    const account = await horizon.loadAccount(kp.publicKey());
    const tx = new StellarSdk.TransactionBuilder(account, {
      fee: StellarSdk.BASE_FEE, networkPassphrase: PASSPHRASE,
    }).addOperation(StellarSdk.Operation.changeTrust({ asset: FLOW }))
      .addOperation(StellarSdk.Operation.changeTrust({ asset: USDC }))
      .setTimeout(180).build();
    tx.sign(kp);
    return await submitHorizon(tx);
  }
}

async function registerUsername(username, kp) {
  return invokeContract(CONFIG.registryContract, "register", [
    StellarSdk.nativeToScVal(username, { type: "string" }),
    StellarSdk.nativeToScVal(kp.publicKey(), { type: "address" }),
  ], kp);
}
async function adoptAccount(username, kp) {
  const users = store.users; users[username] = kp.publicKey(); store.users = users;
  const me = { username, publicKey: kp.publicKey(), secret: kp.secret() };
  const accounts = store.accounts; accounts[username] = me; store.accounts = accounts;
  resolveCache[username] = kp.publicKey();
  // Per-account settings isolation on EVERY entry path (create/claim
  // included) — otherwise the previous account's schedules could run
  // from this account's balance.
  await switchToAccount(me);
}

// Tabs (sidebar on desktop, bottom nav on mobile) + quick-action chips.
function moveNavIndicator() {
  const nav = document.querySelector("nav.tabs");
  const active = nav.querySelector('button[aria-selected="true"]');
  let ind = nav.querySelector(".nav-indicator");
  if (!ind) { ind = document.createElement("span"); ind.className = "nav-indicator"; nav.appendChild(ind); }
  if (active) {
    ind.style.height = active.offsetHeight + "px";
    ind.style.transform = `translateY(${active.offsetTop}px)`;
  }
}
function showPanel(name) {
  document.querySelectorAll("nav.tabs button").forEach((b) =>
    b.setAttribute("aria-selected", String(b.dataset.panel === name)));
  moveNavIndicator();
  document.querySelectorAll("section.panel").forEach((p) => p.classList.remove("active"));
  $("panel-" + name).classList.add("active");
  if (name === "home") renderAttention();
  autoLoadPanel(name);
}
document.querySelectorAll("nav.tabs button").forEach((btn) =>
  btn.addEventListener("click", () => showPanel(btn.dataset.panel)));
document.querySelectorAll("[data-goto]").forEach((btn) =>
  btn.addEventListener("click", () => {
    showPanel(btn.dataset.goto);
    $("panel-" + btn.dataset.goto).scrollIntoView({ behavior: "smooth" });
  }));

// Onboarding: sponsored account + on-chain username, no Friendbot, no gas.
$("create-account").addEventListener("click", async (ev) => {
  const username = normUser($("username").value);
  if (usernameError(username)) return out("onboard-out", usernameError(username), false);
  if (deviceLimitError(username)) return out("onboard-out", deviceLimitError(username), false);
  ev.target.disabled = true;
  try {
    if (await resolveUsername(username)) {
      return out("onboard-out", `@${username} is already registered on-chain. Pick another.`, false);
    }
    const pending = lsGet("starflow-pending-create", null);
    const kp = pending?.username === username && pending.secret
      ? StellarSdk.Keypair.fromSecret(pending.secret)
      : StellarSdk.Keypair.random();
    localStorage.setItem("starflow-pending-create",
      JSON.stringify({ username, secret: kp.secret() }));
    out("onboard-out", "Creating your sponsored account on Stellar testnet…");
    const onboardHash = await onboardSponsored(kp, 100);
    out("onboard-out", "Registering your username on-chain…");
    const reg = await registerUsername(username, kp);
    recordDeviceUsername(username);
    await adoptAccount(username, kp);
    localStorage.removeItem("starflow-pending-create");
    out("onboard-out",
      `Welcome, @${username}. Your account was sponsored into existence — reserves and fees ` +
      `covered, 100 testnet XLM seeded, username registered on-chain. ` +
      (onboardHash ? `<a href="${explorerTx(onboardHash)}" target="_blank">Onboarding tx</a> · ` : "") +
      `<a href="${explorerTx(reg.hash)}" target="_blank">Registry tx</a>`);
    await refreshBalance();
    // Collapse the form, keep the welcome + tx links visible this once;
    // on later visits the onboarding card stays hidden entirely.
    $("onboard").classList.remove("hidden");
    $("onboard-form").classList.add("hidden");
    $("create-account").classList.add("hidden");
    renderAllLists();
  } catch (e) { outErr("onboard-out", e); } finally { ev.target.disabled = false; }
});

// Claim link: the secret in the fragment IS the claimant account. Claiming
// sponsors that account into existence, registers the chosen username to
// it, then claims every claimable balance waiting for it — fees sponsored.
let claimSecret = null;
$("claim-btn").addEventListener("click", async (ev) => {
  const username = normUser($("claim-username").value);
  if (!/^[a-z0-9_]{3,20}$/.test(username)) {
    return out("claim-out", usernameError(username), false);
  }
  if (!claimSecret) return out("claim-out", "This claim link is incomplete.", false);
  ev.target.disabled = true;
  try {
    const kp = StellarSdk.Keypair.fromSecret(claimSecret);
    const takenBy = await resolveUsername(username);
    if (takenBy && takenBy !== kp.publicKey()) {
      return out("claim-out", `@${username} is already registered on-chain. Pick another.`, false);
    }
    if (!takenBy && deviceLimitError(username)) {
      return out("claim-out", deviceLimitError(username), false);
    }
    const pre = await horizon.claimableBalances().claimant(kp.publicKey()).limit(50).call()
      .catch(() => null);
    if (pre && !pre.records.length)
      return out("claim-out", "No claimable balance is waiting for this link — it may already have been claimed.", false);
    out("claim-out", "Creating your sponsored account…");
    await onboardSponsored(kp, 0);
    if (!takenBy) {
      out("claim-out", "Registering your username on-chain…");
      await registerUsername(username, kp);
      recordDeviceUsername(username);
    }
    const page = await horizon.claimableBalances().claimant(kp.publicKey()).limit(50).call();
    const nowSec = Math.floor(Date.now() / 1000);
    const claimableNow = (pred) => {
      if (!pred || pred.unconditional) return true;
      if (pred.abs_before) {
        const t = Number(pred.abs_before) || Date.parse(pred.abs_before) / 1000;
        return nowSec < t;
      }
      if (pred.abs_before_epoch) return nowSec < Number(pred.abs_before_epoch);
      if (pred.rel_before) return false; // expiry handled by sender reclaim
      if (pred.not) return !claimableNow(pred.not);
      if (pred.and) return pred.and.every(claimableNow);
      if (pred.or) return pred.or.some(claimableNow);
      return true;
    };
    page.records = page.records.filter((r) => {
      const mine = (r.claimants || []).find((c) => c.destination === kp.publicKey());
      return mine && claimableNow(mine.predicate);
    }).slice(0, 100);
    if (!page.records.length) {
      return out("claim-out", "No claimable balance is waiting for this link — it may already have been claimed.", false);
    }
    const byAsset = {};
    for (const r of page.records) {
      const code = r.asset === "native" ? "XLM" : r.asset.split(":")[0];
      byAsset[code] = (byAsset[code] || 0) + Number(r.amount);
    }
    const total = byAsset.XLM || 0;
    const ops = page.records.map((r) =>
      StellarSdk.Operation.claimClaimableBalance({ balanceId: r.id }));
    const res = await buildAndSubmit(ops, kp);
    await adoptAccount(username, kp);
    history.replaceState(null, "", location.pathname);
    const summary = Object.entries(byAsset)
      .map(([c, a]) => `${fmt(a)} ${c}`).join(" + ");
    out("claim-out",
      `Claimed ${summary}, @${username}. ` +
      `Your account was sponsored into existence and the claim fee was covered — you never needed gas. ` +
      `<a href="${explorerTx(res.hash)}" target="_blank">Claim transaction</a>`);
    await refreshBalance();
    $("claim-form").classList.add("hidden");
    $("claim-btn").classList.add("hidden");
    renderAllLists();
  } catch (e) { outErr("claim-out", e); } finally { ev.target.disabled = false; }
});

// Pay a registered username directly, or lock a claimable balance + link.
async function payOp(username, amount, assetCode = "XLM", expirySecs = 0) {
  const asset = ASSETS[assetCode] || StellarSdk.Asset.native();
  const known = await resolveUsername(username);
  if (known) {
    if (assetCode !== "XLM") {
      // Exact-amount conversion: recipient gets precisely `amount`,
      // sender pays the live quote (+2% slippage cap), not a hardcoded
      // rate that over-delivered by 10-30%.
      const conv = await convertOp(known, asset, amount);
      return { ops: [conv], link: null, converted: true };
    }
    return { ops: [StellarSdk.Operation.payment({
      destination: known, asset, amount: String(amount),
    })], link: null };
  }
  const claimKp = StellarSdk.Keypair.random();
  // Expiring claim links: recipient may claim before the deadline,
  // sender may reclaim after it — both predicates live on-chain in
  // the claimable balance, so unclaimed money is never stuck.
  const claimants = expirySecs > 0
    ? [new StellarSdk.Claimant(claimKp.publicKey(),
        StellarSdk.Claimant.predicateBeforeRelativeTime(String(expirySecs))),
       new StellarSdk.Claimant(myKeypair().publicKey(),
        StellarSdk.Claimant.predicateNot(
          StellarSdk.Claimant.predicateBeforeRelativeTime(String(expirySecs))))]
    : [new StellarSdk.Claimant(claimKp.publicKey(),
        StellarSdk.Claimant.predicateUnconditional())];
  const claimOp = StellarSdk.Operation.createClaimableBalance({
    asset, amount: String(amount), claimants,
  });
  const link = `${location.origin}${location.pathname}#claim=${claimKp.secret()}&for=${username}`;
  const claimMeta = { id: Date.now() + "-" + username, to: username,
    amount: String(amount), asset: assetCode,
    expiresAt: expirySecs > 0 ? Date.now() + expirySecs * 1000 : null,
    claimant: claimKp.publicKey() };
  if (assetCode === "XLM") return { ops: [claimOp], link, claimMeta };
  // Non-XLM for someone without an account: convert XLM -> asset to
  // yourself first (same transaction), then lock it claimable.
  const conv = await convertOp(myKeypair().publicKey(), asset, amount);
  return { ops: [conv, claimOp], link, claimMeta, converted: true };
}

async function convertOp(destination, asset, amount) {
  const paths = await horizon.strictReceivePaths(
    [StellarSdk.Asset.native()], asset, String(amount)).call();
  if (!paths.records.length)
    throw new Error(`No ${asset.code} liquidity path on testnet right now.`);
  const best = paths.records[0];
  const path = (best.path || []).map((a) =>
    a.asset_type === "native" ? StellarSdk.Asset.native()
      : new StellarSdk.Asset(a.asset_code, a.asset_issuer));
  const sendMax = (Math.ceil(Number(best.source_amount) * 1.02 * 1e7) / 1e7).toFixed(7);
  return StellarSdk.Operation.pathPaymentStrictReceive({
    sendAsset: StellarSdk.Asset.native(), sendMax,
    destination, destAsset: asset, destAmount: String(amount), path,
  });
}
async function sendPay(to, amount, expirySecs = 0, note = "") {
  const { ops, link, claimMeta } = await payOp(to, amount, "XLM", expirySecs);
  const res = await buildAndSubmit(ops, myKeypair(), note || null);
  if (claimMeta) {
    const sent = lsArray("starflow-sent-claims");
    sent.unshift({ ...claimMeta, hash: res.hash });
    lsSet("starflow-sent-claims", sent.slice(0, 24));
    if (link) {
      const links = lsGet("starflow-claim-links", {});
      links[claimMeta.id] = link;
      localStorage.setItem("starflow-claim-links", JSON.stringify(links));
    }
    renderSentClaims();
  }
  return { hash: res.hash, link };
}
function renderSentClaims() {
  const el = $("sent-claims"); if (!el) return;
  const sent = lsArray("starflow-sent-claims");
  el.innerHTML = sent.length ? sent.map((c) => {
    const expired = c.expiresAt && Date.now() > c.expiresAt;
    return `<div class="card"><h4>${fmt(c.amount)} ${esc(c.asset)} to @${esc(c.to)}</h4>
      <p>${c.expiresAt ? (expired ? "Expired — reclaimable by you."
        : "Expires " + fmtDate(c.expiresAt)) : "No expiry."}</p>
      ${lsGet("starflow-claim-links", {})[c.id] && !expired
        ? linkBox(lsGet("starflow-claim-links", {})[c.id], "Scan to claim") : ""}
      ${expired ? `<button class="btn small" type="button" data-reclaim="${esc(c.id)}">Reclaim my money</button>` : ""}
      <div class="out" id="reclaim-out-${esc(c.id)}"></div></div>`;
  }).join("")
    : `<div class="empty">No claim links sent yet. Pay a username that has no account and the link shows up here, with its expiry.</div>`;
  renderAttention();
  el.querySelectorAll("[data-reclaim]").forEach((b) =>
    b.addEventListener("click", () => reclaimClaim(b.dataset.reclaim)));
}
async function reclaimClaim(id) {
  const c = lsArray("starflow-sent-claims").find((x) => x.id === id);
  if (!c) return;
  const outId = "reclaim-out-" + id;
  try {
    const page = await horizon.claimableBalances()
      .claimant(myKeypair().publicKey()).limit(50).call();
    const bal = page.records.find((r) =>
      r.sponsor === myKeypair().publicKey() &&
      Number(r.amount) === Number(c.amount) &&
      (r.asset === "native" ? "XLM" : r.asset.split(":")[0]) === c.asset &&
      r.claimants.some((cl) => cl.destination === c.claimant));
    if (!bal) throw new Error("Nothing to reclaim — already claimed or reclaimed.");
    const res = await buildAndSubmit([
      StellarSdk.Operation.claimClaimableBalance({ balanceId: bal.id })]);
    lsSet("starflow-sent-claims",
      lsArray("starflow-sent-claims").filter((x) => x.id !== id));
    out(outId, `Reclaimed ${fmt(c.amount)} ${esc(c.asset)}. ` +
      `<a href="${explorerTx(res.hash)}" target="_blank">View transaction</a>`);
    renderSentClaims(); await refreshBalance();
  } catch (e) { out(outId, errText(e), false); }
}


// ---- Legacy vault: inheritance with a contest window ----
// A claimable balance with two predicates: the heir may claim only
// after the unlock time (not-before), the owner may cancel (claim
// back) unconditionally until the heir does. The contest window is
// enforced by the ledger, not by Starflow. Heir must be registered,
// so no secret ever changes hands. Records stay in this browser.
function predicateClaimableNow(pred, nowSec = Math.floor(Date.now() / 1000), createdAt = null) {
  if (!pred || pred.unconditional) return true;
  if (pred.abs_before) {
    const t = Number(pred.abs_before) || Date.parse(pred.abs_before) / 1000;
    return nowSec < t;
  }
  if (pred.abs_before_epoch) return nowSec < Number(pred.abs_before_epoch);
  if (pred.rel_before) {
    if (!createdAt) return false;
    return nowSec < Date.parse(createdAt) / 1000 + Number(pred.rel_before);
  }
  if (pred.not) return !predicateClaimableNow(pred.not, nowSec, createdAt);
  if (pred.and) return pred.and.every((x) => predicateClaimableNow(x, nowSec, createdAt));
  if (pred.or) return pred.or.some((x) => predicateClaimableNow(x, nowSec, createdAt));
  return true;
}
function renderLegacies() {
  const el = $("legacy-list"); if (!el) return;
  const list = lsArray("starflow-legacies");
  el.innerHTML = list.length ? list.map((l) => {
    const open = Date.now() >= l.unlockAt;
    return `<div class="card"><h4>${fmt(l.amount)} XLM legacy for @${esc(l.to)}</h4>
      <p>${open ? "Unlocked — your heir can claim it now; you can still cancel until they do."
        : "Contest window open until " + fmtDate(l.unlockAt) + " — cancel any time before your heir claims."}</p>
      <button class="btn small ghost" type="button" data-legacy-cancel="${esc(l.id)}">Cancel &amp; take it back</button>
      <div class="out" id="legacy-out-${esc(l.id)}"></div></div>`;
  }).join("")
    : `<div class="empty">No legacy vaults yet. Lock one above and it shows here with its contest window.</div>`;
  el.querySelectorAll("[data-legacy-cancel]").forEach((b) =>
    b.addEventListener("click", () => cancelLegacy(b.dataset.legacyCancel)));
}
async function findLegacyBalance(heirsAddr, rec = null) {
  const page = await horizon.claimableBalances()
    .claimant(myKeypair().publicKey()).limit(50).call();
  return page.records.find((r) =>
    r.sponsor === myKeypair().publicKey() && r.asset === "native" &&
    (!rec || Number(r.amount) === Number(rec.amount)) &&
    r.claimants.some((c) => c.destination === heirsAddr && c.predicate?.not) &&
    r.claimants.some((c) => c.destination === myKeypair().publicKey() &&
      c.predicate?.unconditional));
}
async function cancelLegacy(id) {
  const l = lsArray("starflow-legacies").find((x) => x.id === id);
  if (!l) return;
  try {
    const bal = await findLegacyBalance(l.heir, l);
    if (!bal) throw new Error("Nothing to cancel — already claimed or cancelled.");
    const res = await buildAndSubmit([
      StellarSdk.Operation.claimClaimableBalance({ balanceId: bal.id })]);
    lsSet("starflow-legacies",
      lsArray("starflow-legacies").filter((x) => x.id !== id));
    out("legacy-out", `Legacy cancelled, ${fmt(l.amount)} XLM is back with you. ` +
      `<a href="${explorerTx(res.hash)}" target="_blank">View transaction</a>`);
    renderLegacies(); await refreshBalance();
  } catch (e) { outErr("legacy-out-" + id, e); }
}
$("legacy-create")?.addEventListener("click", async (ev) => {
  const to = normUser($("legacy-to").value);
  const amount = $("legacy-amount").value;
  const secs = Number($("legacy-unlock").value || 0);
  if (!validUsername(to)) return out("legacy-out", "Usernames are 3–20 letters, numbers or underscores.", false);
  if (isSelf(to)) return out("legacy-out", "Your heir cannot be yourself.", false);
  if (!validAmount(amount)) return out("legacy-out", "Enter a valid amount (max 7 decimals).", false);
  ev.target.disabled = true;
  try {
    const heir = await resolveUsername(to);
    if (!heir) return out("legacy-out",
      `@${to} has no Starflow account yet — a legacy needs a registered heir, so no secret link changes hands. Pay them a claim link first to get them set up.`, false);
    const unlockSec = Math.floor(Date.now() / 1000) + secs;
    const op = StellarSdk.Operation.createClaimableBalance({
      asset: StellarSdk.Asset.native(), amount: String(amount),
      claimants: [
        new StellarSdk.Claimant(heir, StellarSdk.Claimant.predicateNot(
          StellarSdk.Claimant.predicateBeforeAbsoluteTime(String(unlockSec)))),
        new StellarSdk.Claimant(myKeypair().publicKey(),
          StellarSdk.Claimant.predicateUnconditional()),
      ],
    });
    const res = await buildAndSubmit([op], myKeypair(), "Starflow legacy");
    const list = lsArray("starflow-legacies");
    list.unshift({ id: Date.now() + "-" + to, to, heir,
      amount: String(amount), unlockAt: unlockSec * 1000, hash: res.hash });
    lsSet("starflow-legacies", list.slice(0, 24));
    out("legacy-out", `Legacy locked: ${fmt(amount)} XLM for @${to}, claimable after ` +
      `${fmtDate(unlockSec * 1000)}. Until they claim, you can cancel it below. ` +
      `<a href="${explorerTx(res.hash)}" target="_blank">View transaction</a>`);
    renderLegacies(); await refreshBalance();
  } catch (e) { outErr("legacy-out", e); }
  finally { ev.target.disabled = false; }
});
$("legacy-check")?.addEventListener("click", async (ev) => {
  if (!store.me) return out("legacy-out", "Create your account first.", false);
  ev.target.disabled = true;
  try {
    const page = await horizon.claimableBalances()
      .claimant(myKeypair().publicKey()).limit(50).call();
    const mine = page.records.filter((r) => {
      if (r.sponsor === myKeypair().publicKey()) return false;
      const c = (r.claimants || []).find((x) => x.destination === myKeypair().publicKey());
      return c && c.predicate?.not && predicateClaimableNow(c.predicate, Math.floor(Date.now()/1000), r.created_at);
    });
    const el = $("legacy-incoming");
    el.innerHTML = mine.length ? mine.map((r) => {
      const code = r.asset === "native" ? "XLM" : r.asset.split(":")[0];
      return `<div class="card"><h4>${fmt(r.amount)} ${esc(code)} left for you</h4>
        <p>Unlocked and claimable now. The sender can still cancel until you claim.</p>
        <button class="btn small" type="button" data-legacy-claim="${esc(r.id)}">Claim my legacy</button></div>`;
    }).join("")
      : `<div class="empty">No unlocked legacy is waiting for you right now.</div>`;
    el.querySelectorAll("[data-legacy-claim]").forEach((b) =>
      b.addEventListener("click", async () => {
        b.disabled = true;
        try {
          const res = await buildAndSubmit([
            StellarSdk.Operation.claimClaimableBalance({ balanceId: b.dataset.legacyClaim })]);
          out("legacy-out", `Legacy claimed. <a href="${explorerTx(res.hash)}" target="_blank">View transaction</a>`);
          el.innerHTML = ""; await refreshBalance();
        } catch (e) { outErr("legacy-out", e); b.disabled = false; }
      }));
  } catch (e) { outErr("legacy-out", e); }
  finally { ev.target.disabled = false; }
});

$("pay-send").addEventListener("click", async (ev) => {
  const to = normUser($("pay-to").value);
  const amount = $("pay-amount").value;
  if (!validUsername(to)) return out("pay-out", "Usernames are 3–20 letters, numbers or underscores.", false);
  if (isSelf(to)) return out("pay-out", "That is your own username.", false);
  if (!validAmount(amount)) return out("pay-out", "Enter a valid amount (max 7 decimals).", false);
  if (!navigator.onLine) return out("pay-out",
    "You are offline. Reconnect before signing — nothing was sent.", false);
  const expirySel = $("pay-expiry");
  const note = $("pay-note").value.trim();
  const expiry = Number(expirySel?.value || 0);
  const signerPub = store.me?.publicKey;
  ev.target.disabled = true; // no second review / double-send
  const ok = await reviewTransaction({
    title: `Send ${fmt(amount)} XLM to @${to}?`,
    rows: [["Recipient", "@" + to], ["Amount", fmt(amount) + " XLM"],
      ["Network", "Stellar testnet (demo funds)"],
      ["Note", note || "—"],
      ["If unregistered", "Claim link · expires " +
        (expirySel?.selectedOptions?.[0]?.textContent || "in 7 days")]],
    note: "If @"+to+" already has Starflow, this lands in their account. " +
      "Otherwise it waits in a claimable balance behind your link. " +
      "Testnet transactions cannot be undone.",
  });
  if (!ok) { ev.target.disabled = false;
    return out("pay-out", "Cancelled — nothing was sent."); }
  if (!reviewStillValid(signerPub)) { ev.target.disabled = false;
    return out("pay-out",
      "Account or connection changed while reviewing — nothing was sent. Review again.", false); }
  try {
    const { hash, link } = await sendPay(to, amount, expiry, note);
    out("pay-out",
      `Sent ${fmt(amount)} XLM to @${to}. <a href="${explorerTx(hash)}" target="_blank">View transaction</a>` +
      (link ? `<br>@${to} has no account yet — send them this claim link:` +
              linkBox(link, "Scan to claim") : ""));
    saveContact(to, false);
    await refreshBalance();
  } catch (e) { outErr("pay-out", e); } finally { ev.target.disabled = false; }
});

// ---- Contacts (this browser) ----
function saveContact(username, announce = true) {
  if (!/^[a-z0-9_]{3,20}$/.test(username)) return;
  const contacts = lsArray("starflow-contacts");
  if (!contacts.includes(username)) {
    contacts.unshift(username);
    lsSet("starflow-contacts", contacts.slice(0, 24));
  }
  renderContacts();
  if (announce) out("pay-out", `Saved @${username} to your contacts.`);
}
function renderContacts() {
  const contacts = lsArray("starflow-contacts").filter((c) => validUsername(c));
  $("contact-list").innerHTML = contacts.length
    ? contacts.map((c) => `<span class="contact" data-contact="${esc(c)}" role="button" tabindex="0">
        <span class="avatar">${esc(c[0].toUpperCase())}</span>@${esc(c)}
        <button class="x" type="button" data-del-contact="${esc(c)}" aria-label="Remove @${esc(c)}">✕</button>
      </span>`).join("")
    : `<div class="empty">No contacts yet. Pay someone, or type a username above and tap “Save as contact”.</div>`;
  $("contact-list").querySelectorAll("[data-contact]").forEach((el) => {
    const pick = (e) => {
      if (e.target.dataset.delContact) return;
      $("pay-to").value = el.dataset.contact;
      $("pay-amount").focus();
    };
    el.addEventListener("click", pick);
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(e); }
    });
  });
  $("contact-list").querySelectorAll("[data-del-contact]").forEach((b) =>
    b.addEventListener("click", () => {
      lsSet("starflow-contacts",
        lsArray("starflow-contacts").filter((c) => c !== b.dataset.delContact));
      renderContacts();
    }));
}
$("contact-save").addEventListener("click", () => {
  const to = normUser($("pay-to").value);
  if (!validUsername(to)) return out("pay-out", "Type a valid username first, then save it as a contact.", false);
  saveContact(to);
});

// ---- Request money ----
$("request-create").addEventListener("click", () => {
  if (!store.me) return out("request-out", "Create your account first — requests pay your username.", false);
  const amount = $("request-amount").value;
  const note = $("request-note").value.trim();
  if (!validAmount(amount)) return out("request-out", "Enter a valid amount to request.", false);
  const link = `${location.origin}${location.pathname}#request=${store.me.username}` +
    `&amount=${encodeURIComponent(amount)}` +
    (note ? `&note=${encodeURIComponent(note)}` : "");
  out("request-out",
    `Requesting ${fmt(amount)} XLM${note ? ` for “${esc(note)}”` : ""}. ` +
    `Send this link or QR to whoever owes you:` + linkBox(link, "Scan to pay"));
});
// ---- Split a bill: exact shares + a personal pay link each ----
$("splitbill-create").addEventListener("click", () => {
  if (!store.me) return out("splitbill-out", "Create your account first — shares pay your username.", false);
  const total = $("splitbill-total").value;
  const note = $("splitbill-note").value.trim();
  const people = $("splitbill-people").value.split(/[\s,;]+/).filter(Boolean);
  if (!validAmount(total)) return out("splitbill-out", "Enter a valid total (max 7 decimals).", false);
  const shares = splitBill(total, people);
  if (!shares.length) return out("splitbill-out", "Add at least one person who shares it.", false);
  const bad = shares.find((x) => !validUsername(x.name));
  if (bad) return out("splitbill-out", `@${esc(bad.name)} is not a valid username (3–20 letters, numbers or underscores).`, false);
  if (shares.some((x) => isSelf(x.name)))
    return out("splitbill-out", "Leave yourself out — list only the people who owe you a share.", false);
  out("splitbill-out",
    `${fmt(total)} XLM${note ? ` for “${esc(note)}”` : ""} split ${shares.length} ways. ` +
    `Send each person their own link:` + shares.map((x) => {
      const link = `${location.origin}${location.pathname}#request=${store.me.username}` +
        `&amount=${encodeURIComponent(x.amount)}` +
        `&note=${encodeURIComponent((note || "split bill") + " — @" + x.name + " share")}`;
      return `<br><b>@${esc(x.name)} owes ${fmt(x.amount)} XLM</b>` + linkBox(link, "Scan to pay share");
    }).join(""));
});
let pendingRequest = null;
document.querySelectorAll("#request-amount-chips button").forEach((b) =>
  b.addEventListener("click", () => {
    $("request-open-amount").value = b.dataset.amt;
    document.querySelectorAll("#request-amount-chips button").forEach((x) =>
      x.setAttribute("aria-pressed", String(x === b)));
    $("request-open-amount").focus();
  }));
$("request-pay-btn").addEventListener("click", async (ev) => {
  if (!pendingRequest) return;
  if (!store.me) return out("request-pay-out",
    "Create your Starflow account above first, then pay this request.", false);
  if (!pendingRequest.amount) {
    const v = $("request-open-amount").value;
    if (!validAmount(v)) return out("request-pay-out", "Enter a valid amount first.", false);
    pendingRequest.amount = v;
  }
  ev.target.disabled = true;
  try {
    const { to, amount, note } = pendingRequest;
    if (!validUsername(to)) throw new Error("That request link has an invalid username.");
    if (!validAmount(amount)) throw new Error("That request link has an invalid amount.");
    if (isSelf(to)) throw new Error("This is your own pay link — share it, don't pay it.");
    if (!navigator.onLine) throw new Error(
      "You are offline. Reconnect before signing — nothing was sent.");
    const signerPub = store.me?.publicKey;
    const payerNote = $("request-pay-note").value.trim();
    const okReq = await reviewTransaction({
      title: `Pay ${fmt(amount)} XLM to @${to}?`,
      rows: [["Recipient", "@" + to], ["Amount", fmt(amount) + " XLM"],
        ["Network", "Stellar testnet (demo funds)"],
        ["Note", payerNote || note || "—"]],
      note: "This pays the request link you opened. " +
        "Testnet transactions cannot be undone.",
    });
    if (!okReq) { ev.target.disabled = false;
      return out("request-pay-out", "Cancelled — nothing was sent."); }
    if (!reviewStillValid(signerPub)) { ev.target.disabled = false;
      return out("request-pay-out",
        "Account or connection changed while reviewing — nothing was sent. Review again.", false); }
    const dest = await resolveUsername(to);
    if (!dest) throw new Error(`@${to} is not registered on-chain.`);
    const res = await buildAndSubmit([StellarSdk.Operation.payment({
      destination: dest, asset: StellarSdk.Asset.native(), amount: String(amount),
    })], myKeypair(), payerNote || note || null);
    out("request-pay-out",
      `Paid ${fmt(amount)} XLM to @${to}${note ? ` for “${esc(note)}”` : ""}` +
      `${payerNote ? ` — note “${esc(payerNote)}” rides in the tx memo` : ""}. ` +
      `<a href="${explorerTx(res.hash)}" target="_blank">View transaction</a>`);
    history.replaceState(null, "", location.pathname);
    pendingRequest = null;
    $("request-panel").style.display = "none";
    await refreshBalance();
  } catch (e) { outErr("request-pay-out", e); } finally { ev.target.disabled = false; }
});

// ---- Recurring payments ----
const everyLabel = (ms) => ({ 60000: "minute", 86400000: "day",
  604800000: "week", 2592000000: "month" }[ms] || `${Math.round(ms / 1000)}s`);
function renderRecurring() {
  const list = lsArray("starflow-recurring");
  $("rec-list").innerHTML = list.length
    ? list.map((r) => `<div class="card">
        <h4>${fmt(r.amount)} XLM → @${esc(r.to)}</h4>
        <p>Every ${everyLabel(r.everyMs)} · next due ${fmtDate(r.nextDue)}
           ${r.nextDue <= Date.now() ? '<span class="pill warn">due now</span>' : ""}
           ${r.lastHash ? `<br>Last run <a href="${explorerTx(r.lastHash)}" target="_blank">tx</a> ${fmtDate(r.lastRun)}` : ""}</p>
        <div class="row-btns">
          <button class="btn small" type="button" data-rec-run="${esc(r.id)}">Run now</button>
          <button class="btn ghost small" type="button" data-rec-del="${esc(r.id)}">Cancel</button>
        </div></div>`).join("")
    : `<div class="empty">No recurring payments yet. Schedule one above — it runs from this dashboard when due.</div>`;
  $("rec-list").querySelectorAll("[data-rec-run]").forEach((b) =>
    b.addEventListener("click", () => runRecurring(b.dataset.recRun)));
  $("rec-list").querySelectorAll("[data-rec-del]").forEach((b) =>
    b.addEventListener("click", () => {
      lsSet("starflow-recurring",
        lsArray("starflow-recurring").filter((r) => r.id !== b.dataset.recDel));
      renderRecurring();
    }));
}
const inFlight = new Set();
async function runRecurring(id) {
  if (inFlight.has("rec:" + id)) return;
  inFlight.add("rec:" + id);
  try { return await runRecurringInner(id); }
  finally { inFlight.delete("rec:" + id); }
}
async function runRecurringInner(id) {
  const list = lsArray("starflow-recurring");
  const r = list.find((x) => x.id === id);
  if (!r) return;
  if (!validUsername(r.to) || isSelf(r.to) || !validAmount(r.amount) || !(r.everyMs > 0))
    return out("rec-out", "That schedule is damaged — cancel it and create a new one.", false);
  try {
    const { hash, link } = await sendPay(r.to, r.amount, 604800);
    r.lastRun = Date.now(); r.lastHash = hash;
    r.nextDue = Date.now() + r.everyMs;
    lsSet("starflow-recurring", list);
    out("rec-out",
      `Recurring payment sent: ${fmt(r.amount)} XLM to @${r.to}. ` +
      `<a href="${explorerTx(hash)}" target="_blank">View transaction</a>` +
      (link ? `<br>@${r.to} has no account yet — claim link:` + linkBox(link, "Scan to claim") : ""));
    renderRecurring();
    await refreshBalance();
  } catch (e) {
    r.retryAfter = Date.now() + 5 * 60_000;
    lsSet("starflow-recurring", list); renderRecurring();
    outErr("rec-out", e);
  }
}
$("rec-create").addEventListener("click", () => {
  const to = normUser($("rec-to").value);
  const amount = $("rec-amount").value;
  const everyMs = Number($("rec-every").value);
  if (!validUsername(to) || isSelf(to)) return out("rec-out", "Enter someone else's valid username.", false);
  if (!validAmount(amount)) return out("rec-out", "Enter a valid amount.", false);
  const list = lsArray("starflow-recurring");
  list.unshift({ id: "rec-" + Date.now(), to, amount, everyMs,
    nextDue: Date.now() + everyMs, createdAt: Date.now() });
  lsSet("starflow-recurring", list);
  out("rec-out",
    `Scheduled: ${fmt(amount)} XLM to @${to} every ${everyLabel(everyMs)}, ` +
    `first due ${fmtDate(Date.now() + everyMs)}. It runs when this dashboard is open.`);
  renderRecurring();
});
async function runDueRecurring(announce) {
  const due = lsArray("starflow-recurring").filter((r) =>
    r.nextDue <= Date.now() && !(r.retryAfter > Date.now()));
  if (!due.length) {
    if (announce) out("rec-out", "Nothing due right now.");
    return;
  }
  for (const r of due) await runRecurring(r.id);
}
$("rec-run-due").addEventListener("click", () => runDueRecurring(true));

// ---- Payroll: multi-asset batches, payslips, schedules, batch history ----
function parsePayroll(text) {
  return parsePayrollCsv(text).entries;
}
// Live preview: headcount + totals per asset + first validation error,
// so a typo is caught before the one transaction that pays everyone.
function renderPayrollPreview() {
  const el = $("payroll-preview");
  if (!el) return;
  const { entries, errors } = parsePayrollCsv($("payroll-list").value);
  if (!entries.length && !errors.length) { el.textContent = ""; return; }
  const totals = Object.entries(payrollTotals(entries))
    .map(([c, a]) => `${fmt(a)} ${c}`).join(" + ");
  const err = errors.length
    ? ` · line ${errors[0].line}: ${errors[0].message}` : "";
  const perr = entries.length ? payrollError(entries) : null;
  const dupes = [...new Set(entries.map((e) => e.name)
    .filter((n, i, a) => a.indexOf(n) !== i))];
  el.textContent = `${entries.length} ${entries.length === 1 ? "person" : "people"}` +
    (totals ? ` · ${totals} total` : "") + err +
    (perr && !err ? ` · ${perr}` : "") +
    (dupes.length ? ` · ⚠ ${dupes.map((d) => "@" + d).join(", ")} appears more than once — remove the duplicate before running` : "");
  el.classList.toggle("bad", !!(err || perr));
}
$("payroll-list").addEventListener("input", renderPayrollPreview);
$("payroll-file").addEventListener("change", async (ev) => {
  const file = ev.target.files[0];
  ev.target.value = "";
  if (!file) return;
  if (file.size > 1024 * 1024) return out("payroll-out", "That file is over 1 MB — payroll CSVs are tiny.", false);
  try {
    const { entries, errors } = parsePayrollCsv(await file.text());
    if (!entries.length) {
      return out("payroll-out",
        `No payroll rows found in ${esc(file.name)} — expected ` +
        `username, amount[, asset] per line.`, false);
    }
    $("payroll-list").value = entries
      .map((e) => `${e.name}, ${e.amt}${e.asset !== "XLM" ? ", " + e.asset : ""}`)
      .join("\n");
    renderPayrollPreview();
    out("payroll-out",
      `Imported ${entries.length} ${entries.length === 1 ? "person" : "people"} ` +
      `from ${esc(file.name)}.` +
      (errors.length
        ? ` Skipped ${errors.length} bad row(s): ` +
          errors.map((e) => `line ${e.line} (${e.message})`).join(", ") + "."
        : " Check the totals, then run payroll."),
      !errors.length);
  } catch (e) { outErr("payroll-out", e); }
});
async function runPayroll(entries) {
  const built = [];
  for (const e of entries) built.push({ ...e, ...(await payOp(e.name, e.amt, e.asset, 604800)) });
  const res = await buildAndSubmit(built.flatMap((b) => b.ops));
  const batch = {
    id: "batch-" + Date.now(), at: Date.now(), hash: res.hash,
    employer: store.me?.username,
    entries: built.map((b) => ({ name: b.name, amt: b.amt, asset: b.asset,
      link: b.link || null, converted: !!b.converted })),
  };
  const batches = lsArray("starflow-payroll-batches");
  batches.unshift({ ...batch, entries: batch.entries
    .map((e) => ({ ...e, link: null })) });
  lsSet("starflow-payroll-batches", batches.slice(0, 30));
  // Claim links (secrets) stay in this browser only, never synced.
  const links = lsGet("starflow-payroll-links", {});
  for (const e of batch.entries) if (e.link) links[batch.id + ":" + e.name] = e.link;
  localStorage.setItem("starflow-payroll-links", JSON.stringify(links));
  return batch;
}
function payrollSummaryHtml(batch) {
  const totals = {};
  for (const e of batch.entries) totals[e.asset] = (totals[e.asset] || 0) + Number(e.amt);
  const totalText = Object.entries(totals)
    .map(([c, a]) => `${fmt(a)} ${c}`).join(" + ");
  return `Payroll done: ${batch.entries.length} people, ${totalText}, one transaction, fee sponsored. ` +
    `<a href="${explorerTx(batch.hash)}" target="_blank">View transaction</a>` +
    batch.entries.filter((b) => b.link).map((b) =>
      `<br>Claim link for @${esc(b.name)}:` + linkBox(b.link, "Scan to claim")).join("");
}
function payrollError(entries) {
  if (!entries.length) return "Add at least one person.";
  if (entries.length > 40) return "At most 40 people per payroll transaction.";
  for (const e of entries) {
    if (!validUsername(e.name)) return `@${esc(e.name || "?")} is not a valid username.`;
    if (isSelf(e.name)) return "You cannot put yourself on payroll.";
    if (!validAmount(e.amt)) return `Invalid amount for @${esc(e.name)}.`;
    if (!["XLM", "FLOW", "USDC"].includes(e.asset)) return `Unknown asset for @${esc(e.name)} — XLM, FLOW or USDC.`;
  }
  const names = entries.map((e) => e.name);
  if (new Set(names).size !== names.length) return "Duplicate username in the list.";
  return null;
}
$("payroll-send").addEventListener("click", async (ev) => {
  const entries = parsePayroll($("payroll-list").value);
  const perr = payrollError(entries);
  if (perr) return out("payroll-out", perr, false);
  ev.target.disabled = true;
  try {
    const batch = await runPayroll(entries);
    out("payroll-out", payrollSummaryHtml(batch));
    renderPayrollExtras();
    await refreshBalance();
  } catch (e) { outErr("payroll-out", e); } finally { ev.target.disabled = false; }
});

function slipText(batch, e) {
  return [
    "STARFLOW PAYSLIP (Stellar testnet demo)",
    "--------------------------------------",
    `Employee : @${e.name}`,
    `Employer : @${batch.employer || "?"}`,
    `Amount   : ${fmt(e.amt)} ${e.asset}${e.converted ? " (converted from XLM by path payment)" : ""}`,
    `Date     : ${fmtDate(batch.at)}`,
    `Batch    : ${batch.id}`,
    `Tx       : ${batch.hash}`,
    `Explorer : ${explorerTx(batch.hash)}`,
    (e.link || lsGet("starflow-payroll-links", {})[batch.id + ":" + e.name])
      ? `Claim    : ${e.link || lsGet("starflow-payroll-links", {})[batch.id + ":" + e.name]}`
      : "Delivery : direct to registered account",
  ].join("\n");
}
function renderPayrollExtras() {
  const batches = lsArray("starflow-payroll-batches");
  const latest = batches[0];
  $("slip-list").innerHTML = latest
    ? (latest.entries || []).map((e, i) => `<div class="slip">
        <h4 style="margin:0">Payslip — @${esc(e.name)}</h4>
        <pre>${esc(slipText(latest, e))}</pre>
        <button class="btn ghost small" type="button" data-slip="${i}">Download payslip (.txt)</button>
      </div>`).join("")
    : `<div class="empty">No payroll run yet. Run one above and payslips appear here.</div>`;
  $("slip-list").querySelectorAll("[data-slip]").forEach((b) =>
    b.addEventListener("click", () => {
      const e = latest.entries[Number(b.dataset.slip)];
      const blob = new Blob([slipText(latest, e)], { type: "text/plain" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `payslip-${e.name}-${latest.id}.txt`;
      a.click();
      URL.revokeObjectURL(a.href);
    }));

  const scheds = lsArray("starflow-payroll-schedules");
  $("payroll-sched-list").innerHTML = scheds.length
    ? scheds.map((s) => `<div class="card">
        <h4>${esc(s.name)}</h4>
        <p>${(s.entries || []).length} people · every ${everyLabel(s.everyMs)} · next due ${fmtDate(s.nextDue)}
           ${s.nextDue <= Date.now() ? '<span class="pill warn">due now</span>' : ""}
           ${s.lastHash ? `<br>Last run <a href="${explorerTx(s.lastHash)}" target="_blank">tx</a>` : ""}</p>
        <div class="row-btns">
          <button class="btn small" type="button" data-psched-run="${esc(s.id)}">Run now</button>
          <button class="btn ghost small" type="button" data-psched-del="${esc(s.id)}">Cancel</button>
        </div></div>`).join("")
    : `<div class="empty">No scheduled payroll yet.</div>`;
  $("payroll-sched-list").querySelectorAll("[data-psched-run]").forEach((b) =>
    b.addEventListener("click", () => runPayrollSchedule(b.dataset.pschedRun)));
  $("payroll-sched-list").querySelectorAll("[data-psched-del]").forEach((b) =>
    b.addEventListener("click", () => {
      lsSet("starflow-payroll-schedules",
        lsArray("starflow-payroll-schedules").filter((s) => s.id !== b.dataset.pschedDel));
      renderPayrollExtras();
    }));

  $("payroll-batch-list").innerHTML = batches.length
    ? `<ul class="history">${batches.map((b) => `<li>
        <span>${fmtDate(b.at)} · ${(b.entries || []).length} people
          <span class="muted">(${(b.entries || []).map((e) => `@${esc(e.name)} ${fmt(e.amt)} ${e.asset}`).join(", ")})</span></span>
        <span><a href="${explorerTx(b.hash)}" target="_blank">tx</a></span></li>`).join("")}</ul>`
    : `<div class="empty">No batches yet.</div>`;
}
async function runPayrollSchedule(id) {
  if (inFlight.has("psched:" + id)) return;
  inFlight.add("psched:" + id);
  try { return await runPayrollScheduleInner(id); }
  finally { inFlight.delete("psched:" + id); }
}
async function runPayrollScheduleInner(id) {
  const scheds = lsArray("starflow-payroll-schedules");
  const s = scheds.find((x) => x.id === id);
  if (!s) return;
  const perr = payrollError(s.entries || []);
  if (perr || !(s.everyMs > 0)) return out("payroll-sched-out", perr || "That schedule is damaged.", false);
  try {
    const batch = await runPayroll(s.entries);
    s.lastRun = Date.now(); s.lastHash = batch.hash;
    s.nextDue = Date.now() + s.everyMs;
    lsSet("starflow-payroll-schedules", scheds);
    out("payroll-sched-out",
      `Scheduled payroll “${esc(s.name)}” ran. ` + payrollSummaryHtml(batch));
    renderPayrollExtras();
    await refreshBalance();
  } catch (e) {
    s.retryAfter = Date.now() + 5 * 60_000;
    lsSet("starflow-payroll-schedules", scheds);
    outErr("payroll-sched-out", e);
  }
}
$("payroll-sched-create").addEventListener("click", () => {
  const entries = parsePayroll($("payroll-list").value);
  const name = $("payroll-sched-name").value.trim() || "Payroll";
  const everyMs = Number($("payroll-sched-every").value);
  const perr = payrollError(entries);
  if (perr) return out("payroll-sched-out", perr, false);
  const scheds = lsArray("starflow-payroll-schedules");
  scheds.unshift({ id: "psched-" + Date.now(), name, entries, everyMs,
    nextDue: Date.now() + everyMs });
  lsSet("starflow-payroll-schedules", scheds);
  out("payroll-sched-out",
    `Saved “${esc(name)}”: ${entries.length} people every ${everyLabel(everyMs)}, ` +
    `first due ${fmtDate(Date.now() + everyMs)}. Due batches run when this dashboard opens.`);
  renderPayrollExtras();
});
async function runDuePayroll() {
  for (const s of lsArray("starflow-payroll-schedules")
      .filter((x) => x.nextDue <= Date.now() && !(x.retryAfter > Date.now())))
    await runPayrollSchedule(s.id);
}

// ---- Escrow (v1 simple) via Soroban ----
$("escrow-create").addEventListener("click", async (ev) => {
  const to = normUser($("escrow-to").value);
  const amount = $("escrow-amount").value;
  const days = Number($("escrow-days").value);
  if (!validUsername(to) || isSelf(to)) return out("escrow-out", "Enter the freelancer's valid username (not your own).", false);
  if (!validAmount(amount)) return out("escrow-out", "Enter a valid amount.", false);
  if (!Number.isInteger(days) || days < 1 || days > 365) return out("escrow-out", "Refund window must be 1–365 days.", false);
  ev.target.disabled = true;
  try {
    const beneficiary = await resolveUsername(to);
    if (!beneficiary) {
      return out("escrow-out", `@${to} is not registered yet — escrow pays an account, so they need a username first.`, false);
    }
    const kp = myKeypair();
    const deadline = Math.floor(Date.now() / 1000) + days * 86400;
    const { hash, value } = await invokeContract(CONFIG.escrowContract, "create", [
      StellarSdk.nativeToScVal(kp.publicKey(), { type: "address" }),
      StellarSdk.nativeToScVal(beneficiary, { type: "address" }),
      StellarSdk.nativeToScVal(NATIVE_SAC, { type: "address" }),
      StellarSdk.nativeToScVal(toStroops(amount), { type: "i128" }),
      StellarSdk.nativeToScVal(BigInt(deadline), { type: "u64" }),
    ]);
    const id = StellarSdk.scValToNative(value);
    $("escrow-id").value = id;
    out("escrow-out", `Escrow #${id} locked: ${fmt(amount)} XLM for @${to}, refund unlocks in ${days} days. ` +
      `<a href="${explorerTx(hash)}" target="_blank">View transaction</a>`);
    await refreshBalance();
  } catch (e) { outErr("escrow-out", e); } finally { ev.target.disabled = false; }
});

for (const [btnId, fn, verb] of [["escrow-release", "release", "Released"], ["escrow-refund", "refund", "Refunded"]]) {
  $(btnId).addEventListener("click", async (ev) => {
    const id = $("escrow-id").value;
    if (!/^\d+$/.test(id)) return out("escrow-action-out", "Enter a valid escrow ID (0 or more).", false);
    ev.target.disabled = true;
    try {
      const { hash } = await invokeContract(CONFIG.escrowContract, fn,
        [StellarSdk.nativeToScVal(BigInt(id), { type: "u64" })]);
      out("escrow-action-out", `${verb} escrow #${id}. <a href="${explorerTx(hash)}" target="_blank">View transaction</a>`);
      await refreshBalance();
    } catch (e) { outErr("escrow-action-out", e); } finally { ev.target.disabled = false; }
  });
}

// ---- Milestone escrow v2: staged releases, dispute, arbiter ----
function msContract() {
  if (!CONFIG.escrowV2Contract)
    throw new Error("Escrow-v2 contract not configured (deploy it and restart the server).");
  return CONFIG.escrowV2Contract;
}
const stroops = (xlm) => toStroops(xlm);
const fromStroops = (v) => Number(v) / 1e7;
function deadlineNote(deadlineSec) {
  const ms = deadlineSec * 1000 - Date.now();
  const days = Math.ceil(ms / 86400000);
  if (ms <= 0) return `<span class="pill bad">deadline passed ${fmtDate(deadlineSec * 1000)} — refund unlocked</span>`;
  if (days <= 2) return `<span class="pill warn">deadline reminder: ${days} day(s) left (${fmtDate(deadlineSec * 1000)})</span>`;
  return `<span class="pill info">deadline ${fmtDate(deadlineSec * 1000)} (${days} days left)</span>`;
}
async function msGet(id) {
  const sim = await simulateCall(msContract(), "get",
    [StellarSdk.nativeToScVal(BigInt(id), { type: "u64" })]);
  return StellarSdk.scValToNative(sim.result.retval);
}
function msStatusText(id, e) {
  const status = Array.isArray(e.status) ? e.status[0] : e.status;
  const milestones = e.milestones.map(fromStroops);
  const done = Number(e.released_count);
  return `Milestone escrow #${id}: <b>${esc(status)}</b> · ` +
    `${done}/${milestones.length} milestones released ` +
    `(${milestones.map((m, i) => `${i < done ? "✓" : "○"} ${fmt(m)}`).join(" · ")} XLM) · ` +
    `released ${fmt(fromStroops(e.released_total))} of ${fmt(fromStroops(e.total))} XLM` +
    `<div class="ms-progress" role="progressbar" aria-valuenow="${done}" aria-valuemax="${milestones.length}">` +
    `<i style="width:${milestones.length ? Math.round(done / milestones.length * 100) : 0}%"></i></div>` +
    deadlineNote(Number(e.deadline));
}
function rememberEscrow(rec) {
  const list = lsArray("starflow-ms-escrows");
  const i = list.findIndex((x) => String(x.id) === String(rec.id));
  if (i >= 0) list[i] = { ...list[i], ...rec }; else list.unshift(rec);
  lsSet("starflow-ms-escrows", list.slice(0, 20));
  renderMsList();
}
function renderMsList() {
  const list = lsArray("starflow-ms-escrows");
  $("ms-list").innerHTML = list.length
    ? list.map((r) => `<div class="card">
        <h4>Milestone escrow #${esc(r.id)} → @${esc(r.to)}</h4>
        <p>${(r.milestones || []).map((m) => fmt(m)).join(" + ")} XLM · arbiter @${esc(r.arbiter)}<br>
           ${deadlineNote(r.deadline)}</p>
        <div class="row-btns">
          <button class="btn ghost small" type="button" data-ms-open="${esc(r.id)}">Open</button>
        </div></div>`).join("")
    : `<div class="empty">No milestone escrows yet.</div>`;
  $("ms-list").querySelectorAll("[data-ms-open]").forEach((b) =>
    b.addEventListener("click", () => {
      $("ms-id").value = b.dataset.msOpen;
      $("ms-load").click();
    }));
}
$("ms-create").addEventListener("click", async (ev) => {
  const to = normUser($("ms-to").value);
  const arbiterName = normUser($("ms-arbiter").value);
  const milestones = $("ms-amounts").value.split(",").map((s) => s.trim());
  const days = Number($("ms-days").value);
  if (!validUsername(to) || isSelf(to)) return out("ms-out", "Enter the freelancer's valid username (not your own).", false);
  if (!validUsername(arbiterName) || isSelf(arbiterName) || arbiterName === to)
    return out("ms-out", "The arbiter must be a third person — not you, not the freelancer.", false);
  if (!milestones.length || milestones.length > 12 || milestones.some((m) => !validAmount(m)))
    return out("ms-out", "Milestones: 1–12 valid amounts like: 20, 30, 50", false);
  if (!Number.isInteger(days) || days < 1 || days > 365)
    return out("ms-out", "Refund window must be 1–365 days.", false);
  const milestoneNums = milestones.map(Number);
  ev.target.disabled = true;
  try {
    const beneficiary = await resolveUsername(to);
    if (!beneficiary) throw new Error(`@${to} is not registered yet.`);
    const arbiter = await resolveUsername(arbiterName);
    if (!arbiter) throw new Error(`Arbiter @${arbiterName} is not registered yet.`);
    const kp = myKeypair();
    const deadline = Math.floor(Date.now() / 1000) + days * 86400;
    const { hash, value } = await invokeContract(msContract(), "create_milestones", [
      StellarSdk.nativeToScVal(kp.publicKey(), { type: "address" }),
      StellarSdk.nativeToScVal(beneficiary, { type: "address" }),
      StellarSdk.nativeToScVal(arbiter, { type: "address" }),
      StellarSdk.nativeToScVal(NATIVE_SAC, { type: "address" }),
      StellarSdk.xdr.ScVal.scvVec(milestoneNums.map((m) => StellarSdk.nativeToScVal(stroops(m), { type: "i128" }))),
      StellarSdk.nativeToScVal(BigInt(deadline), { type: "u64" }),
    ]);
    const id = StellarSdk.scValToNative(value);
    $("ms-id").value = id;
    const total = milestoneNums.reduce((s, m) => s + m, 0);
    rememberEscrow({ id: String(id), to, arbiter: arbiterName, milestones: milestoneNums, deadline });
    out("ms-out",
      `Milestone escrow #${id} locked: ${milestoneNums.map(fmt).join(" + ")} = ${fmt(total)} XLM for @${to}, ` +
      `arbiter @${arbiterName}. ${deadlineNote(deadline)} ` +
      `<a href="${explorerTx(hash)}" target="_blank">View transaction</a>`);
    await refreshBalance();
  } catch (e) { outErr("ms-out", e); } finally { ev.target.disabled = false; }
});

async function msAction(fn, args, describe) {
  const btns = ["ms-release","ms-dispute","ms-resolve-ben","ms-resolve-dep","ms-refund","ms-load"]
    .map($).filter(Boolean);
  if (btns.some((b) => b.disabled)) return;
  btns.forEach((b) => b.disabled = true);
  try { return await msActionInner(fn, args, describe); }
  finally { btns.forEach((b) => b.disabled = false); }
}
async function msActionInner(fn, args, describe) {
  const id = $("ms-id").value;
  if (!/^\d+$/.test(id)) return out("ms-action-out", "Enter a valid milestone escrow ID (0 or more).", false);
  try {
    const { hash } = await invokeContract(msContract(), fn, [
      StellarSdk.nativeToScVal(BigInt(id), { type: "u64" }), ...args,
    ]);
    const state = await msGet(id);
    out("ms-action-out",
      `${describe(id)} <a href="${explorerTx(hash)}" target="_blank">View transaction</a><br>` +
      msStatusText(id, state));
    await refreshBalance();
  } catch (e) { outErr("ms-action-out", e); }
}
$("ms-load").addEventListener("click", async () => {
  const id = $("ms-id").value;
  if (!/^\d+$/.test(id)) return out("ms-action-out", "Enter a valid milestone escrow ID (0 or more).", false);
  try {
    const e = await msGet(id);
    const [dep, ben, arb] = await Promise.all([
      usernameOf(e.depositor), usernameOf(e.beneficiary), usernameOf(e.arbiter)]);
    out("ms-action-out",
      msStatusText(id, e) +
      `<br><span class="muted">depositor ${esc(dep)} · freelancer ${esc(ben)} · arbiter ${esc(arb)}</span>`);
  } catch (err) { outErr("ms-action-out", err); }
});
$("ms-release").addEventListener("click", () =>
  msAction("release_milestone", [], (id) => `Released next milestone of escrow #${id}.`));
$("ms-dispute").addEventListener("click", () =>
  msAction("dispute",
    [StellarSdk.nativeToScVal(myKeypair().publicKey(), { type: "address" })],
    (id) => `Dispute raised on escrow #${id} — releases are frozen until the arbiter decides.`));
$("ms-resolve-ben").addEventListener("click", () =>
  msAction("resolve_dispute", [StellarSdk.nativeToScVal(true)],
    (id) => `Arbiter decision on #${id}: remaining funds paid to the freelancer.`));
$("ms-resolve-dep").addEventListener("click", () =>
  msAction("resolve_dispute", [StellarSdk.nativeToScVal(false)],
    (id) => `Arbiter decision on #${id}: remaining funds refunded to the depositor.`));
$("ms-refund").addEventListener("click", () =>
  msAction("refund", [], (id) => `Refunded still-locked funds of escrow #${id}.`));

// ---- Creator: tips, tiers, subscriptions, split payout, analytics ----
$("tip-send").addEventListener("click", async (ev) => {
  const to = normUser($("tip-to").value);
  const amount = $("tip-amount").value;
  const destCode = $("tip-asset").value;
  if (!validUsername(to) || isSelf(to)) return out("tip-out", "Enter the creator's valid username (not your own).", false);
  if (!validAmount(amount)) return out("tip-out", "Enter a valid amount.", false);
  ev.target.disabled = true;
  try {
    if (!navigator.onLine) throw new Error(
      "You are offline. Reconnect before signing — nothing was sent.");
    const signerPub = store.me?.publicKey;
    const okTip = await reviewTransaction({
      title: `Tip @${to} in ${destCode}?`,
      rows: [["Creator", "@" + to], ["You send", fmt(amount) + " XLM"],
        ["Creator receives", destCode + " via path payment"],
        ["Network", "Stellar testnet (demo funds)"]],
      note: "Starflow quotes the testnet order book and protects the " +
        "creator with a 1% minimum-received floor.",
      confirmLabel: "Confirm tip",
    });
    if (!okTip) { ev.target.disabled = false;
      return out("tip-out", "Cancelled — nothing was sent."); }
    if (!reviewStillValid(signerPub)) { ev.target.disabled = false;
      return out("tip-out",
        "Account or connection changed while reviewing — nothing was sent. Review again.", false); }
    const dest = await resolveUsername(to);
    if (!dest) return out("tip-out", `@${to} is not registered yet.`, false);
    const destAsset = ASSETS[destCode] || StellarSdk.Asset.native();
    const paths = await horizon.strictSendPaths(
      StellarSdk.Asset.native(), amount, [destAsset]).call();
    if (!paths.records.length) {
      return out("tip-out", `No ${destCode} liquidity path on testnet right now.`, false);
    }
    const best = paths.records[0];
    const path = (best.path || []).map((a) =>
      a.asset_type === "native" ? StellarSdk.Asset.native()
        : new StellarSdk.Asset(a.asset_code, a.asset_issuer));
    const destMin = (Math.floor(Number(best.destination_amount) * 0.99 * 1e7) / 1e7).toFixed(7);
    if (Number(destMin) <= 0) return out("tip-out", "That tip is too small to convert — try a larger amount.", false);
    const res = await buildAndSubmit([StellarSdk.Operation.pathPaymentStrictSend({
      sendAsset: StellarSdk.Asset.native(), sendAmount: String(amount),
      destination: dest, destAsset, destMin, path,
    })]);
    out("tip-out",
      `Tipped @${to}: paid ${fmt(amount)} XLM, creator receives ≈${fmt(best.destination_amount)} ${destCode} ` +
      `via path payment. <a href="${explorerTx(res.hash)}" target="_blank">View transaction</a>`);
    await refreshBalance();
  } catch (e) { outErr("tip-out", e); } finally { ev.target.disabled = false; }
});

function renderTiers() {
  const tiers = lsArray("starflow-tiers")
    .filter((t) => !store.me || (t.creator || "").toLowerCase() === store.me.username.toLowerCase());
  $("tier-list").innerHTML = tiers.length
    ? tiers.map((t) => {
        const link = `${location.origin}${location.pathname}` +
          `#subscribe=${t.creator}&tier=${encodeURIComponent(t.name)}&price=${t.price}`;
        return `<div class="card"><h4>${esc(t.name)} — ${fmt(t.price)} XLM/period</h4>
          <p>${esc(t.perks || "Supporter tier")} · by @${esc(t.creator)}</p>
          ${linkBox(link, "Scan to subscribe")}</div>`;
      }).join("")
    : `<div class="empty">No tiers yet. Create one above and share its subscribe link.</div>`;
}
$("tier-create").addEventListener("click", () => {
  if (!store.me) return out("tier-out", "Create your account first.", false);
  const name = $("tier-name").value.trim();
  const price = $("tier-price").value;
  const perks = $("tier-perks").value.trim();
  if (!name || name.length > 40) return out("tier-out", "Tier name must be 1–40 characters.", false);
  if (!validAmount(price)) return out("tier-out", "Enter a valid tier price.", false);
  if (lsArray("starflow-tiers").some((t) => t.creator === store.me.username &&
      t.name.toLowerCase() === name.toLowerCase()))
    return out("tier-out", "You already have a tier with that name.", false);
  const tiers = lsArray("starflow-tiers");
  tiers.unshift({ id: "tier-" + Date.now(), creator: store.me.username, name, price, perks });
  lsSet("starflow-tiers", tiers);
  const link = `${location.origin}${location.pathname}` +
    `#subscribe=${store.me.username}&tier=${encodeURIComponent(name)}&price=${price}`;
  out("tier-out",
    `Tier “${esc(name)}” is live at ${fmt(price)} XLM/period. Share the subscribe link:` +
    linkBox(link, "Scan to subscribe"));
  renderTiers();
});

function renderSubs() {
  const subs = lsArray("starflow-subscriptions");
  $("sub-list").innerHTML = subs.length
    ? subs.map((s) => `<div class="card">
        <h4>@${esc(s.to)} · ${esc(s.tier)}</h4>
        <p>${fmt(s.price)} XLM every ${everyLabel(s.everyMs)} · next renewal ${fmtDate(s.nextDue)}
           ${s.nextDue <= Date.now() ? '<span class="pill warn">due now</span>' : ""}
           <br>${s.periods} period(s) paid${s.lastHash ? ` · <a href="${explorerTx(s.lastHash)}" target="_blank">last tx</a>` : ""}</p>
        <div class="row-btns">
          <button class="btn small" type="button" data-sub-run="${esc(s.id)}">Renew now</button>
          <button class="btn ghost small" type="button" data-sub-del="${esc(s.id)}">Cancel subscription</button>
        </div></div>`).join("")
    : `<div class="empty">No subscriptions yet. Subscribe to a creator above.</div>`;
  $("sub-list").querySelectorAll("[data-sub-run]").forEach((b) =>
    b.addEventListener("click", () => renewSub(b.dataset.subRun)));
  $("sub-list").querySelectorAll("[data-sub-del]").forEach((b) =>
    b.addEventListener("click", () => {
      lsSet("starflow-subscriptions",
        lsArray("starflow-subscriptions").filter((s) => s.id !== b.dataset.subDel));
      renderSubs();
    }));
}
async function paySubscriptionPeriod(s) {
  const dest = await resolveUsername(s.to);
  if (!dest) throw new Error(`@${s.to} is not registered yet.`);
  const res = await buildAndSubmit([StellarSdk.Operation.payment({
    destination: dest, asset: StellarSdk.Asset.native(), amount: String(s.price),
  })]);
  return res.hash;
}
async function renewSub(id) {
  if (inFlight.has("sub:" + id)) return;
  inFlight.add("sub:" + id);
  try { return await renewSubInner(id); }
  finally { inFlight.delete("sub:" + id); }
}
async function renewSubInner(id) {
  const subs = lsArray("starflow-subscriptions");
  const s = subs.find((x) => x.id === id);
  if (!s) return;
  if (!validUsername(s.to) || isSelf(s.to) || !validAmount(s.price) || !(s.everyMs > 0))
    return out("sub-out", "That subscription is damaged — cancel it and subscribe again.", false);
  try {
    s.lastHash = await paySubscriptionPeriod(s);
    s.periods += 1;
    s.nextDue = Date.now() + s.everyMs;
    lsSet("starflow-subscriptions", subs);
    out("sub-out",
      `Renewed @${s.to} (${esc(s.tier)}): ${fmt(s.price)} XLM paid. ` +
      `<a href="${explorerTx(s.lastHash)}" target="_blank">View transaction</a>`);
    renderSubs();
    await refreshBalance();
  } catch (e) {
    s.retryAfter = Date.now() + 5 * 60_000;
    lsSet("starflow-subscriptions", subs);
    outErr("sub-out", e);
  }
}
$("sub-create").addEventListener("click", async (ev) => {
  const to = normUser($("sub-to").value);
  const tier = $("sub-tier").value.trim() || "Supporter";
  const price = $("sub-price").value;
  const everyMs = Number($("sub-every").value);
  if (!validUsername(to) || isSelf(to)) return out("sub-out", "Enter the creator's valid username (not your own).", false);
  if (!validAmount(price)) return out("sub-out", "Enter a valid tier price.", false);
  if (lsArray("starflow-subscriptions").some((x) => x.to === to &&
      x.tier.toLowerCase() === tier.toLowerCase()))
    return out("sub-out", "You already subscribe to that tier.", false);
  ev.target.disabled = true;
  try {
    const s = { id: "sub-" + Date.now(), to, tier, price, everyMs,
      periods: 0, nextDue: Date.now() + everyMs, lastHash: null };
    s.lastHash = await paySubscriptionPeriod(s);
    s.periods = 1;
    const subs = lsArray("starflow-subscriptions");
    subs.unshift(s);
    lsSet("starflow-subscriptions", subs);
    out("sub-out",
      `Subscribed to @${to} (${esc(tier)}): first period ${fmt(price)} XLM paid, ` +
      `renews every ${everyLabel(everyMs)} from this dashboard. ` +
      `<a href="${explorerTx(s.lastHash)}" target="_blank">View transaction</a>`);
    renderSubs();
    await refreshBalance();
  } catch (e) { outErr("sub-out", e); } finally { ev.target.disabled = false; }
});
async function runDueSubs() {
  for (const s of lsArray("starflow-subscriptions")
      .filter((x) => x.nextDue <= Date.now() && !(x.retryAfter > Date.now())))
    await renewSub(s.id);
}

// Split payout: share of incoming tips to a collaborator, same asset.
function splitConfig() { return lsGet("starflow-split", null); }
$("split-save").addEventListener("click", () => {
  const to = normUser($("split-to").value);
  const pct = Number($("split-pct").value);
  if (!validUsername(to) || isSelf(to))
    return out("split-out", "Enter your collaborator's valid username (not your own).", false);
  if (!(pct > 0 && pct < 100))
    return out("split-out", "Share must be between 1–99%.", false);
  lsSet("starflow-split", { to, pct });
  out("split-out", `Split saved on-chain: ${pct}% of incoming tips go to @${to}, automatically.`);
  setTimeout(() => autoSplitCheck(true), 800);
});
async function runSplitPayout() {
  const cfg = splitConfig();
  if (!cfg) throw new Error("Save a split first (collaborator + share).");
  if (!validUsername(cfg.to) || isSelf(cfg.to) || !(cfg.pct > 0 && cfg.pct < 100))
    throw new Error("Saved split is damaged — save it again.");
  if (!store.me) throw new Error("Create your account first.");
  const dest = await resolveUsername(cfg.to);
  if (!dest) throw new Error(`@${cfg.to} is not registered yet.`);
  const processed = new Set(lsArray("starflow-split-processed"));
  const page = await horizon.payments().forAccount(store.me.publicKey)
    .order("desc").limit(50).call();
  const ops = [], shares = [];
  for (const r of page.records) {
    const incoming = (r.type === "payment" || r.type.startsWith("path_payment")) &&
      r.to === store.me.publicKey && r.from !== CONFIG.sponsor &&
      r.from !== store.me.publicKey;
    if (!incoming || processed.has(r.id)) continue;
    // A collaborator's genuine tip still splits; only our own split
    // payouts (memo-tagged) are skipped, or they'd loop forever.
    if (r.from === dest) {
      try {
        const tx = await horizon.transactions().transaction(r.transaction_hash).call();
        if ((tx.memo || "").startsWith("Starflow split")) { processed.add(r.id); continue; }
      } catch { /* memo unknown: fall through and split */ }
    }
    const amt = Number(r.amount || r.destination_amount);
    const code = knownAssetCode(r.asset_code || r.destination_asset_code,
      r.asset_issuer || r.destination_asset_issuer);
    if (!code) { processed.add(r.id); continue; }
    const share = Math.floor(amt * cfg.pct * 1e5) / 1e7;
    if (share < 0.01) { processed.add(r.id); continue; }
    const asset = ASSETS[code] || StellarSdk.Asset.native();
    ops.push(StellarSdk.Operation.payment({
      destination: dest, asset, amount: share.toFixed(7),
    }));
    shares.push({ share, code, from: r.from });
    processed.add(r.id);
  }
  if (!ops.length) {
    lsSet("starflow-split-processed", [...processed].slice(-200));
    return { hash: null, shares: [] };
  }
  // Mark processed only after the payout lands, or a failed submit
  // would silently swallow those tips forever.
  const res = await buildAndSubmit(ops, myKeypair(), "Starflow split");
  lsSet("starflow-split-processed", [...processed].slice(-200));
  return { hash: res.hash, shares };
}
$("split-run").addEventListener("click", async (ev) => {
  if (splitBusy) return out("split-out", "A split check is already running…", false);
  splitBusy = true;
  ev.target.disabled = true;
  try {
    const { hash, shares } = await runSplitPayout();
    const cfg = splitConfig();
    out("split-out", hash
      ? `Split payout sent to @${cfg.to}: ` +
        shares.map((s) => `${fmt(s.share)} ${s.code}`).join(" + ") +
        ` (${cfg.pct}% of ${shares.length} incoming payment(s)). ` +
        `<a href="${explorerTx(hash)}" target="_blank">View transaction</a>`
      : "No new incoming tips to split since the last payout.");
    await refreshBalance();
  } catch (e) { outErr("split-out", e); } finally { ev.target.disabled = false; splitBusy = false; }
});
$("split-schedule").addEventListener("click", () => {
  if (!splitConfig()) return out("split-out", "Save a split first, then schedule it.", false);
  lsSet("starflow-split-schedule",
    { everyMs: 604800000, nextDue: Date.now() + 604800000 });
  out("split-out",
    `Weekly split payout scheduled; first due ${fmtDate(Date.now() + 604800000)}. ` +
    `Due payouts run when this dashboard opens.`);
});
// Automatic split: watch for new incoming payments and split them without
// a button press — on sign-in, every 30s while the dashboard is open, and
// right after a split is saved. Processed payment IDs live on-chain in
// the profile contract, so two browsers never split the same tip twice.
let splitBusy = false;
async function autoSplitCheck(announce = false, attempt = 0) {
  if (splitBusy || !store.me || !splitConfig()) return;
  splitBusy = true;
  try {
    const { hash, shares } = await runSplitPayout();
    if (hash) {
      const cfg = splitConfig();
      out("split-out",
        `Automatic split payout sent to @${cfg.to}: ` +
        shares.map((s) => `${fmt(s.share)} ${s.code}`).join(" + ") +
        ` (${cfg.pct}% of ${shares.length} new incoming payment(s)). ` +
        `<a href="${explorerTx(hash)}" target="_blank">View transaction</a>`);
      await refreshBalance();
    } else if (announce) {
      out("split-out", "Split is armed — new incoming tips will be split automatically.");
    }
  } catch (e) {
    if (announce) {
      if (attempt < 3) {
        out("split-out", "Split check hit a snag (" + errText(e) + ") — retrying automatically…");
        setTimeout(() => autoSplitCheck(true, attempt + 1), 6000 * (attempt + 1));
      } else {
        out("split-out", "Split check keeps failing (" + errText(e) +
          "). Fix the cause, then run it manually.", false);
      }
    }
  } finally { splitBusy = false; }
}
// (split checks ride the unified scheduler below)
async function runDueSplit() {
  const sched = lsGet("starflow-split-schedule", null);
  if (!sched || sched.nextDue > Date.now() || !splitConfig()) return;
  try {
    await runSplitPayout();
    sched.nextDue = Date.now() + sched.everyMs;
    lsSet("starflow-split-schedule", sched);
  } catch { /* leave due; user can run manually */ }
}

async function loadCreatorAnalytics() {
  skeleton("creator-analytics", 3);
  if (!store.me) return out("tip-out", "Create your account first.", false);
  const pub = store.me.publicKey;
  try {
    const page = await horizon.payments().forAccount(store.me.publicKey)
      .order("desc").limit(50).call();
    let tipCount = 0, xlmIn = 0, flowIn = 0, usdcIn = 0;
    const supporters = new Set();
    for (const r of page.records) {
      const incoming = (r.type === "payment" || r.type.startsWith("path_payment")) &&
        r.to === store.me.publicKey && r.from !== CONFIG.sponsor &&
        r.from !== store.me.publicKey;
      if (!incoming) continue;
      tipCount++;
      supporters.add(r.from);
      const amt = Number(r.amount || r.destination_amount);
      const code = knownAssetCode(r.asset_code || r.destination_asset_code,
        r.asset_issuer || r.destination_asset_issuer);
      if (!code) continue;
      if (code === "FLOW") flowIn += amt;
      else if (code === "USDC") usdcIn += amt;
      else xlmIn += amt;
    }
    const myTiers = lsArray("starflow-tiers")
      .filter((t) => (t.creator || "").toLowerCase() === store.me.username.toLowerCase());
    const subsOut = lsArray("starflow-subscriptions");
    if (store.me?.publicKey !== pub) return;
    $("creator-analytics").innerHTML = `
      <div class="stat-grid">
        <div class="stat"><div class="v">${tipCount}</div><div class="k">incoming payments (latest 50)</div></div>
        <div class="stat"><div class="v">${fmt(xlmIn)}</div><div class="k">XLM received</div></div>
        <div class="stat"><div class="v">${fmt(flowIn)}</div><div class="k">FLOW received</div></div>
        <div class="stat"><div class="v">${fmt(usdcIn)}</div><div class="k">USDC received</div></div>
        <div class="stat"><div class="v">${supporters.size}</div><div class="k">distinct supporters</div></div>
        <div class="stat"><div class="v">${myTiers.length}</div><div class="k">tiers offered</div></div>
        <div class="stat"><div class="v">${subsOut.length}</div><div class="k">subscriptions you pay</div></div>
      </div>
      <p class="sub">Read live from Horizon for @${esc(store.me.username)}; sponsor seeding is excluded.</p>`;
  } catch (e) { outErr("tip-out", e); }
}
$("creator-analytics-load").addEventListener("click", loadCreatorAnalytics);

// ---- Reputation + analytics: computed from on-chain data only ----
// Classification of Horizon operations (latest 200): a transaction paying
// 2+ people is payroll; path payments are creator tips; single payments
// and claim links are pay; escrows are counted by reading both escrow
// contracts directly. No browser-local log is involved, so the score is
// identical in any browser and anyone can recompute it.
async function fetchOperations(limit = 200, pub = store.me.publicKey) {
  const page = await retryRead(() => horizon.operations().forAccount(pub)
    .order("desc").limit(limit).call());
  return page.records;
}
async function escrowStats(me = store.me.publicKey) {
  let involved = 0, completed = 0;
  for (const cid of [CONFIG.escrowContract, CONFIG.escrowV2Contract]) {
    if (!cid) continue;
    try {
      const sim = await simulateCall(cid, "count", []);
      const total = Number(StellarSdk.scValToNative(sim.result.retval));
      const ids = Array.from({ length: Math.min(total, 12) },
        (_, i) => total - 1 - i);
      const found = await Promise.all(ids.map(async (id) => {
        try {
          const g = await simulateCall(cid, "get",
            [StellarSdk.nativeToScVal(BigInt(id), { type: "u64" })]);
          return StellarSdk.scValToNative(g.result.retval);
        } catch { return null; }
      }));
      for (const e of found) {
        if (e && (e.depositor === me || e.beneficiary === me)) {
          involved++;
          const status = Array.isArray(e.status) ? e.status[0] : e.status;
          if (status && status !== "Active" && status !== "Disputed") completed++;
        }
      }
    } catch { /* contract unreachable: count what we have */ }
  }
  return { involved, completed };
}
async function renderReputation(pub, username, guardOwn = false) {
  const records = await fetchOperations(200, pub);
  const { counts, counterparties } = classifyOps(records, pub, CONFIG.sponsor);
  const escStats = await escrowStats(pub);
  counts.escrow = escStats.involved;
  const { score, level, rows } = reputationScore(counts, counterparties);
  const max = Math.max(1, ...rows.map((r) => r.total));
  if (guardOwn && store.me?.publicKey !== pub) return;
  $("reputation-body").innerHTML = `
    <div class="stat-grid">
      <div class="stat"><div class="score-ring" style="--score:${Math.min(100, score)}">${score}</div><div class="k">reputation score</div></div>
      <div class="stat"><div class="v">${level}</div><div class="k">level</div></div>
      <div class="stat"><div class="v">${counterparties}</div><div class="k">distinct counterparties on-chain</div></div>
      <div class="stat"><div class="v">${escStats.completed}/${escStats.involved}</div><div class="k">escrows completed / involved</div></div>
    </div>
    <div class="bars">${rows.map((r) => `
      <div class="bar-row"><span>${r.mod}</span>
        <div class="bar-track"><div class="bar-fill" data-w="${Math.round(r.total / max * 100)}%" style="width:0"></div></div>
        <span class="bar-val">${r.n} × ${r.pts} = ${r.total} pts</span></div>`).join("")}
    </div>
    <p class="sub">Computed entirely on-chain for @${esc(username)}: pay ${MODULE_POINTS.pay},
      payroll ${MODULE_POINTS.payroll} per person paid, escrow ${MODULE_POINTS.escrow} per escrow
      (read from both escrow contracts), creator ${MODULE_POINTS.creator} per tip/subscription
      movement, plus 2 per distinct counterparty (capped at 25). Classification from the
      latest 200 Horizon operations — the same score in any browser, for anyone.</p>`;
  requestAnimationFrame(() => document.querySelectorAll("#reputation-body .bar-fill")
    .forEach((b) => { b.style.width = b.dataset.w; }));
}
async function loadReputation() {
  skeleton("reputation-body", 4);
  if (!store.me) return out("reputation-out", "Create your account first.", false);
  try {
    await renderReputation(store.me.publicKey, store.me.username, true);
    out("reputation-out", "");
  } catch (e) {
    $("reputation-body").innerHTML =
      `<div class="empty">Could not load reputation: ${esc(errText(e))}</div>`;
    outErr("reputation-out", e);
  }
}
$("reputation-load").addEventListener("click", loadReputation);
// Check anyone before you pay or escrow with them — no account needed,
// the score is public on-chain data resolved through the registry.
$("reputation-lookup").addEventListener("click", async () => {
  const name = normUser($("reputation-who").value);
  if (!validUsername(name))
    return out("reputation-out", "Usernames are 3–20 letters, numbers or underscores.", false);
  skeleton("reputation-body", 4);
  try {
    const pub = await resolveUsername(name);
    if (!pub) {
      $("reputation-body").innerHTML =
        `<div class="empty">@${esc(name)} has no Starflow account yet — a claim link still works, they claim it by picking that username.</div>`;
      return out("reputation-out", "");
    }
    await renderReputation(pub, name);
    out("reputation-out", "");
  } catch (e) {
    $("reputation-body").innerHTML =
      `<div class="empty">Could not check @${esc(name)}: ${esc(errText(e))}</div>`;
    outErr("reputation-out", e);
  }
});

async function loadAnalytics() {
  skeleton("analytics-body", 4);
  if (!store.me) return out("analytics-out", "Create your account first.", false);
  const pub = store.me.publicKey;
  try {
    // Operations (not just payments) so claim-link funding and path
    // payments count on the side they actually left/entered.
    const opsPage = await retryRead(() => horizon.operations()
      .forAccount(store.me.publicKey).order("desc").limit(50).call());
    let inXlm = 0, outXlm = 0, inFlow = 0, outFlow = 0, inUsdc = 0, outUsdc = 0;
    const flowRows = [];
    const add = (dir, code, amt, at) => {
      if (code === "XLM" && at) flowRows.push({ at, amount: dir === "in" ? amt : -amt });
      if (code === "FLOW") { if (dir === "in") inFlow += amt; else outFlow += amt; }
      else if (code === "USDC") { if (dir === "in") inUsdc += amt; else outUsdc += amt; }
      else if (dir === "in") inXlm += amt; else outXlm += amt;
    };
    for (const r of opsPage.records) {
      if (r.type === "create_account" && r.account === store.me.publicKey) {
        inXlm += Number(r.starting_balance || 0);
      } else if (r.type === "create_claimable_balance" && r.sponsor === store.me.publicKey) {
        add("out", r.asset === "native" ? "XLM" : r.asset.split(":")[0], Number(r.amount), r.created_at);
      } else if (r.type === "claim_claimable_balance" && r.claimant === store.me.publicKey) {
        add("in", r.asset && r.asset !== "native" ? r.asset.split(":")[0] : "XLM",
          Number(r.amount || 0), r.created_at);
      } else if (r.type === "payment") {
        const code = r.asset_code || "XLM";
        if (r.to === store.me.publicKey) add("in", code, Number(r.amount), r.created_at);
        else if (r.from === store.me.publicKey) add("out", code, Number(r.amount), r.created_at);
      } else if (r.type.startsWith("path_payment")) {
        if (r.from === store.me.publicKey)
          add("out", r.source_asset_code || "XLM", Number(r.source_amount || 0), r.created_at);
        if (r.to === store.me.publicKey)
          add("in", r.asset_code || "XLM", Number(r.amount || 0), r.created_at);
      }
    }
    const { volume } = classifyOps(await fetchOperations(200), store.me.publicKey, CONFIG.sponsor);
    const escStats = await escrowStats();
    const perModule = { ...volume, escrow: escStats.involved };
    const mods = ["pay", "payroll", "escrow", "creator"];
    const max = Math.max(1, ...mods.map((m) => perModule[m] || 0));
    if (store.me?.publicKey !== pub) return;
    $("analytics-body").innerHTML = `
      <div class="stat-grid">
        <div class="stat"><div class="v">+${fmt(inXlm)}</div><div class="k">XLM in (latest 50)</div></div>
        <div class="stat"><div class="v">−${fmt(outXlm)}</div><div class="k">XLM out</div></div>
        <div class="stat"><div class="v">+${fmt(inFlow)}</div><div class="k">FLOW in</div></div>
        <div class="stat"><div class="v">−${fmt(outFlow)}</div><div class="k">FLOW out</div></div>
        <div class="stat"><div class="v">+${fmt(inUsdc)}</div><div class="k">USDC in</div></div>
        <div class="stat"><div class="v">−${fmt(outUsdc)}</div><div class="k">USDC out</div></div>
        <div class="stat net"><div class="v">${inXlm - outXlm >= 0 ? "+" : "−"}${fmt(Math.abs(inXlm - outXlm))}</div><div class="k">net XLM (latest 50)</div>${(() => {
          // Mini sparkline: cumulative daily net over the same 14 days
          // as the cashflow chart below — real Horizon data, no filler.
          const days = cashflowByDay(flowRows);
          let run = 0; const pts = days.map((d) => (run += d.in - d.out));
          const lo = Math.min(0, ...pts), hi = Math.max(0, ...pts);
          const span = hi - lo || 1;
          const line = pts.map((v, i) =>
            `${(i / (pts.length - 1) * 100).toFixed(1)},${(30 - (v - lo) / span * 26).toFixed(1)}`).join(" ");
          return `<svg class="sparkline" viewBox="0 0 100 34" preserveAspectRatio="none" role="img" aria-label="Cumulative net XLM over 14 days"><polyline points="${line}"/></svg>`;
        })()}</div>
      </div>
      <h3 style="margin-top:8px">XLM cashflow, last 14 days</h3>
      <div class="cashflow" role="img" aria-label="Daily XLM in and out for the last 14 days">${(() => {
        const days = cashflowByDay(flowRows);
        const peak = Math.max(1, ...days.map((d) => Math.max(d.in, d.out)));
        return days.map((d) => `<div class="cf-day" title="${new Date(d.at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}: in ${fmt(d.in)}, out ${fmt(d.out)} XLM">
          <span class="cf-in" style="height:${d.in ? Math.max(3, d.in / peak * 72) : 0}px"></span>
          <span class="cf-out" style="height:${d.out ? Math.max(3, d.out / peak * 72) : 0}px"></span></div>`).join("");
      })()}</div>
      <p class="sub cf-axis"><span>14 days ago</span><span><span class="cf-key in"></span> in · <span class="cf-key out"></span> out</span><span>today</span></p>
      <h3 style="margin-top:8px">Volume by module</h3>
      <div class="bars">${mods.map((m) => `
        <div class="bar-row"><span>${m}</span>
          <div class="bar-track"><div class="bar-fill ${m === "escrow" || m === "creator" ? "teal" : ""}"
            data-w="${Math.round((perModule[m] || 0) / max * 100)}%" style="width:0"></div></div>
          <span class="bar-val">${fmt(perModule[m] || 0)}</span></div>`).join("")}
      </div>
      <p class="sub">Totals and module split classified from Horizon operations for
        @${esc(store.me.username)} (escrow bar counts escrows, read from the contracts).</p>`;
    requestAnimationFrame(() => document.querySelectorAll("#analytics-body .bar-fill")
      .forEach((b) => { b.style.width = b.dataset.w; }));
    out("analytics-out", "");
  } catch (e) {
    $("analytics-body").innerHTML =
      `<div class="empty">Could not load analytics: ${esc(errText(e))}</div>`;
    outErr("analytics-out", e);
  }
}
$("analytics-load").addEventListener("click", loadAnalytics);

// ---- History with human labels, dates, sponsor recognised ----
// Rows are structured once ({date,label,amount,asset,hash}) so search,
// in/out filter and CSV export all read the same truth the UI shows.
let historyRows = [];
function renderHistory() {
  const rows = filterHistory(historyRows, $("history-query").value,
    $("history-direction").value);
  $("history-count").textContent = historyRows.length
    ? `Showing ${rows.length} of ${historyRows.length} movements` +
      (rows.length !== historyRows.length ? " — clear the search to see all" : "")
    : "";
  $("history-export").disabled = !rows.length;
  $("history-list").innerHTML = rows.length ? rows.map((r) => `<li>
      <span class="${r.amount == null ? "muted" : ""}">${esc(r.label)}
        <div class="hist-date">${r.date ? fmtDate(r.date) : ""}${
          r.hash ? ` · <a href="${explorerTx(r.hash)}" target="_blank" rel="noopener">tx</a>` : ""}</div></span>
      <span class="hist-amt">${r.amount == null ? "" :
        `${r.amount > 0 ? "+" : r.amount < 0 ? "−" : ""}${fmt(Math.abs(r.amount))} ${esc(r.asset)}`}</span>
    </li>`).join("")
    : `<li class="muted">${historyRows.length
        ? "Nothing matches that search."
        : "Nothing yet — your first payment will show up here."}</li>`;
}
$("history-query").addEventListener("input", renderHistory);
$("history-direction").addEventListener("change", renderHistory);
$("history-export").addEventListener("click", () => {
  const rows = filterHistory(historyRows, $("history-query").value,
    $("history-direction").value);
  const blob = new Blob([historyCsv(rows)], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `starflow-history-${store.me?.username || "account"}.csv`;
  a.click(); URL.revokeObjectURL(a.href);
  toast(`Exported ${rows.length} movement${rows.length === 1 ? "" : "s"} as CSV`);
});
async function loadHistory() {
  skeleton("history-list", 4);
  if (!store.me) return out("history-out", "Create your account first.", false);
  try {
    const page = await retryRead(() => horizon.payments().forAccount(store.me.publicKey).order("desc").limit(50).call());
    // Resolve every counterparty name in parallel first; the render
    // loop below then hits only the cache.
    await Promise.all([...new Set(page.records.flatMap((r) =>
      [r.from, r.to, r.funder].filter(Boolean)))].map((a) => usernameOf(a)));
    const pub = store.me.publicKey;
    const rows = [];
    for (const r of page.records) {
      const base = { date: r.created_at || "", hash: r.transaction_hash || "" };
      if (r.type === "create_account") {
        const funder = r.funder ? await usernameOf(r.funder) : "Starflow sponsor";
        rows.push({ ...base, asset: "XLM",
          amount: Number(r.starting_balance || 0),
          label: `Account created, sponsored by ${funder}` });
      } else if (r.type === "payment" || r.type.startsWith("path_payment")) {
        const incoming = r.to === store.me.publicKey;
        const other = incoming ? r.from : r.to;
        const isPath = r.type.startsWith("path_payment");
        const amt = isPath && !incoming
          ? Number(r.source_amount || 0)
          : Number(r.amount || r.destination_amount || 0);
        const label = r.type.startsWith("path_payment")
          ? (incoming ? "Tip received from" : "Tip sent to")
          : (incoming ? "Received from" : "Sent to");
        rows.push({ ...base, amount: incoming ? amt : -amt,
          asset: isPath && !incoming
            ? (r.source_asset_code || "XLM")
            : (r.asset_code || r.destination_asset_code || "XLM"),
          label: `${label} ${await usernameOf(other)}` });
      } else if (r.type === "create_claimable_balance") {
        rows.push({ ...base, amount: -Number(r.amount || 0),
          asset: r.asset === "native" ? "XLM" : r.asset.split(":")[0],
          label: "Claim link funded — waiting for them to claim" });
      } else if (r.type === "claim_claimable_balance") {
        rows.push({ ...base, amount: Number(r.amount || 0),
          asset: r.asset && r.asset !== "native" ? r.asset.split(":")[0] : "XLM",
          label: "Claimed waiting money" });
      } else {
        rows.push({ ...base, amount: null, asset: "",
          label: r.type === "invoke_host_function"
            ? "Contract call (username registry / escrow)"
            : r.type.replaceAll("_", " ") });
      }
    }
    if (store.me?.publicKey !== pub) return; // switched mid-load
    historyRows = rows;
    renderHistory();
    out("history-out", "");
  } catch (e) { outErr("history-out", e); renderHistory(); }
}
$("history-load").addEventListener("click", loadHistory);

// Auto-load after login (Junes: History must appear without clicking
// Refresh). Every data panel loads itself when opened and preloads in
// the background on login/switch/page-load; the manual buttons stay
// as refresh. In-flight + 15s freshness guards stop duplicate calls,
// and wipeAccountUI clears the cache so switch-back reloads fresh.
const autoLoadState = {};
function autoLoad(key, fn) {
  if (!store.me) return;
  const pub = store.me.publicKey;
  const st = autoLoadState[key];
  if (st?.pub === pub && (st.busy || Date.now() - st.at < 15_000)) return;
  autoLoadState[key] = { pub, busy: true, at: Date.now() };
  Promise.resolve().then(fn).catch(() => {}).finally(() => {
    const cur = autoLoadState[key];
    if (cur?.pub === pub) { cur.busy = false; cur.at = Date.now(); }
  });
}
function autoLoadPanel(name) {
  if (!store.me) return;
  if (name === "history") autoLoad("history", loadHistory);
  else if (name === "analytics") autoLoad("analytics", loadAnalytics);
  else if (name === "creator") autoLoad("creator", loadCreatorAnalytics);
  else if (name === "reputation") autoLoad("reputation", loadReputation);
  else if (name === "settings") { refreshBalance(); renderSettingsScheduler(); }
  else if (name === "home") refreshBalance();
  else renderAllLists();
}
function preloadAccountData() {
  if (!store.me) return;
  autoLoad("history", loadHistory);
  autoLoad("analytics", loadAnalytics);
  autoLoad("creator", loadCreatorAnalytics);
  autoLoad("reputation", loadReputation);
}

// ---- Sign in on another device, like a person would ----
// "Add another device" makes a one-tap link + QR (the secret rides in
// the fragment, which never reaches a server, and is wiped from the
// address bar on arrival). The backup file is the offline twin. Both
// beat copying a 56-character secret by hand; both are still bearer
// credentials, so the copy says so plainly. Testnet demo honesty.
async function adoptSignedIn(me, note, gen = authGen) {
  if (gen !== authGen) return false; // signed out while verifying
  const accounts = store.accounts; accounts[me.username] = me;
  store.accounts = accounts;
  await switchToAccount(me);
  if (gen !== authGen) return false;
  toast(note);
  checkPendingTx();
  return true;
}
$("receive-link").addEventListener("click", () => {
  if (!store.me) return;
  const link = `${location.origin}${location.pathname}#request=${store.me.username}`;
  out("receive-out",
    `Your pay link — anyone can pay @${esc(store.me.username)} any amount, ` +
    `no wallet or gas needed on their side:` + linkBox(link, "Scan to pay me"));
  $("receive-out").scrollIntoView({ behavior: "smooth", block: "center" });
});
// Signed-in messages reuse the onboard card for its output area, but
// the create-account form must not reappear under a signed-in user.
function showOnboardMessage() {
  $("onboard").classList.remove("hidden");
  $("onboard-form").classList.add("hidden");
  $("create-account").classList.add("hidden");
  $("backup-signin").classList.add("hidden");
}
$("add-device").addEventListener("click", () => {
  if (!store.me) return;
  const link = `${location.origin}${location.pathname}` +
    `#signin=${store.me.secret}&user=${encodeURIComponent(store.me.username)}`;
  out("settings-out",
    `Open this on your other device to sign in as @${esc(store.me.username)}. ` +
    `Treat it like a password — anyone holding the link holds the account.` +
    linkBox(link, "Scan to sign in"));
  $("settings-out").scrollIntoView({ behavior: "smooth", block: "center" });
});
// Passphrase-encrypted backup: PBKDF2 (210k rounds) -> AES-GCM, all in
// WebCrypto. The file alone is useless without the passphrase — a real
// step up from a plaintext secret, short of passkey/PRF smart accounts.
$("backup-download").addEventListener("click", async () => {
  if (!store.me) return;
  const pass = prompt("Set a passphrase for this backup (8+ characters). " +
    "You will need it to restore — there is no reset.");
  if (!pass || pass.length < 8) { toast("Backup cancelled — passphrase too short"); return; }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await backupKey(pass, salt);
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key,
    new TextEncoder().encode(JSON.stringify(
      { app: "starflow", network: "testnet", ...store.me })));
  const blob = new Blob([JSON.stringify(
    { app: "starflow", network: "testnet", encrypted: true,
      username: store.me.username, salt: b64(salt), iv: b64(iv),
      cipher: b64(cipher) }, null, 2)],
    { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `starflow-backup-${store.me.username}.json`;
  a.click(); URL.revokeObjectURL(a.href);
  toast("Encrypted backup downloaded — keep the passphrase safe");
});
$("backup-file").addEventListener("change", async (ev) => {
  const file = ev.target.files[0];
  if (!file) return;
  try {
    if (file.size > 256 * 1024) throw new Error("That file is too large to be a Starflow backup.");
    let data = JSON.parse(await file.text());
    if (!data || typeof data !== "object") throw new Error("That file is not a Starflow backup.");
    if (data.encrypted) {
      const pass = prompt(`Passphrase for @${data.username}'s backup:`);
      if (!pass) throw new Error("Restore cancelled.");
      const key = await backupKey(pass, unb64(data.salt));
      try {
        const plain = await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: unb64(data.iv) }, key, unb64(data.cipher));
        data = JSON.parse(new TextDecoder().decode(plain));
      } catch { throw new Error("Wrong passphrase for that backup."); }
    }
    const kp = StellarSdk.Keypair.fromSecret(data.secret);
    if (!validUsername(data.username) || kp.publicKey() !== data.publicKey)
      throw new Error("That file is not a Starflow backup.");
    const gen = authGen;
    if (await resolveUsername(data.username) !== data.publicKey)
      throw new Error("That backup's username is not registered to its key on-chain.");
    await adoptSignedIn({ username: data.username, publicKey: data.publicKey,
      secret: data.secret }, `Signed in as @${data.username}`);
    out("onboard-out", `Welcome back, @${esc(data.username)}. ` +
      `Your contacts, schedules and tiers reload from on-chain.`);
  } catch (e) { outErr("onboard-out", e); }
  ev.target.value = "";
});

function renderAttention() {
  const el = $("attention"); if (!el) return;
  const items = store.me ? attentionItems({
    claims: lsArray("starflow-sent-claims"),
    recurring: lsArray("starflow-recurring"),
    payrollSchedules: lsArray("starflow-payroll-schedules"),
    subscriptions: lsArray("starflow-subscriptions"),
  }) : [];
  el.innerHTML = items.length ? `<div class="attention"><h3>Needs attention</h3>
    ${items.map((i) => `<button type="button" class="attention-item" data-attention="${i.panel}">
      <span class="pill ${i.tone === "bad" ? "bad" : "warn"}">${i.tone === "bad" ? "act now" : "soon"}</span>
      <span><b>${esc(i.title)}</b><small>${esc(i.detail)}</small></span><span aria-hidden="true">›</span>
    </button>`).join("")}</div>` : "";
  el.querySelectorAll("[data-attention]").forEach((b) =>
    b.addEventListener("click", () => { showPanel(b.dataset.attention);
      $("panel-" + b.dataset.attention).scrollIntoView({ behavior: "smooth" }); }));
}
function renderAllLists() {
  renderAttention();
  renderPayrollPreview();
  renderContacts();
  renderSentClaims();
  renderLegacies();
  renderRecurring();
  renderPayrollExtras();
  renderMsList();
  renderTiers();
  renderSubs();
  const cfg = splitConfig();
  $("split-to").value = cfg?.to || "";
  $("split-pct").value = cfg?.pct || "";
}

// Landing links: #claim=SECRET&for=user · #request=user&amount=&note=
// #subscribe=creator&tier=&price=
function handleLandingHash() {
  const hash = location.hash.slice(1);
  const claim = hash.match(/claim=([A-Z2-7]+)&for=([a-z0-9_]+)/);
  if (claim) {
    claimSecret = claim[1];
    history.replaceState(null, "", location.pathname + location.search);
    $("claim-username").value = claim[2];
    showPanel("home"); $("claim-panel").style.display = "flex";
    $("claim-panel").scrollIntoView({ behavior: "smooth" });
  }
  const signin = hash.match(/signin=([A-Z2-7]+)&user=([a-z0-9_]+)/i);
  if (signin) {
    history.replaceState(null, "", location.pathname + location.search);
    (async () => {
      const gen = authGen;
      try {
        const kp = StellarSdk.Keypair.fromSecret(signin[1]);
        const name = signin[2].toLowerCase();
        if (!validUsername(name) ||
            await resolveUsername(name) !== kp.publicKey())
          throw new Error("mismatch");
        await adoptSignedIn({ username: name,
          publicKey: kp.publicKey(), secret: signin[1] },
          `Signed in as @${name}`, gen);
      } catch { out("onboard-out", "That sign-in link is damaged or does not match the on-chain username.", false); }
    })();
  }
  const req = new URLSearchParams(hash);
  if (req.get("request")) {
    pendingRequest = { to: normUser(req.get("request")),
      amount: validAmount(req.get("amount")) ? req.get("amount") : "",
      note: (req.get("note") || "").slice(0, 80) };
    const open = !pendingRequest.amount;
    $("request-open-amount").style.display = open ? "" : "none";
    $("request-open-label").style.display = open ? "" : "none";
    $("request-amount-chips").style.display = open ? "flex" : "none";
    $("request-text").innerHTML = open
      ? `<b>Pay @${esc(pendingRequest.to)}</b> — any amount, straight to their username.`
      : `<b>@${esc(pendingRequest.to)} requests ${fmt(pendingRequest.amount)} XLM</b>` +
        (pendingRequest.note ? ` for “${esc(pendingRequest.note)}”` : "") + ".";
    $("request-pay-btn").textContent = open
      ? `Pay @${pendingRequest.to}`
      : `Pay ${fmt(pendingRequest.amount)} XLM to @${pendingRequest.to}`;
    showPanel("home"); $("request-panel").style.display = "flex";
    $("request-panel").scrollIntoView({ behavior: "smooth" });
  }
  if (req.get("subscribe")) {
    showPanel("creator");
    $("sub-to").value = normUser(req.get("subscribe"));
    $("sub-tier").value = (req.get("tier") || "Supporter").slice(0, 40);
    if (validAmount(req.get("price"))) $("sub-price").value = req.get("price");
    $("panel-creator").scrollIntoView({ behavior: "smooth" });
  }
}
window.addEventListener("hashchange", handleLandingHash);
// Unified scheduler: one locked tick runs everything due (recurring,
// payroll, subscriptions, split) every 15s while open, immediately on
// tab refocus / reconnect, with backoff after failures and a visible
// status line — instead of four separate timers that only fired once
// at load. Still browser-bound (no server scheduler yet); settings and
// processed-IDs on-chain keep two open tabs from double-paying.
let schedBusy = false, schedFailures = 0, schedTimer = null;
function schedStatus(msg) {
  const el = $("scheduler-status");
  if (el) el.textContent = "Scheduler: " + msg;
  renderSettingsScheduler(msg);
}
function renderSettingsScheduler(msg) {
  const head = $("settings-scheduler"), next = $("settings-sched-next");
  if (!head || !next) return;
  if (msg) head.textContent = "Scheduler: " + msg;
  else if (!store.me) head.textContent = "Scheduler: sign in to arm schedules";
  const jobs = [
    ...lsArray("starflow-recurring").map((r) => ["Recurring payment", r.nextDue]),
    ...lsArray("starflow-payroll-schedules").map((r) => ["Payroll schedule", r.nextDue]),
    ...lsArray("starflow-subscriptions").map((r) => ["Subscription", r.nextDue]),
  ].filter(([, t]) => t).sort((a, b) => a[1] - b[1]);
  next.textContent = !store.me
    ? "Sign in to see scheduled payments. They run while Starflow is open."
    : jobs.length
      ? `Next: ${jobs[0][0]} · ${jobs[0][1] <= Date.now() ? "due now" : fmtDate(jobs[0][1])} · ${jobs.length} scheduled job${jobs.length > 1 ? "s" : ""}. On-chain processed IDs stop two tabs double-paying.`
      : "Nothing scheduled yet. Recurring, payroll, subscriptions and splits run while Starflow is open.";
}
async function schedulerTick(reason = "tick") {
  if (schedBusy || !store.me || !settingsReady) return;
  schedBusy = true;
  try {
    await runDueRecurring(false);
    await runDuePayroll();
    await runDueSubs();
    await runDueSplit();
    await autoSplitCheck(false);
    schedFailures = 0;
    schedStatus(`watching · last check ${new Date().toLocaleTimeString("en-GB")}`);
  } catch (e) {
    schedFailures++;
    const wait = Math.min(120, 15 * 2 ** schedFailures);
    schedStatus(`retrying in ${wait}s (${errText(e)})`);
    clearTimeout(schedTimer);
    schedTimer = setTimeout(() => schedulerTick("retry"), wait * 1000);
  } finally { schedBusy = false; }
}
setInterval(() => schedulerTick("interval"), 15000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) schedulerTick("refocus");
});
window.addEventListener("online", () => {
  renderSessionStatus("ok", "Back online — syncing with Stellar testnet…");
  refreshBalance(); checkPendingTx(); schedulerTick("online");
});
window.addEventListener("offline", () => renderSessionStatus("bad"));
$("session-refresh")?.addEventListener("click", async () => {
  renderSessionStatus("", "Reconnecting to Stellar testnet…");
  await refreshBalance();
  if (store.me) { checkPendingTx(); schedulerTick("reconnect"); }
});
// Passkey vault (WebAuthn PRF): secret stored only as ciphertext,
// unlocked by the device authenticator. Honest fallback copy when
// the browser/passkey lacks PRF.
$("passkey-create")?.addEventListener("click", async () => {
  if (!store.me) return;
  try {
    await createPasskeyVault(store.me);
    toast("Passkey vault created — unlock with your device next time");
    out("settings-out", "A passkey-encrypted copy of your key is stored on " +
      "this device. The signed-in copy stays for one-tap switching — " +
      "sign out and use “Unlock with passkey” to test it.");
    refreshPasskeyButton();
  } catch (e) { outErr("settings-out", e); }
});
function refreshPasskeyButton() {
  const b = $("passkey-unlock");
  if (b) b.style.display = hasPasskeyVault() ? "" : "none";
}
$("passkey-unlock")?.addEventListener("click", async () => {
  const gen = authGen;
  try {
    const me = await unlockPasskeyVault();
    const kp = StellarSdk.Keypair.fromSecret(me.secret);
    if (kp.publicKey() !== me.publicKey) throw new Error("Vault is damaged.");
    await adoptSignedIn(me, `Welcome back, @${me.username} — unlocked with passkey`, gen);
    out("onboard-out", `Welcome back, @${esc(me.username)}. ` +
      "Unlocked with your passkey; settings reload from on-chain.");
  } catch (e) { outErr("onboard-out", e); }
});
refreshPasskeyButton();
// Service worker: offline shell + periodic-sync scheduler wake-ups.
// The worker cannot sign (keys stay in the page), so it nudges.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").then(async (reg) => {
    try {
      if (reg.periodicSync && Notification.permission === "granted")
        await reg.periodicSync.register("starflow-scheduler",
          { minInterval: 12 * 60 * 60 * 1000 });
    } catch { /* periodic sync is Chromium/PWA-only */ }
  }).catch(() => {});
  navigator.serviceWorker.addEventListener("message", (e) => {
    if (e.data?.type === "scheduler-wake") schedulerTick("service-worker");
  });
}
window.addEventListener("focus", () => schedulerTick("focus"));

// Cross-tab session sync: sign-out / switch in another tab applies here
// too — a stale tab must not keep showing (or paying from) the old
// account. Storage events only fire in other tabs, so no loop.
window.addEventListener("storage", (e) => {
  if (e.key !== "starflow-me") return;
  let next = null;
  try { next = e.newValue ? JSON.parse(e.newValue) : null; } catch {}
  if ((next?.username || null) === currentUsername) return;
  authGen++;
  snapshotSettings(currentUsername);
  if (!next) wipeAccountUI();
  switchToAccount(next).then(() => {
    if (!next) { wipeAccountUI(); renderAccount(); }
    toast(next ? `Signed in as @${next.username} (other tab)` : "Signed out (other tab)");
  });
});
(async () => {
  renderAllLists();
  moveNavIndicator();
  handleLandingHash();
  // Balance and profile load in parallel; neither blocks first paint
  // of the shell, and the scheduler starts right after.
  await Promise.allSettled([refreshBalance(),
    store.me ? loadProfile() : Promise.resolve()]);
  settingsReady = true;
  if (store.me) { preloadAccountData(); schedulerTick("load"); checkPendingTx(); }
  else schedStatus("sign in to arm schedules");
})();
// Settings contract copy buttons.
document.querySelectorAll("[data-copy]").forEach((b) =>
  b.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(b.dataset.copy);
      b.textContent = "Copied ✓"; toast("Contract ID copied"); }
    catch { b.textContent = "Copy failed"; }
    setTimeout(() => { b.textContent = "Copy"; }, 2000);
  }));

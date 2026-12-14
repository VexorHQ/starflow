// Starflow local demo server: static dashboard + sponsor service.
//
// The sponsor service is the honest shape of gasless onboarding: a
// Starflow-operated account (testnet here, Friendbot-funded once) that
//   1. sponsors new accounts' reserves (account + FLOW trustline), so a
//      new user starts at 0 XLM and never buys gas, and
//   2. fee-bumps users' signed transactions, so fees never touch them.
// The sponsor secret never leaves this server; the browser only receives
// partially-signed XDR to co-sign (onboarding) or hands over its own
// signed inner transaction to be wrapped (fee-bump). Production would run
// this as a rate-limited service; here it is a local demo process.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { readFileSync, existsSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";
import * as S from "@stellar/stellar-sdk";

const root = new URL("../frontend/", import.meta.url).pathname;
const repoRoot = new URL("../", import.meta.url).pathname;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const horizon = new S.Horizon.Server("https://horizon-testnet.stellar.org");

const envText = existsSync(join(repoRoot, ".env.local"))
  ? readFileSync(join(repoRoot, ".env.local"), "utf8") : "";
const sponsorSecret = envText.match(/SPONSOR_SECRET=(\S+)/)?.[1];
const sponsor = sponsorSecret ? S.Keypair.fromSecret(sponsorSecret) : null;
const deployment = JSON.parse(readFileSync(join(repoRoot, "deployment.json"), "utf8"));
const asset = existsSync(join(repoRoot, "asset.json"))
  ? JSON.parse(readFileSync(join(repoRoot, "asset.json"), "utf8")) : null;

function json(res, code, obj) {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(obj));
}
async function body(req) {
  const chunks = []; let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 1_000_000) throw new Error("Request body too large");
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString() || "{}");
}

// Build a sponsored-onboarding transaction, signed by the sponsor. The
// new account co-signs in the browser (endSponsoringFutureReserves is
// sourced from the new account) and submits to Horizon directly.
async function onboard({ publicKey, seedXlm = 0 }) {
  if (!sponsor) throw new Error("Sponsor not configured; run scripts/setup-asset.mjs");
  if (!S.StrKey.isValidEd25519PublicKey(publicKey)) throw new Error("Invalid public key");
  const seed = Number(seedXlm) === 100 ? 100 : 0;
  let existing = null;
  try { existing = await horizon.loadAccount(publicKey); } catch { /* new */ }
  if (existing) {
    const have = new Set(existing.balances.map((b) => b.asset_code + ":" + b.asset_issuer));
    const missing = [asset?.flowAsset, asset?.usdcAsset].filter(Boolean)
      .filter((a) => !have.has(a.code + ":" + a.issuer));
    if (!missing.length) return { exists: true };
    const acct = await horizon.loadAccount(sponsor.publicKey());
    const b = new S.TransactionBuilder(acct, { fee: S.BASE_FEE, networkPassphrase: S.Networks.TESTNET })
      .addOperation(S.Operation.beginSponsoringFutureReserves({ sponsoredId: publicKey }));
    for (const a of missing) b.addOperation(S.Operation.changeTrust({
      asset: new S.Asset(a.code, a.issuer), source: publicKey }));
    b.addOperation(S.Operation.endSponsoringFutureReserves({ source: publicKey }));
    const tx = b.setTimeout(180).build(); tx.sign(sponsor);
    return { xdr: tx.toXDR(), sponsor: sponsor.publicKey(), seedXlm: 0, trustlinesOnly: true };
  }
  const account = await horizon.loadAccount(sponsor.publicKey());
  const builder = new S.TransactionBuilder(account, {
    fee: S.BASE_FEE, networkPassphrase: S.Networks.TESTNET,
  })
    .addOperation(S.Operation.beginSponsoringFutureReserves({ sponsoredId: publicKey }))
    .addOperation(S.Operation.createAccount({ destination: publicKey, startingBalance: "0" }));
  if (asset) {
    for (const a of [asset.flowAsset, asset.usdcAsset]) {
      if (a) builder.addOperation(S.Operation.changeTrust({
        asset: new S.Asset(a.code, a.issuer), source: publicKey,
      }));
    }
  }
  builder.addOperation(S.Operation.endSponsoringFutureReserves({ source: publicKey }));
  if (seed > 0) {
    builder.addOperation(S.Operation.payment({
      destination: publicKey, asset: S.Asset.native(), amount: String(seed),
    }));
  }
  const tx = builder.setTimeout(180).build();
  tx.sign(sponsor);
  return { xdr: tx.toXDR(), sponsor: sponsor.publicKey(), seedXlm: seed };
}

// Horizon through a flaky proxy can 504 even when the tx landed.
// Poll the fee-bump hash before declaring failure; resubmit once
// only when it truly never arrived (same tx, so no double-pay:
// the ledger rejects a duplicate sequence).
async function submitWithPoll(tx) {
  try {
    return (await horizon.submitTransaction(tx)).hash;
  } catch (e) {
    const codes = e.response?.data?.extras?.result_codes;
    if (codes || !/400|502|504|timeout|gateway|abort/i.test(e.message || "")) throw e;
    const hash = tx.hash().toString("hex");
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 3000));
      try { await horizon.transactions().transaction(hash).call(); return hash; }
      catch { /* not landed yet */ }
    }
    return (await horizon.submitTransaction(tx)).hash;
  }
}

// Wrap a user-signed inner transaction in a sponsor fee-bump and submit.
// The inner transaction may come from an account holding 0 XLM.
async function feebump({ xdr }) {
  if (!sponsor) throw new Error("Sponsor not configured; run scripts/setup-asset.mjs");
  if (typeof xdr !== "string" || xdr.length > 100000) throw new Error("Invalid transaction");
  const inner = S.TransactionBuilder.fromXDR(xdr, S.Networks.TESTNET);
  if (inner instanceof S.FeeBumpTransaction) throw new Error("Already fee-bumped");
  if (!inner.operations?.length || inner.operations.length > 100)
    throw new Error("Invalid operation count");
  if (inner.source === sponsor.publicKey()) throw new Error("Sponsor cannot fee-bump itself");
  if (inner.operations.some((op) => op.source === sponsor.publicKey()))
    throw new Error("Sponsor cannot be an operation source");
  if (Number(inner.fee) > 5000000) throw new Error("Inner fee too high to sponsor");
  const bump = S.TransactionBuilder.buildFeeBumpTransaction(
    sponsor, String(Number(inner.fee) + 2000000), inner, S.Networks.TESTNET);
  bump.sign(sponsor);
  return { hash: await submitWithPoll(bump), feePayer: sponsor.publicKey() };
}

const hits = new Map();
function rateLimit(bucket, max) {
  const now = Date.now();
  const arr = (hits.get(bucket) || []).filter((t) => now - t < 3600_000);
  if (arr.length >= max) return false;
  arr.push(now); hits.set(bucket, arr); return true;
}
createServer(async (req, res) => {
  const path = req.url.split("?")[0];
  if (req.method === "POST" && path.startsWith("/api/")) {
    const origin = req.headers.origin || "";
    if (origin && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))
      return json(res, 403, { error: "Forbidden origin" });
    if (!String(req.headers["content-type"] || "").includes("application/json"))
      return json(res, 415, { error: "JSON only" });
    const bucket = path === "/api/onboard" ? ["onboard", 20] : ["feebump", 300];
    if (!rateLimit(bucket[0], bucket[1]))
      return json(res, 429, { error: "Rate limit: try again later" });
  }
  try {
    if (path === "/api/config") {
      return json(res, 200, {
        network: "testnet",
        sponsor: sponsor?.publicKey() || null,
        escrowContract: deployment.contractId,
        escrowV2Contract: deployment.escrowV2?.contractId || null,
        registryContract: deployment.registry?.contractId || null,
        profileContract: deployment.profile?.contractId || null,
        flowAsset: asset?.flowAsset || null,
        usdcAsset: asset?.usdcAsset || null,
      });
    }
    if (path === "/api/onboard" && req.method === "POST") {
      return json(res, 200, await onboard(await body(req)));
    }
    if (path === "/api/feebump" && req.method === "POST") {
      try { return json(res, 200, await feebump(await body(req))); }
      catch (e) {
        const codes = e.response?.data?.extras?.result_codes;
        return json(res, 200, { error: codes ? JSON.stringify(codes) : e.message });
      }
    }
    // Same-origin proxy to Stellar testnet endpoints, so the dashboard
    // needs no CDN and no direct cross-origin calls. Production can point
    // the frontend at Horizon/RPC directly instead.
    if (path === "/rpc" && req.method === "POST") {
      const upstream = await fetch("https://soroban-testnet.stellar.org", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(await body(req)), signal: AbortSignal.timeout(60000),
      });
      res.writeHead(upstream.status, { "content-type": "application/json" });
      return res.end(await upstream.text());
    }
    if (path.startsWith("/horizon/")) {
      const target = "https://horizon-testnet.stellar.org" +
        req.url.slice("/horizon".length);
      const init = { method: req.method, headers: {}, signal: AbortSignal.timeout(60000) };
      if (req.method === "POST") {
        const chunks = []; let size = 0;
        for await (const c of req) { size += c.length;
          if (size > 1_000_000) return json(res, 413, { error: "Body too large" });
          chunks.push(c); }
        init.body = Buffer.concat(chunks);
        init.headers["content-type"] =
          req.headers["content-type"] || "application/x-www-form-urlencoded";
      }
      const upstream = await fetch(target, init);
      res.writeHead(upstream.status, {
        "content-type": upstream.headers.get("content-type") || "application/json",
      });
      return res.end(Buffer.from(await upstream.arrayBuffer()));
    }
    const file = path === "/" ? "index.html" : decodeURIComponent(path.slice(1));
    const full = normalize(join(root, file));
    const rootNorm = normalize(root).replace(/\/$/, "");
    if (!full.startsWith(rootNorm + sep))
      return json(res, 403, { error: "Forbidden" });
    const data = await readFile(full);
    res.writeHead(200, { "content-type": types[extname(file)] || "text/plain" });
    res.end(data);
  } catch (e) {
    const codes = e.response?.data?.extras?.result_codes;
    json(res, e.code === "ENOENT" ? 404 : 400,
      { error: codes ? JSON.stringify(codes) : e.message });
  }
}).listen(4173, "127.0.0.1", () => console.log(
  `Starflow at http://localhost:4173 (sponsor ${sponsor?.publicKey() || "NOT CONFIGURED"})`));

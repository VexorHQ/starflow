// Round 2 setup: Starflow sponsor + FLOW demo asset + DEX liquidity (testnet).
//
// - Sponsor account: pays reserves (sponsored) and fees (fee-bump) so new
//   Starflow users never touch Friendbot or buy gas. On testnet the sponsor
//   itself is Friendbot-funded once; in production it would hold real XLM.
// - FLOW: demo asset issued by the sponsor, so Creator tips can settle
//   XLM -> FLOW through a real path payment.
// - Market maker: holds FLOW and posts a sell offer (FLOW for XLM) so the
//   path payment has live testnet liquidity to route through.
//
// Secrets live in .env.local (git-ignored, mode 600). Public details land
// in asset.json. Re-running reuses the same accounts.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import * as S from "@stellar/stellar-sdk";

const horizon = new S.Horizon.Server("https://horizon-testnet.stellar.org");
const env = existsSync(".env.local") ? readFileSync(".env.local", "utf8") : "";
const get = (k) => env.match(new RegExp(`${k}=(\\S+)`))?.[1];

function loadOrCreate(key) {
  const secret = get(key);
  if (secret) return { kp: S.Keypair.fromSecret(secret), fresh: false };
  const kp = S.Keypair.random();
  writeFileSync(".env.local", `${key}=${kp.secret()}\n`, { flag: "a", mode: 0o600 });
  return { kp, fresh: true };
}

async function ensureFunded(kp, label) {
  try {
    await horizon.loadAccount(kp.publicKey());
    console.log(`${label} already funded:`, kp.publicKey());
  } catch {
    const res = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
    if (!res.ok) throw new Error(`Friendbot failed for ${label}: ${res.status}`);
    console.log(`${label} funded via Friendbot:`, kp.publicKey());
  }
}

async function submit(kp, ops, label) {
  const account = await horizon.loadAccount(kp.publicKey());
  const builder = new S.TransactionBuilder(account, {
    fee: S.BASE_FEE, networkPassphrase: S.Networks.TESTNET,
  });
  ops.forEach((op) => builder.addOperation(op));
  const tx = builder.setTimeout(120).build();
  tx.sign(kp);
  const res = await horizon.submitTransaction(tx);
  console.log(`${label}: ${res.hash}`);
  return res.hash;
}

const sponsor = loadOrCreate("SPONSOR_SECRET").kp;
const mm = loadOrCreate("MM_SECRET").kp;
await ensureFunded(sponsor, "Sponsor");
await ensureFunded(mm, "Market maker");

const FLOW = new S.Asset("FLOW", sponsor.publicKey());
const mmAcct = await horizon.loadAccount(mm.publicKey());
const hasTrust = mmAcct.balances.some(
  (b) => b.asset_code === "FLOW" && b.asset_issuer === sponsor.publicKey());
const flowBal = Number(mmAcct.balances.find(
  (b) => b.asset_code === "FLOW" && b.asset_issuer === sponsor.publicKey())?.balance || 0);

const txs = {};
if (!hasTrust) {
  txs.trustline = await submit(mm, [S.Operation.changeTrust({ asset: FLOW })], "MM trustline FLOW");
}
if (flowBal < 10000) {
  txs.issue = await submit(sponsor, [S.Operation.payment({
    destination: mm.publicKey(), asset: FLOW, amount: "100000",
  })], "Issue 100000 FLOW to MM");
}
// Sell offer: 50,000 FLOW at 0.5 XLM each. Refreshing replaces the offer
// only if none is open, so re-runs do not stack duplicates.
const offers = await horizon.offers().forAccount(mm.publicKey()).call();
const open = offers.records.find((o) => o.selling.asset_code === "FLOW");
if (!open) {
  txs.offer = await submit(mm, [S.Operation.manageSellOffer({
    selling: FLOW, buying: S.Asset.native(), amount: "50000", price: "0.5",
  })], "MM sell offer 50000 FLOW @ 0.5 XLM");
} else {
  console.log("MM sell offer already open:", open.id, open.amount, "FLOW @", open.price);
}

const sponsorAcct = await horizon.loadAccount(sponsor.publicKey());
const asset = {
  network: "testnet",
  sponsor: sponsor.publicKey(),
  sponsorBalanceXlm: sponsorAcct.balances.find((b) => b.asset_type === "native").balance,
  flowAsset: { code: "FLOW", issuer: sponsor.publicKey() },
  marketMaker: mm.publicKey(),
  offerPriceXlmPerFlow: "0.5",
  setupTxs: txs,
  updatedAt: new Date().toISOString(),
};
writeFileSync("asset.json", JSON.stringify(asset, null, 2) + "\n");
console.log(JSON.stringify(asset, null, 2));

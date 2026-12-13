// Prove expiring claim links on live testnet: sender locks 3 XLM
// with recipient predicate before-relative-time(5s) and sender
// predicate NOT(before-relative-time(5s)); after expiry the sender
// reclaims. Friendbot funds the throwaway sender; testnet only.
import * as StellarSdk from "@stellar/stellar-sdk";

const horizon = new StellarSdk.Horizon.Server(
  "https://horizon-testnet.stellar.org");
const sender = StellarSdk.Keypair.random();
const claimant = StellarSdk.Keypair.random();
await fetch(`https://friendbot.stellar.org/?addr=${sender.publicKey()}`);
async function submit(ops) {
  const acct = await horizon.loadAccount(sender.publicKey());
  const tx = new StellarSdk.TransactionBuilder(acct, {
    fee: StellarSdk.BASE_FEE,
    networkPassphrase: StellarSdk.Networks.TESTNET,
  });
  ops.forEach((op) => tx.addOperation(op));
  const built = tx.setTimeout(60).build();
  built.sign(sender);
  return horizon.submitTransaction(built);
}
const before = Number((await horizon.loadAccount(sender.publicKey()))
  .balances.find((b) => b.asset_type === "native").balance);
const res = await submit([StellarSdk.Operation.createClaimableBalance({
  asset: StellarSdk.Asset.native(), amount: "3",
  claimants: [
    new StellarSdk.Claimant(claimant.publicKey(),
      StellarSdk.Claimant.predicateBeforeRelativeTime("5")),
    new StellarSdk.Claimant(sender.publicKey(),
      StellarSdk.Claimant.predicateNot(
        StellarSdk.Claimant.predicateBeforeRelativeTime("5"))),
  ],
})]);
console.log("expiring claim created", res.hash);
await new Promise((r) => setTimeout(r, 9000));
const page = await horizon.claimableBalances()
  .claimant(sender.publicKey()).limit(10).call();
if (!page.records.length) throw new Error("no reclaimable balance found");
const reclaim = await submit([StellarSdk.Operation.claimClaimableBalance({
  balanceId: page.records[0].id })]);
const after = Number((await horizon.loadAccount(sender.publicKey()))
  .balances.find((b) => b.asset_type === "native").balance);
console.log("reclaimed after expiry", reclaim.hash,
  "balance", before, "->", after);
if (after < before - 0.01) throw new Error("reclaim did not restore funds");
console.log("expiry-claim OK");

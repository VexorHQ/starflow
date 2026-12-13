// Verify the public static demo path end-to-end on testnet, mirroring
// frontend/index.html fallback logic: Friendbot onboarding + FLOW
// trustline + on-chain username, pay-to-claim-link, claim. Testnet only.
import * as S from "@stellar/stellar-sdk";
const horizon = new S.Horizon.Server("https://horizon-testnet.stellar.org");
const rpc = new S.rpc.Server("https://soroban-testnet.stellar.org");
const REGISTRY = "CCYQ2DO2UKIKWJCO4LIHMAWVACGXUA2O3GFRAKAE5F7SGGSGPP5YAWFF";
const FLOW = new S.Asset("FLOW", "GBSWPQH7EAGW334VLMBK26UOJGZAES56TEKX7PZY7KZITYY4B5FRK2M3");
const suffix = Date.now().toString(16).slice(-5);
async function onboard(kp) {
  const fb = await fetch("https://friendbot.stellar.org/?addr=" + kp.publicKey());
  if (!fb.ok) throw new Error("friendbot " + fb.status);
  const acct = await horizon.loadAccount(kp.publicKey());
  const tx = new S.TransactionBuilder(acct, { fee: S.BASE_FEE, networkPassphrase: S.Networks.TESTNET })
    .addOperation(S.Operation.changeTrust({ asset: FLOW })).setTimeout(180).build();
  tx.sign(kp); return (await horizon.submitTransaction(tx)).hash;
}
async function register(name, kp) {
  const acct = await rpc.getAccount(kp.publicKey());
  const tx = new S.TransactionBuilder(acct, { fee: "1000000", networkPassphrase: S.Networks.TESTNET })
    .addOperation(new S.Contract(REGISTRY).call("register",
      S.nativeToScVal(name, { type: "string" }),
      S.nativeToScVal(kp.publicKey(), { type: "address" })))
    .setTimeout(180).build();
  const sim = await rpc.simulateTransaction(tx);
  if (S.rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  const prep = S.rpc.assembleTransaction(tx, sim).build(); prep.sign(kp);
  return (await horizon.submitTransaction(prep)).hash;
}
const alice = S.Keypair.random(), bob = S.Keypair.random();
const aName = "live_alice_" + suffix, bName = "live_bob_" + suffix;
console.log("[ok] alice onboard", await onboard(alice));
console.log("[ok] alice register @" + aName, await register(aName, alice));
// Pay 7 XLM to unknown @bob as claimable balance (claim link secret = bob)
const acct = await horizon.loadAccount(alice.publicKey());
const payTx = new S.TransactionBuilder(acct, { fee: S.BASE_FEE, networkPassphrase: S.Networks.TESTNET })
  .addOperation(S.Operation.createClaimableBalance({
    asset: S.Asset.native(), amount: "7",
    claimants: [new S.Claimant(bob.publicKey(), S.Claimant.predicateUnconditional())],
  })).setTimeout(180).build();
payTx.sign(alice);
console.log("[ok] pay claimable 7 XLM", (await horizon.submitTransaction(payTx)).hash);
console.log("[ok] bob onboard", await onboard(bob));
console.log("[ok] bob register @" + bName, await register(bName, bob));
const page = await horizon.claimableBalances().claimant(bob.publicKey()).call();
const bAcct = await horizon.loadAccount(bob.publicKey());
const claimTx = new S.TransactionBuilder(bAcct, { fee: S.BASE_FEE, networkPassphrase: S.Networks.TESTNET })
  .addOperation(S.Operation.claimClaimableBalance({ balanceId: page.records[0].id }))
  .setTimeout(180).build();
claimTx.sign(bob);
console.log("[ok] bob claim", (await horizon.submitTransaction(claimTx)).hash);
const bal = (await horizon.loadAccount(bob.publicKey())).balances.find(b => b.asset_type === "native");
console.log("[ok] bob balance", bal.balance, "XLM (10000 Friendbot + 7 claimed - fees)");

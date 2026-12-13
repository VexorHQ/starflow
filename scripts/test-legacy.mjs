import * as S from "@stellar/stellar-sdk";
const horizon = new S.Horizon.Server("https://horizon-testnet.stellar.org");
const owner = S.Keypair.random(), heir = S.Keypair.random();
for (const kp of [owner, heir]) {
  const r = await fetch("https://friendbot.stellar.org/?addr=" + kp.publicKey());
  if (!r.ok) throw new Error("friendbot " + r.status);
}
async function submit(kp, ops) {
  const acct = await horizon.loadAccount(kp.publicKey());
  const b = new S.TransactionBuilder(acct, { fee: S.BASE_FEE, networkPassphrase: S.Networks.TESTNET });
  ops.forEach(o => b.addOperation(o));
  const tx = b.setTimeout(180).build(); tx.sign(kp);
  return horizon.submitTransaction(tx);
}
const unlock = Math.floor(Date.now()/1000) + 25;
const res = await submit(owner, [S.Operation.createClaimableBalance({
  asset: S.Asset.native(), amount: "2",
  claimants: [
    new S.Claimant(heir.publicKey(), S.Claimant.predicateNot(
      S.Claimant.predicateBeforeAbsoluteTime(String(unlock)))),
    new S.Claimant(owner.publicKey(), S.Claimant.predicateUnconditional()),
  ]})]);
console.log("legacy locked", res.hash);
const page = await horizon.claimableBalances().claimant(heir.publicKey()).call();
const bal = page.records[0];
console.log("balance id", bal.id, "amount", bal.amount);
try {
  await submit(heir, [S.Operation.claimClaimableBalance({ balanceId: bal.id })]);
  console.log("EARLY CLAIM SUCCEEDED - BUG"); process.exit(1);
} catch (e) {
  console.log("early claim rejected as expected:",
    JSON.stringify(e.response?.data?.extras?.result_codes || e.message));
}
const wait = unlock*1000 - Date.now() + 4000;
console.log("waiting", Math.round(wait/1000), "s for unlock");
await new Promise(r => setTimeout(r, wait));
const before = Number((await horizon.loadAccount(heir.publicKey())).balances[0].balance);
const claim = await submit(heir, [S.Operation.claimClaimableBalance({ balanceId: bal.id })]);
const after = Number((await horizon.loadAccount(heir.publicKey())).balances[0].balance);
console.log("claimed", claim.hash, "heir", before, "->", after);
if (after - before < 1.99) { console.log("AMOUNT BUG"); process.exit(1); }
console.log("LEGACY OK");

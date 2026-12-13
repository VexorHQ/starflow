// Round-2 end-to-end smoke test against the local sponsor service + testnet.
// Mirrors the browser flows exactly: sponsored onboarding (no Friendbot for
// users), on-chain username registration, fee-bumped payment to an unknown
// username, claim-link redemption by a brand-new sponsored account, and an
// XLM -> FLOW path-payment tip. Prints every tx hash as evidence.
import * as S from "@stellar/stellar-sdk";

const BASE = process.env.STARFLOW_BASE || "http://localhost:4173";
const horizon = new S.Horizon.Server("https://horizon-testnet.stellar.org");
const rpcServer = new S.rpc.Server("https://soroban-testnet.stellar.org");
const suffix = Math.floor(Date.now() / 1000).toString(36).slice(-5);
const aliceName = `alice_${suffix}`;
const bobName = `bob_${suffix}`;
const evidence = {};

const config = await (await fetch(`${BASE}/api/config`)).json();
console.log("Config:", JSON.stringify(config));
const FLOW = new S.Asset(config.flowAsset.code, config.flowAsset.issuer);

async function feebump(tx) {
  const r = await fetch(`${BASE}/api/feebump`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ xdr: tx.toXDR() }),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(`feebump: ${data.error}`);
  return data.hash;
}
async function onboard(kp, seedXlm) {
  const r = await fetch(`${BASE}/api/onboard`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ publicKey: kp.publicKey(), seedXlm }),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(`onboard: ${data.error}`);
  if (data.exists) return null;
  const tx = S.TransactionBuilder.fromXDR(data.xdr, S.Networks.TESTNET);
  tx.sign(kp);
  return (await horizon.submitTransaction(tx)).hash;
}
async function invoke(contractId, fn, args, kp) {
  const account = await rpcServer.getAccount(kp.publicKey());
  const tx = new S.TransactionBuilder(account, {
    fee: "1000000", networkPassphrase: S.Networks.TESTNET,
  }).addOperation(new S.Contract(contractId).call(fn, ...args)).setTimeout(180).build();
  const sim = await rpcServer.simulateTransaction(tx);
  if (S.rpc.Api.isSimulationError(sim)) throw new Error(`${fn} sim: ${sim.error}`);
  const prepared = S.rpc.assembleTransaction(tx, sim).build();
  prepared.sign(kp);
  return { hash: await feebump(prepared), value: sim.result?.retval };
}
async function resolve(username, sourceKp) {
  const account = await rpcServer.getAccount(sourceKp.publicKey());
  const tx = new S.TransactionBuilder(account, {
    fee: "1000000", networkPassphrase: S.Networks.TESTNET,
  }).addOperation(new S.Contract(config.registryContract).call("resolve",
    S.nativeToScVal(username, { type: "string" }))).setTimeout(120).build();
  const sim = await rpcServer.simulateTransaction(tx);
  if (S.rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return S.scValToNative(sim.result.retval);
}
async function submitOps(kp, ops) {
  const account = await horizon.loadAccount(kp.publicKey());
  const builder = new S.TransactionBuilder(account, {
    fee: S.BASE_FEE, networkPassphrase: S.Networks.TESTNET,
  });
  ops.forEach((op) => builder.addOperation(op));
  const tx = builder.setTimeout(180).build();
  tx.sign(kp);
  return feebump(tx);
}
const balances = async (addr) => {
  const a = await horizon.loadAccount(addr);
  return Object.fromEntries(a.balances.map((b) =>
    [b.asset_code || "XLM", b.balance]));
};

// 1. Alice onboards sponsored (seed 100) + registers username on-chain.
const alice = S.Keypair.random();
evidence.aliceOnboardTx = await onboard(alice, 100);
evidence.aliceRegisterTx = (await invoke(config.registryContract, "register", [
  S.nativeToScVal(aliceName, { type: "string" }),
  S.nativeToScVal(alice.publicKey(), { type: "address" }),
], alice)).hash;
console.log(`@${aliceName} onboard+register done, balances:`, await balances(alice.publicKey()));
const resolved = await resolve(aliceName, alice);
if (resolved !== alice.publicKey()) throw new Error("registry resolve mismatch");
console.log(`Registry resolve @${aliceName} -> ${resolved} OK`);

// 2. Alice pays unknown @bob: claimable balance, fee-bumped.
const claimKp = S.Keypair.random();
evidence.payClaimableTx = await submitOps(alice, [
  S.Operation.createClaimableBalance({
    asset: S.Asset.native(), amount: "25",
    claimants: [new S.Claimant(claimKp.publicKey(), S.Claimant.predicateUnconditional())],
  }),
]);
console.log(`Claimable 25 XLM for @${bobName}: ${evidence.payClaimableTx}`);

// 3. Bob redeems the link: sponsored account (seed 0), register, claim.
evidence.bobOnboardTx = await onboard(claimKp, 0);
const bobBefore = await balances(claimKp.publicKey());
console.log(`@${bobName} sponsored account before claim (expect 0 XLM):`, bobBefore);
evidence.bobRegisterTx = (await invoke(config.registryContract, "register", [
  S.nativeToScVal(bobName, { type: "string" }),
  S.nativeToScVal(claimKp.publicKey(), { type: "address" }),
], claimKp)).hash;
const waiting = await horizon.claimableBalances().claimant(claimKp.publicKey()).call();
if (!waiting.records.length) throw new Error("no claimable balance waiting for bob");
evidence.bobClaimTx = await submitOps(claimKp, waiting.records.map((r) =>
  S.Operation.claimClaimableBalance({ balanceId: r.id })));
console.log(`@${bobName} claimed, balances:`, await balances(claimKp.publicKey()));

// 4. Bob tips Alice: pays 5 XLM, Alice receives FLOW via path payment.
const paths = await horizon.strictSendPaths(S.Asset.native(), "5", [FLOW]).call();
if (!paths.records.length) throw new Error("no XLM->FLOW path");
const best = paths.records[0];
console.log(`Path quote: 5 XLM -> ${best.destination_amount} FLOW`);
evidence.tipTx = await submitOps(claimKp, [S.Operation.pathPaymentStrictSend({
  sendAsset: S.Asset.native(), sendAmount: "5",
  destination: alice.publicKey(), destAsset: FLOW,
  destMin: (Number(best.destination_amount) * 0.99).toFixed(7),
  path: (best.path || []).map((a) => a.asset_type === "native"
    ? S.Asset.native() : new S.Asset(a.asset_code, a.asset_issuer)),
})]);
console.log(`Tip done. @${aliceName} balances:`, await balances(alice.publicKey()));
console.log(`@${bobName} balances:`, await balances(claimKp.publicKey()));

console.log("\nEVIDENCE " + JSON.stringify({
  alice: aliceName, bob: bobName, ...evidence,
}, null, 2));

// End-to-end escrow smoke test on testnet: create + release 10 XLM.
import { readFileSync } from "node:fs";
import * as S from "@stellar/stellar-sdk";

const { contractId } = JSON.parse(readFileSync("deployment.json", "utf8"));
const secret = readFileSync(".env.local", "utf8").match(/DEPLOYER_SECRET=(\S+)/)[1];
const depositor = S.Keypair.fromSecret(secret);
const beneficiary = S.Keypair.random();
await fetch(`https://friendbot.stellar.org/?addr=${beneficiary.publicKey()}`);
console.log("Beneficiary:", beneficiary.publicKey());

const rpcServer = new S.rpc.Server("https://soroban-testnet.stellar.org");
const horizon = new S.Horizon.Server("https://horizon-testnet.stellar.org");
const NATIVE_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

async function invoke(fn, args) {
  const account = await rpcServer.getAccount(depositor.publicKey());
  const contract = new S.Contract(contractId);
  const tx = new S.TransactionBuilder(account, {
    fee: "1000000", networkPassphrase: S.Networks.TESTNET,
  }).addOperation(contract.call(fn, ...args)).setTimeout(120).build();
  const sim = await rpcServer.simulateTransaction(tx);
  if (S.rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  const prepared = S.rpc.assembleTransaction(tx, sim).build();
  prepared.sign(depositor);
  const sent = await rpcServer.sendTransaction(prepared);
  let r = await rpcServer.getTransaction(sent.hash);
  for (let i = 0; i < 30 && r.status === "NOT_FOUND"; i++) {
    await new Promise((res) => setTimeout(res, 2000));
    r = await rpcServer.getTransaction(sent.hash);
  }
  if (r.status !== "SUCCESS") throw new Error(`${fn} ${r.status}`);
  console.log(fn, sent.hash, "->", S.scValToNative(r.returnValue));
  return S.scValToNative(r.returnValue);
}

const deadline = Math.floor(Date.now() / 1000) + 7 * 86400;
const id = await invoke("create", [
  S.nativeToScVal(depositor.publicKey(), { type: "address" }),
  S.nativeToScVal(beneficiary.publicKey(), { type: "address" }),
  S.nativeToScVal(NATIVE_SAC, { type: "address" }),
  S.nativeToScVal(100_000_000n, { type: "i128" }), // 10 XLM
  S.nativeToScVal(BigInt(deadline), { type: "u64" }),
]);
await invoke("release", [S.nativeToScVal(BigInt(id), { type: "u64" })]);
const acct = await horizon.loadAccount(beneficiary.publicKey());
console.log("Beneficiary balance:",
  acct.balances.find((b) => b.asset_type === "native").balance, "XLM (10000 friendbot + 10 escrow)");

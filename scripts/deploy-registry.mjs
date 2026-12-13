// Deploy the Starflow username registry to Stellar testnet.
// Reuses the round-1 deployer in .env.local; merges registry details into
// deployment.json without dropping the escrow deployment.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import {
  Keypair, Networks, TransactionBuilder, Operation, Address,
  rpc, hash, scValToNative,
} from "@stellar/stellar-sdk";

const server = new rpc.Server("https://soroban-testnet.stellar.org");
const wasmPath = process.argv[2] ||
  "contracts/registry/target/wasm32v1-none/release/starflow_registry.wasm";

const secret = readFileSync(".env.local", "utf8").match(/DEPLOYER_SECRET=(\S+)/)[1];
const deployer = Keypair.fromSecret(secret);
console.log("Deployer:", deployer.publicKey());

async function submit(op, label) {
  const account = await server.getAccount(deployer.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: "1000000", networkPassphrase: Networks.TESTNET,
  }).addOperation(op).setTimeout(120).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${label} sim failed: ${sim.error}`);
  const prepared = rpc.assembleTransaction(tx, sim).build();
  prepared.sign(deployer);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") throw new Error(`${label} send failed`);
  let result = await server.getTransaction(sent.hash);
  for (let i = 0; i < 30 && result.status === "NOT_FOUND"; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    result = await server.getTransaction(sent.hash);
  }
  if (result.status !== "SUCCESS") throw new Error(`${label} tx ${sent.hash} ${result.status}`);
  console.log(`${label}: ${sent.hash}`);
  return { hash: sent.hash, result };
}

const wasm = readFileSync(wasmPath);
console.log(`WASM ${wasmPath}: ${wasm.length} bytes`);
const upload = await submit(Operation.uploadContractWasm({ wasm }), "Upload registry WASM");
const create = await submit(
  Operation.createCustomContract({
    address: new Address(deployer.publicKey()),
    wasmHash: hash(wasm),
    salt: hash(Buffer.from(`starflow-registry-${Date.now()}`)),
  }),
  "Create registry contract",
);
const contractId = scValToNative(create.result.returnValue);
console.log("Registry contract ID:", contractId);

const deployment = existsSync("deployment.json")
  ? JSON.parse(readFileSync("deployment.json", "utf8")) : {};
deployment.registry = {
  contractId,
  uploadTx: upload.hash,
  createTx: create.hash,
  deployedAt: new Date().toISOString(),
};
writeFileSync("deployment.json", JSON.stringify(deployment, null, 2) + "\n");
console.log(JSON.stringify(deployment, null, 2));

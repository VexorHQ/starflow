// Deploy the Starflow escrow contract to Stellar testnet.
// Usage: node scripts/deploy-escrow.mjs [path-to-wasm]
// Creates (or reuses) a testnet deployer in .env.local, funds it via
// Friendbot, uploads the WASM and creates the contract instance via
// Soroban RPC. Writes deployment.json with the contract id + tx hashes.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import {
  Keypair, Networks, TransactionBuilder, Operation, Address,
  rpc, hash, scValToNative,
} from "@stellar/stellar-sdk";

const RPC_URL = "https://soroban-testnet.stellar.org";
const PASSPHRASE = Networks.TESTNET;
const wasmPath =
  process.argv[2] ||
  "contracts/escrow/target/wasm32v1-none/release/starflow_escrow.wasm";

let secret;
if (existsSync(".env.local")) {
  secret = readFileSync(".env.local", "utf8").match(/DEPLOYER_SECRET=(\S+)/)?.[1];
}
const deployer = secret ? Keypair.fromSecret(secret) : Keypair.random();
if (!secret) {
  writeFileSync(".env.local", `DEPLOYER_SECRET=${deployer.secret()}\n`, { mode: 0o600 });
}
console.log("Deployer:", deployer.publicKey());

const server = new rpc.Server(RPC_URL);
let account;
try {
  account = await server.getAccount(deployer.publicKey());
} catch {
  console.log("Funding via Friendbot...");
  const res = await fetch(
    `https://friendbot.stellar.org/?addr=${deployer.publicKey()}`
  );
  if (!res.ok) throw new Error(`Friendbot failed: ${res.status}`);
  account = await server.getAccount(deployer.publicKey());
}

async function submit(op, label) {
  account = await server.getAccount(deployer.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: "1000000",
    networkPassphrase: PASSPHRASE,
  })
    .addOperation(op)
    .setTimeout(120)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`${label} simulation failed: ${sim.error}`);
  }
  const prepared = rpc.assembleTransaction(tx, sim).build();
  prepared.sign(deployer);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new Error(`${label} send failed: ${JSON.stringify(sent.errorResult)}`);
  }
  let result = await server.getTransaction(sent.hash);
  for (let i = 0; i < 30 && result.status === "NOT_FOUND"; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    result = await server.getTransaction(sent.hash);
  }
  if (result.status !== "SUCCESS") {
    throw new Error(`${label} tx ${sent.hash} status ${result.status}`);
  }
  console.log(`${label}: ${sent.hash}`);
  return { hash: sent.hash, result };
}

const wasm = readFileSync(wasmPath);
console.log(`WASM ${wasmPath}: ${wasm.length} bytes`);
const upload = await submit(Operation.uploadContractWasm({ wasm }), "Upload WASM");
const wasmHash = hash(wasm);

const salt = hash(Buffer.from(`starflow-escrow-${Date.now()}`));
const create = await submit(
  Operation.createCustomContract({
    address: new Address(deployer.publicKey()),
    wasmHash,
    salt,
  }),
  "Create contract"
);
const contractId = scValToNative(create.result.returnValue);
console.log("Contract ID:", contractId);

const deployment = {
  ...(existsSync("deployment.json")
    ? JSON.parse(readFileSync("deployment.json", "utf8")) : {}),
  network: "testnet",
  contractId,
  deployer: deployer.publicKey(),
  uploadTx: upload.hash,
  createTx: create.hash,
  deployedAt: new Date().toISOString(),
};
writeFileSync("deployment.json", JSON.stringify(deployment, null, 2) + "\n");
console.log(JSON.stringify(deployment, null, 2));

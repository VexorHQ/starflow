// Live check: new contract protections reject bad calls (simulation only, no tx sent).
import {Keypair,Networks,TransactionBuilder,Operation,Address,nativeToScVal,rpc,Contract} from "@stellar/stellar-sdk";
import {readFileSync} from "node:fs";
const dep=JSON.parse(readFileSync("deployment.json","utf8"));
const server=new rpc.Server("https://soroban-testnet.stellar.org");
const kp=Keypair.random();
await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
const acct=await server.getAccount(kp.publicKey());
const me=new Address(kp.publicKey()).toScVal();
const sac=new Address("CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC").toScVal();
const deadline=nativeToScVal(BigInt(Math.floor(Date.now()/1000)+86400),{type:"u64"});
async function sim(label,contract,fn,args){
 const tx=new TransactionBuilder(acct,{fee:"1000000",networkPassphrase:Networks.TESTNET})
  .addOperation(new Contract(contract).call(fn,...args)).setTimeout(60).build();
 const r=await server.simulateTransaction(tx);
 console.log(label, rpc.Api.isSimulationError(r)?"REJECTED (expected)":"ALLOWED (UNEXPECTED)", rpc.Api.isSimulationError(r)?String(r.error).slice(0,120):"");
}
await sim("registry uppercase",dep.registry.contractId,"register",[nativeToScVal("Maya",{type:"string"}),me]);
await sim("escrow self-beneficiary",dep.contractId,"create",[me,me,sac,nativeToScVal(10000000n,{type:"i128"}),deadline]);
const other=new Address(Keypair.random().publicKey()).toScVal();
await sim("escrow-v2 arbiter=depositor",dep.escrowV2.contractId,"create_milestones",
 [me,other,me,sac,nativeToScVal([nativeToScVal(10000000n,{type:"i128"})]),deadline]);

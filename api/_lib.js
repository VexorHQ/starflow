import * as S from "@stellar/stellar-sdk";
export const horizon = new S.Horizon.Server("https://horizon-testnet.stellar.org");
export const sponsor = process.env.SPONSOR_SECRET ? S.Keypair.fromSecret(process.env.SPONSOR_SECRET) : null;
export const CONFIG = {
  escrowContract: "CALNRBNJJBC7BLJMN2NOBXZ6HLVC65E55DYRJP3QHBKUJSP6QDB7SN4T",
  escrowV2Contract: "CCJODIBNMBAOMNKV6KMG2FZBQ3KLYFKV2WGMMRA4DHATYVBSVEKQPP27",
  registryContract: "CCZS7EJJLSSQ4TBE4JN7NE2BBKJXGS7Q2HV3WBGCUOPBLPLZP4U6FRK2",
  profileContract: "CC2IIKDS7POOTVBIUKQNQNNK3ER2NKWR4Z4B4RMY2V5I2OUS67URYTG2",
};
import asset from "../asset.json" with { type: "json" };
export const flowAsset = asset.flowAsset;
export const usdcAsset = asset.usdcAsset;
// Basic per-IP rate limit (per warm instance): onboard 5/hr, feebump 30/hr.
const hits = new Map();
export function rateLimit(req, bucket, max) {
  const ip = (req.headers["x-forwarded-for"] || "unknown").split(",")[0].trim();
  const key = bucket + ":" + ip, now = Date.now();
  const arr = (hits.get(key) || []).filter(t => now - t < 3600_000);
  if (arr.length >= max) return false;
  arr.push(now); hits.set(key, arr); return true;
}
export function fail(res, e) {
  const codes = e.response?.data?.extras?.result_codes;
  res.status(400).json({ error: codes ? JSON.stringify(codes) : e.message });
}
export { S };
export async function submitWithPoll(tx) {
  try { return (await horizon.submitTransaction(tx)).hash; }
  catch (e) {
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

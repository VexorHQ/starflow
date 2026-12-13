import * as S from "@stellar/stellar-sdk";
export const horizon = new S.Horizon.Server("https://horizon-testnet.stellar.org");
export const sponsor = process.env.SPONSOR_SECRET ? S.Keypair.fromSecret(process.env.SPONSOR_SECRET) : null;
export const CONFIG = {
  escrowContract: "CDHTM6JHKHK5OIXFBANMTWQASYX5IBB2C4VPH3TMARJTIBWVODUQ446K",
  escrowV2Contract: "CDBDAK55DTFA66X2QFVWLQFJRRI3WUC2WCHJL54ZQBPTZ2B2ZB6ANRZU",
  registryContract: "CCYQ2DO2UKIKWJCO4LIHMAWVACGXUA2O3GFRAKAE5F7SGGSGPP5YAWFF",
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

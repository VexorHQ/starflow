import { S, sponsor, rateLimit, fail, submitWithPoll } from "./_lib.js";
export default async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  if (!rateLimit(req, "feebump", 30)) return res.status(429).json({ error: "Rate limit: try again later" });
  try {
    if (!sponsor) throw new Error("Sponsor not configured");
    const inner = S.TransactionBuilder.fromXDR(req.body?.xdr, S.Networks.TESTNET);
    if (inner.source === sponsor.publicKey()) throw new Error("Sponsor cannot fee-bump itself");
    if (Number(inner.fee) > 2000000) throw new Error("Inner fee too high to sponsor");
    const bump = S.TransactionBuilder.buildFeeBumpTransaction(sponsor, String(Number(inner.fee) + 1000000), inner, S.Networks.TESTNET);
    bump.sign(sponsor);
    res.json({ hash: await submitWithPoll(bump), feePayer: sponsor.publicKey() });
  } catch (e) { fail(res, e); }
};

import { S, sponsor, rateLimit, fail, submitWithPoll } from "./_lib.js";
export default async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  if (!rateLimit(req, "feebump", 30)) return res.status(429).json({ error: "Rate limit: try again later" });
  try {
    if (!sponsor) throw new Error("Sponsor not configured");
    if (typeof req.body?.xdr !== "string" || req.body.xdr.length > 100000)
      throw new Error("Invalid transaction");
    const inner = S.TransactionBuilder.fromXDR(req.body.xdr, S.Networks.TESTNET);
    if (inner instanceof S.FeeBumpTransaction) throw new Error("Already fee-bumped");
    if (!inner.operations?.length || inner.operations.length > 100)
      throw new Error("Invalid operation count");
    if (inner.source === sponsor.publicKey()) throw new Error("Sponsor cannot fee-bump itself");
    if (inner.operations.some((op) => op.source === sponsor.publicKey()))
      throw new Error("Sponsor cannot be an operation source");
    if (Number(inner.fee) > 5000000) throw new Error("Inner fee too high to sponsor");
    const bump = S.TransactionBuilder.buildFeeBumpTransaction(sponsor, String(Number(inner.fee) + 2000000), inner, S.Networks.TESTNET);
    bump.sign(sponsor);
    res.json({ hash: await submitWithPoll(bump), feePayer: sponsor.publicKey() });
  } catch (e) { fail(res, e); }
};

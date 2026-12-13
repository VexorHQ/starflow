import { S, horizon, sponsor, rateLimit, fail } from "./_lib.js";
export default async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  if (!rateLimit(req, "feebump", 30)) return res.status(429).json({ error: "Rate limit: try again later" });
  try {
    if (!sponsor) throw new Error("Sponsor not configured");
    const inner = S.TransactionBuilder.fromXDR(req.body?.xdr, S.Networks.TESTNET);
    const bump = S.TransactionBuilder.buildFeeBumpTransaction(sponsor, String(Number(inner.fee) * 3 + 5000000), inner, S.Networks.TESTNET);
    bump.sign(sponsor);
    const r = await horizon.submitTransaction(bump);
    res.json({ hash: r.hash, feePayer: sponsor.publicKey() });
  } catch (e) { fail(res, e); }
};

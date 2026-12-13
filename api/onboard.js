import { S, horizon, sponsor, flowAsset, usdcAsset, rateLimit, fail } from "./_lib.js";
export default async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  if (!rateLimit(req, "onboard", 5)) return res.status(429).json({ error: "Rate limit: try again later" });
  try {
    if (!sponsor) throw new Error("Sponsor not configured");
    const { publicKey, seedXlm = 0 } = req.body || {};
    if (!S.StrKey.isValidEd25519PublicKey(publicKey)) throw new Error("Invalid public key");
    const seed = Number(seedXlm) === 100 ? 100 : 0; // only the two demo seeds
    try { await horizon.loadAccount(publicKey); return res.json({ exists: true }); } catch {}
    const account = await horizon.loadAccount(sponsor.publicKey());
    const b = new S.TransactionBuilder(account, { fee: S.BASE_FEE, networkPassphrase: S.Networks.TESTNET })
      .addOperation(S.Operation.beginSponsoringFutureReserves({ sponsoredId: publicKey }))
      .addOperation(S.Operation.createAccount({ destination: publicKey, startingBalance: "0" }))
      .addOperation(S.Operation.changeTrust({ asset: new S.Asset(flowAsset.code, flowAsset.issuer), source: publicKey }))
      .addOperation(S.Operation.changeTrust({ asset: new S.Asset(usdcAsset.code, usdcAsset.issuer), source: publicKey }))
      .addOperation(S.Operation.endSponsoringFutureReserves({ source: publicKey }));
    if (seed > 0) b.addOperation(S.Operation.payment({ destination: publicKey, asset: S.Asset.native(), amount: String(seed) }));
    const tx = b.setTimeout(180).build(); tx.sign(sponsor);
    res.json({ xdr: tx.toXDR(), sponsor: sponsor.publicKey(), seedXlm: seed });
  } catch (e) { fail(res, e); }
};

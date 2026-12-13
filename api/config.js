import { sponsor, CONFIG, flowAsset, usdcAsset } from "./_lib.js";
export default (req, res) => res.json({ network: "testnet", sponsor: sponsor?.publicKey() || null, ...CONFIG, flowAsset, usdcAsset });

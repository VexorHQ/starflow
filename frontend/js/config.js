// Network + deployment config. Fallbacks are the live testnet
// deployments (deployment.json / asset.json); the local sponsor service
// can override them via /api/config when it is running.
const StellarSdk = window.StellarSdk;
export const LOCAL = ["localhost","127.0.0.1"].includes(location.hostname);
export const HORIZON = LOCAL ? location.origin + "/horizon" : "https://horizon-testnet.stellar.org";
export const RPC_URL = LOCAL ? location.origin + "/rpc" : "https://soroban-testnet.stellar.org";
export const PASSPHRASE = StellarSdk.Networks.TESTNET;
export const NATIVE_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

// Filled from the local sponsor service (/api/config); fallbacks are the
// testnet deployments in deployment.json / asset.json.
export let CONFIG = {
  sponsor: "GBSWPQH7EAGW334VLMBK26UOJGZAES56TEKX7PZY7KZITYY4B5FRK2M3",
  escrowContract: "CALNRBNJJBC7BLJMN2NOBXZ6HLVC65E55DYRJP3QHBKUJSP6QDB7SN4T",
  escrowV2Contract: "CCJODIBNMBAOMNKV6KMG2FZBQ3KLYFKV2WGMMRA4DHATYVBSVEKQPP27",
  registryContract: "CCZS7EJJLSSQ4TBE4JN7NE2BBKJXGS7Q2HV3WBGCUOPBLPLZP4U6FRK2",
  profileContract: "CC2IIKDS7POOTVBIUKQNQNNK3ER2NKWR4Z4B4RMY2V5I2OUS67URYTG2",
  flowAsset: { code: "FLOW", issuer: "GBSWPQH7EAGW334VLMBK26UOJGZAES56TEKX7PZY7KZITYY4B5FRK2M3" },
  // Real testnet USDC (Circle issuer) — liquid on the testnet order book,
  // so tips/payroll can settle in an asset people already recognise.
  usdcAsset: { code: "USDC", issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5" },
};
try {
  const r = await fetch("/api/config");
  if (r.ok && String(r.headers.get("content-type") || "").includes("json"))
      CONFIG = { ...CONFIG, ...(await r.json().catch(() => ({}))) };
} catch { /* static hosting: fallbacks above, sponsor service unavailable */ }
export const FLOW = new StellarSdk.Asset(CONFIG.flowAsset.code, CONFIG.flowAsset.issuer);
export const USDC = new StellarSdk.Asset(CONFIG.usdcAsset.code, CONFIG.usdcAsset.issuer);
export const ASSETS = { XLM: StellarSdk.Asset.native(), FLOW, USDC };


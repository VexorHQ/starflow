// Passkey vault: WebAuthn PRF extension derives an AES-GCM key inside
// the authenticator ceremony, so the Stellar secret is stored only as
// ciphertext and unlocks with Face ID / fingerprint / security key.
// No server sees the PRF output. Browsers without PRF get an honest
// "not supported here" instead of a fake passkey.
const VAULT_KEY = "starflow-passkey-vault";
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export function passkeySupported() {
  return Boolean(window.PublicKeyCredential && navigator.credentials?.create);
}
export function hasPasskeyVault() {
  try { return Boolean(JSON.parse(localStorage.getItem(VAULT_KEY) || "null")); }
  catch { return false; }
}
async function prfKey(credId, salt) {
  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      allowCredentials: credId
        ? [{ type: "public-key", id: unb64(credId) }] : [],
      userVerification: "preferred",
      extensions: { prf: { eval: { first: salt } } },
    },
  });
  const out = assertion.getClientExtensionResults?.()?.prf?.results?.first;
  if (!out) throw new Error(
    "This passkey/browser does not support the PRF extension, so it " +
    "cannot encrypt your key. The passphrase backup still works.");
  return crypto.subtle.importKey("raw", out, "AES-GCM", false,
    ["encrypt", "decrypt"]);
}

export async function createPasskeyVault(me) {
  if (!passkeySupported())
    throw new Error("Passkeys are not available in this browser.");
  const userId = crypto.getRandomValues(new Uint8Array(16));
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: "Starflow", id: location.hostname },
      user: { id: userId, name: me.username, displayName: "@" + me.username },
      pubKeyCredParams: [{ type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 }],
      authenticatorSelection: { residentKey: "preferred",
        userVerification: "preferred" },
      extensions: { prf: {} },
    },
  });
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const key = await prfKey(b64(cred.rawId), salt);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key,
    new TextEncoder().encode(JSON.stringify(me)));
  localStorage.setItem(VAULT_KEY, JSON.stringify({
    credId: b64(cred.rawId), username: me.username,
    salt: b64(salt), iv: b64(iv), cipher: b64(cipher),
  }));
  return me.username;
}

export async function unlockPasskeyVault() {
  const vault = JSON.parse(localStorage.getItem(VAULT_KEY) || "null");
  if (!vault) throw new Error("No passkey vault on this device yet.");
  const key = await prfKey(vault.credId, unb64(vault.salt));
  let plain;
  try {
    plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(vault.iv) }, key, unb64(vault.cipher));
  } catch {
    throw new Error("Passkey unlocked, but the vault did not decrypt.");
  }
  return JSON.parse(new TextDecoder().decode(plain));
}

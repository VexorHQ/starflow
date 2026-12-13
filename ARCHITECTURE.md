# Starflow architecture

One username dashboard, four Soroban contracts, one sponsor service.
Everything below runs on Stellar testnet today; contract IDs are in
`deployment.json` and the README.

## Pieces

| Piece | Where | Job |
|---|---|---|
| Dashboard | `frontend/` (`index.html`, `styles.css`, `js/config.js`, `js/util.js`, `js/app.js`) | Single-page app, SDK bundled in `frontend/vendor/` (no CDN). Talks to Horizon + Soroban RPC directly, or through the sponsor service when hosted with it. |
| Registry | `contracts/registry` | Username → address. Owner-authorized registration, names unique, one name per account. |
| Profile | `contracts/profile` | On-chain settings per account: contacts, schedules, tiers, subscriptions, split rules, processed IDs. Browser is only a cache; settings merge on sign-in. |
| Escrow | `contracts/escrow` | Single-release escrow: create, release, refund after deadline. |
| Escrow v2 | `contracts/escrow-v2` | Milestone escrows in order, dispute freeze, arbiter resolution. |
| Sponsor service | `scripts/serve.mjs` locally, `api/` on Vercel | Sponsors reserves for new accounts and fee-bumps user transactions. Secret only in server env. Per-IP rate limits in the Vercel functions. |

## Money flows

- **Pay to a username** — resolve via registry, plain payment.
- **Pay someone with no account** — create a claimable balance whose only
  claimant is a fresh keypair; the claim link carries that secret in the URL
  fragment (never sent to a server). Opening it sponsors the account into
  existence, registers their username, and claims — fees covered.
- **Payroll** — one transaction, one claimable balance per person, so nobody
  needs an account or trustline before payday. FLOW rows convert by path
  payment; unregistered teammates get a FLOW claim link from the same tx.
- **Creator tip** — `pathPaymentStrictSend` over live DEX liquidity, quoted
  before confirm; the creator receives the asset they chose.
- **Split payout** — dashboard watches Horizon for new incoming tips and
  forwards the collaborator share; processed IDs live in the profile
  contract so two browsers cannot double-pay.
- **Reputation / analytics** — recomputed from Horizon operations plus both
  escrow contracts. No local activity log; anyone can recompute the score.

## Scheduler

Recurring payments, payroll schedules, subscription renewals and split
watching run from one locked tick every 15 seconds while the dashboard is
open, plus on tab refocus and reconnect, with backoff. Settings and
processed IDs are on-chain, so the schedule survives browsers — but it
still needs an open dashboard; a server scheduler is the known gap.

## Trust boundaries

- Escrow funds sit in the contract, never with Starflow.
- The sponsor can pay fees and reserves; it cannot move user funds.
- User keys live in browser local storage in this demo (see SECURITY.md).
- Tips/payroll settle in XLM, real testnet USDC (Circle issuer, live
  order-book liquidity), or FLOW, a demo asset with sponsor-provided
  liquidity. Production would route into mainnet USDC / local stablecoins.
- Account backup files are passphrase-encrypted (PBKDF2 + AES-GCM);
  passkey/PRF smart accounts are the production step beyond that.

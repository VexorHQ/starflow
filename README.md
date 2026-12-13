# Starflow

**Money that moves to people, not addresses.**

Starflow is a Stellar super-app built for Stellar Hacks: Full Orbit. Send money to a
username — the person on the other end needs no wallet, no crypto, and no gas, just a link.

**Live demo (Stellar testnet): https://vexorhq.github.io/starflow/frontend/**
Repo: https://github.com/VexorHQ/starflow

> Hosting note, honestly: the public demo is static GitHub Pages. There, onboarding
> falls back to Friendbot testnet funding and transactions submit directly. The real
> gasless path — sponsored reserves + sponsor fee-bump, secret only in hosting env,
> per-IP rate limits — is the sponsor service in `api/` (Vercel functions) and
> `scripts/serve.mjs` locally; it needs a host that runs it (Vercel project creation
> was forbidden for our connector on 2026-12-13, so that deploy is pending).

## Modules

- **Pay** — pay a username directly, or lock the money in a claimable balance and send a
  claim link to someone who has no account yet. The link secret *is* the claimant account:
  tapping it sponsors that account into existence, registers their chosen username
  on-chain, and claims the waiting money — fees covered.
- **Payroll** — one transaction pays a whole borderless team; each person receives a
  claimable balance, so nobody needs an account or trustline before payday.
- **Escrow** — funds lock in a Soroban contract (`contracts/escrow`). The depositor
  releases them when the work is done, or refunds after the deadline. Neither side
  trusts the other, or Starflow, with custody.
- **Creator** — tip in XLM; the creator receives FLOW (or XLM) through a Stellar path
  payment routed over live testnet DEX liquidity, quoted before you confirm.

One dashboard holds all of it: username onboarding, multi-asset balance, and a history
that shows people as usernames instead of 56-character addresses.

## How the gasless part actually works

A Starflow **sponsor service** (`scripts/serve.mjs`) holds a testnet sponsor account and:

1. **Sponsors reserves** for every new account (`beginSponsoringFutureReserves` →
   `createAccount` at 0 XLM → sponsored FLOW trustline → `endSponsoringFutureReserves`),
   so users start with no XLM and never buy gas. New senders are seeded 100 testnet XLM
   so they can transact immediately; claimants are seeded 0 and live off the claimed amount.
2. **Fee-bumps** every user transaction, so fees never touch user balances — verified:
   balances move by exactly the payment amount, to the stroop.

Usernames live in an on-chain **Soroban registry** (`contracts/registry`): registration
requires the owner's own authorization, names cannot be taken twice, and any client
resolves the same name to the same person. The dashboard resolves recipients, escrow
beneficiaries, and history names from the registry, not local storage.

The sponsor secret never leaves the server; the browser co-signs onboarding XDR and
hands over signed inner transactions for fee-bumping. The Stellar SDK is bundled locally
(`frontend/vendor/`) and Horizon/RPC go through a same-origin proxy, so the dashboard
has no CDN dependency.

## Honest status (testnet demo)

- Everything runs on **Stellar testnet**. No real value anywhere. The sponsor, deployer,
  and market-maker accounts were Friendbot-funded once; users never touch Friendbot.
- FLOW is a demo asset issued by the sponsor with a market-maker sell offer
  (50,000 FLOW @ 0.5 XLM) providing the path-payment liquidity. A production version
  would route into real assets (USDC, local stablecoins) instead.
- The sponsor service is a local demo process with no rate limiting or abuse controls;
  production would need both, plus a funded sponsor treasury.
- User keys live in browser local storage for the demo; production needs passkeys /
  smart accounts and account recovery.
- Roadmap, not built yet: Koperasi, Treasury, Credential, Market modules.

## Run it

```sh
npm install
node scripts/setup-asset.mjs   # sponsor + FLOW asset + DEX liquidity (once)
npm run serve                  # dashboard + sponsor service at http://localhost:4173
```

Contracts:

```sh
cd contracts/escrow   && cargo test && stellar contract build && cd ../..
cd contracts/registry && cargo test && stellar contract build && cd ../..
npm run deploy:escrow    # uploads WASM + creates the contract on testnet
npm run deploy:registry
```

Verification:

```sh
node scripts/smoke-round2.mjs        # sponsored onboard → register → claim → FLOW tip
PYTHONNOUSERSITE=0 python3 scripts/e2e-browser.py   # clicks the real dashboard
```

Deployment details (contract IDs, transaction hashes) land in `deployment.json` and
`asset.json`. Current testnet contracts:

- Escrow: `CDHTM6JHKHK5OIXFBANMTWQASYX5IBB2C4VPH3TMARJTIBWVODUQ446K`
- Registry: `CCYQ2DO2UKIKWJCO4LIHMAWVACGXUA2O3GFRAKAE5F7SGGSGPP5YAWFF`
- Sponsor / FLOW issuer: `GBSWPQH7EAGW334VLMBK26UOJGZAES56TEKX7PZY7KZITYY4B5FRK2M3`

Secrets stay in `.env.local` (git-ignored, mode 600).

## Skill → Perubahan

- `prd-before-build` → five PRD stages and explicit approval before any code.
- Gemini critique (via the project rule "ask Gemini when unsure") → simulated anchor
  dropped, escrow moved up the build order, four modules unified into one dashboard.
- `frontend-design` → night-sky identity (deep ink blue, star amber, serif display)
  instead of a generic SaaS card kit; copy written from the user's side.
- Round-2 self-review against the round-1 weakness list → Friendbot onboarding replaced
  by sponsored reserves + fee-bump, localStorage usernames replaced by the Soroban
  registry, claim landing completed into a full claim flow, XLM→XLM tip replaced by a
  real XLM→FLOW path payment, and the dashboard verified by clicking it in a browser.

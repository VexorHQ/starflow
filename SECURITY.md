# Security notes

Starflow is a Stellar **testnet** demo. No real value moves anywhere.
These notes state plainly where the demo stops and production would start.

## What is protected

- **Escrow custody** — funds lock in the Soroban contract; release, refund,
  milestone and arbiter paths are enforced on-chain and covered by cargo
  tests (escrow 4, escrow-v2 8).
- **Username ownership** — registry writes require the account owner's own
  authorization; a name cannot be registered twice or taken over.
- **Settings ownership** — profile contract writes are owner-authorized.
- **Sponsor secret** — lives only in server environment (`SPONSOR_SECRET`
  on the host, `.env.local` locally, git-ignored, mode 600). CI greps the
  repo for Stellar secret-key patterns on every push.
- **Claim and sign-in links** — secrets travel in the URL fragment, which
  browsers never send to servers, and are wiped from the address bar on
  arrival. They are bearer credentials: anyone holding the link holds the
  account. The UI says so.
- **Abuse limits** — the Vercel sponsor functions rate-limit per IP
  (onboard 5/hour, fee-bump 30/hour).

## Known gaps (demo, stated honestly)

- User keys are in browser local storage. Production needs passkeys /
  smart accounts and recovery; a stolen browser profile is a stolen account.
- The local sponsor process (`scripts/serve.mjs`) has no rate limiting;
  only the hosted `api/` functions do.
- The scheduler runs while a dashboard is open. A server scheduler would
  need its own signing policy and abuse controls.
- FLOW is issued by the sponsor with a single market-maker offer; price and
  liquidity are demo-grade.
- Contracts are unaudited hackathon code. Do not deploy to mainnet as-is.

## Reporting

Open an issue on https://github.com/VexorHQ/starflow — testnet only, so
please never paste a real secret key anywhere, including issues.

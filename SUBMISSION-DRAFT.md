# Starflow — DoraHacks Submission Draft (Stellar Hacks: Full Orbit)

> **STATUS: DRAFT — DO NOT SUBMIT YET.**
> Submission opens **14 Dec 2026, 23:00 WIB**. Nothing in this file is submitted.
> Submit only after Junes gives explicit ACC. Round 4: settings moved on-chain
> (profile contract), FLOW payroll claim links, automatic split payout, fully
> on-chain reputation, modern animated redesign. Video: the round-3 recording
> is NOT final — Junes decided 2026-12-13 the demo video is remade only after
> the project is truly finished and he says enough. Do not upload demo.mp4.
> Sections marked **[VERIFIED]** are backed by `README.md`, `deployment.json`,
> `asset.json`, and `e2e-results.json` as of 2026-12-13. Known weaknesses are
> stated plainly in "Honest status" — they stay in the pasted text.

---

## 1. Paste-ready fields

### Project name

```
Starflow
```

### Tagline

```
Money that moves to people, not addresses.
```

### One-liner (if the form asks for a short summary)

```
Send money to a username on Stellar — the person on the other end needs no
wallet, no crypto, and no gas, just a link.
```

### Category / track

```
Not named in README.md — do not guess. Check the live DoraHacks form when
submission opens (14 Dec 2026, 23:00 WIB) and pick the track that matches
payments / consumer apps, if such a track exists.
```

### Demo URL

```
https://vexorhq.github.io/starflow/frontend/
```

### Repository

```
https://github.com/VexorHQ/starflow
```

---

## 2. Description (English, paste-ready) — [VERIFIED] core

### The problem

Stellar is fast and cheap, but sending money still feels like sending it to a
machine. You copy a 56-character address and hope you pasted the right one.
The person receiving needs an account first, XLM for reserves and fees, and a
trustline before they can hold anything other than XLM. For a freelancer
paying a teammate, a creator receiving a tip, or anyone sending money to a
friend who has never touched crypto, that setup is the product — and most
people bounce off it.

### The solution

Starflow is a Stellar super-app where money moves to people, not addresses.
You pay a username. If that person has no account yet, the money waits in a
claimable balance and you send them one link. Opening the link sponsors their
account into existence, registers their chosen username on-chain, and claims
the waiting money — fees covered. Four modules share one dashboard:

- **Pay** — pay a username directly, or lock the money in a claimable balance
  and send a claim link (with a locally rendered QR code) to someone who has
  no account yet. The link secret *is* the claimant account: tapping it
  sponsors that account into existence, registers their chosen username
  on-chain, and claims the waiting money. Also payment-request links/QR
  anyone can pay in one tap, saved contacts, and recurring payments.
- **Payroll** — one transaction pays a whole borderless team; each person
  receives a claimable balance, so nobody needs an account or trustline before
  payday. Per-person asset column (XLM or FLOW — FLOW converts by path payment
  for registered teammates), payslips per employee (view + download as text),
  scheduled payroll runs, batch history, CSV import from a spreadsheet
  with per-line error reporting, and a live headcount/totals preview
  before sending.
- **Escrow** — funds lock in a Soroban contract. The depositor releases them
  when the work is done, or refunds after the deadline. Neither side trusts
  the other, or Starflow, with custody. Escrow v2 adds milestone escrows:
  staged releases in order, either party can raise a dispute that freezes
  releases, and a named arbiter decides who gets what is still locked.
- **Creator** — tip in XLM; the creator receives FLOW (or XLM) through a
  Stellar path payment routed over live testnet DEX liquidity, quoted before
  you confirm. Paid supporter tiers with subscribe links, subscriptions,
  split payout (a share of incoming tips forwarded to a collaborator, same
  asset), and creator analytics read from Horizon.
- **Reputation + Analytics** — one reputation score across modules (pay /
  payroll / escrow / creator completions plus on-chain movements) and a
  money-in/out dashboard with a per-module volume breakdown.

One dashboard holds all of it: username onboarding, multi-asset balance, and
a history that shows people as usernames instead of 56-character addresses,
with search, money-in/out filter, and CSV export for accounting.

### How the gasless part actually works

A Starflow sponsor service holds a testnet sponsor account and:

1. **Sponsors reserves** for every new account
   (`beginSponsoringFutureReserves` → `createAccount` at 0 XLM → sponsored
   FLOW trustline → `endSponsoringFutureReserves`), so users start with no XLM
   and never buy gas. New senders are seeded 100 testnet XLM so they can
   transact immediately; claimants are seeded 0 and live off the claimed
   amount.
2. **Fee-bumps** every user transaction, so fees never touch user balances —
   verified: balances move by exactly the payment amount, to the stroop.

Usernames live in an on-chain Soroban registry: registration requires the
owner's own authorization, names cannot be taken twice, and any client
resolves the same name to the same person. The dashboard resolves recipients,
escrow beneficiaries, and history names from the registry, not local storage.
The sponsor secret never leaves the server; the browser co-signs onboarding
XDR and hands over signed inner transactions for fee-bumping.

### On-chain proof (Stellar testnet)

Soroban contracts:

- Escrow contract: `CALNRBNJJBC7BLJMN2NOBXZ6HLVC65E55DYRJP3QHBKUJSP6QDB7SN4T`
  - WASM upload tx: `66054c55fc950343a49e5e3f0f2256007ec721a3441a5de9193afc20631f82f4`
  - Create tx: `b4887f2fa0ba34c6a9e7219c7571d9daaab64ae820b809d04e8d17de90341424`
- Escrow v2 contract (milestones + dispute + arbiter):
  `CCJODIBNMBAOMNKV6KMG2FZBQ3KLYFKV2WGMMRA4DHATYVBSVEKQPP27`
  - WASM upload tx: `9958dde4bb1c9bb31ec6c362037c42f9b7601cd8ee2f98013320884494d8cabe`
  - Create tx: `9a907cf6aaca2a3b5ff875bed0525836950597c7311b717aa6e3fbe039a1922a`
- Username registry contract: `CCZS7EJJLSSQ4TBE4JN7NE2BBKJXGS7Q2HV3WBGCUOPBLPLZP4U6FRK2`
  - WASM upload tx: `bddab63fd9625a03a09e86c18a30b22a6b79e9d42415c83886f3952efc677e42`
  - Create tx: `0e940878467e0c266ea69138e3cedd90a82f6f630c64f06f791f776d009e854c`
- Sponsor / FLOW issuer: `GBSWPQH7EAGW334VLMBK26UOJGZAES56TEKX7PZY7KZITYY4B5FRK2M3`
- FLOW asset setup txs (trustline / issue / DEX offer):
  - `22c444b33bd991dd4833698c1373b8ae3318eb334fd248c95787d7a0b836040e`
  - `da5c186e3d2ac58c5e4048ddc54c936cf7da5dcd35e409accffa2c631cddd774`
  - `129887495881253325c186f704b4670bbb6108de42e634559a2d9e1f8385765b`

Demo: https://vexorhq.github.io/starflow/frontend/
Repo: https://github.com/VexorHQ/starflow

### Honest status

Everything runs on Stellar testnet. No real value anywhere. FLOW is a demo
asset issued by the sponsor, with a market-maker sell offer (50,000 FLOW @
0.5 XLM) providing the path-payment liquidity; a production version would
route into real assets (USDC, local stablecoins) instead. User keys live in
browser local storage for the demo; production needs passkeys / smart
accounts and account recovery.

Hosting, honestly: the public demo is static GitHub Pages. There, onboarding
falls back to Friendbot testnet funding and transactions submit directly. The
real gasless path — sponsored reserves + sponsor fee-bump, secret only in
hosting env, per-IP rate limits — is the sponsor service in `api/` (Vercel
functions) and `scripts/serve.mjs` locally; it needs a host that runs it,
and importing the project into Vercel was deliberately postponed by the
team lead on 2026-12-13, so that deploy is still pending. The sponsor service is a local demo process;
production would need rate limiting, abuse controls, and a funded sponsor
treasury.

Known weaknesses, plainly:

- Contacts, schedules, tiers, subscriptions and split settings live on-chain
  in the profile contract (browser only caches them). Recurring payments,
  scheduled payroll, and subscription renewals still execute when the
  dashboard is opened and they are due — there is no server-side scheduler
  yet, so a closed browser means a late run, not a lost one.
- Split payout is automatic while the dashboard is open (Horizon watcher,
  processed IDs on-chain); it is not an on-chain split at tip time, and a
  closed dashboard splits on next open.
- User keys still live in browser local storage (passkeys/recovery roadmap).
- Hosting: the public demo is static GitHub Pages with a Friendbot fallback
  (see above). The sponsor service in `api/` is ready but not hosted yet;
  importing the project into Vercel was deliberately postponed by the team
  lead, so the public link does not yet run the real gasless sponsor path.

### Roadmap

- Host the sponsor service (`api/`) so the public demo runs the real gasless
  path instead of the Friendbot fallback.
- Route Creator tips and Pay into real assets (USDC, local stablecoins).
- Passkeys / smart accounts and account recovery instead of local-storage keys.
- Koperasi, Treasury, Credential, and Market modules (not built yet).

---

## 3. Expanded features — [VERIFIED 2026-12-13, round 3 closed]

> Junes judged the original feature set too simple, so round 3 expanded every
> module. All of it below is proven, not planned: `scripts/e2e-browser.py`
> clicks the real dashboard through **40 steps, all passing**
> (`e2e-results.json`, run 2026-12-13 ~11:30 WIB), contract tests are green
> (**escrow 4/4, registry 4/4, escrow-v2 8/8** via `cargo test`), and
> escrow-v2 is deployed on testnet (contract ID + txs in Section 2).
> Panel screenshots: `screenshot-dashboard.png`, `screenshot-pay.png`,
> `screenshot-claim.png`, `screenshot-payroll.png`, `screenshot-escrow.png`,
> `screenshot-creator.png`, `screenshot-reputation.png`,
> `screenshot-analytics.png`, `screenshot-history.png`,
> `screenshot-mobile.png` (390px, bottom nav, 0px overflow).

- **Pay** — payment requests (link + QR, paid by a second user in e2e), QR
  codes rendered locally, saved contacts, recurring payments (a due recurring
  payment ran and sent in e2e). *[VERIFIED]*
- **Payroll** — scheduled runs (a scheduled FLOW payroll ran in e2e),
  payslips rendered per employee, multi-asset batches (XLM batch + FLOW
  batch, one transaction each, fee sponsored), batch history. *[VERIFIED]*
- **Escrow** — milestone-based release (4 + 6 XLM escrow, milestone 1
  released), dispute flow freezing releases, named arbiter resolving the
  remainder to the freelancer on-chain (final status
  `ResolvedToBeneficiary`, 10/10 XLM released). *[VERIFIED]*
- **Creator** — supporter tiers + subscribe link, subscription first period
  paid, split payout (20% of incoming forwarded in the same assets),
  analytics read live from Horizon. *[VERIFIED]*
- **Reputation + analytics dashboard** — reputation score/level — checkable for **any** username before you pay or escrow with them, no account needed — with a
  per-module points breakdown, and money-in/out analytics with per-module
  volume, both computed in e2e from Horizon data + activity log.
  *[VERIFIED]*

Paste-in block (already folded into Section 2; keep only one copy when
pasting):

```
Beyond the core, Pay handles requests, QR codes, contacts, and recurring
payments; Payroll adds schedules, payslips, multi-asset batches, and batch
history; Escrow supports milestones and arbiter-resolved disputes; Creator
adds subscriptions, tiers, scheduled payouts, and analytics — with reputation
and analytics in one dashboard.
```

---

## 4. Submit checklist

- [ ] **Do not submit before submission opens: 14 Dec 2026, 23:00 WIB.**
- [ ] **Do not submit at all without Junes's explicit ACC** (human checkpoint:
      Junes sees the final text + video first).
- [x] Round-3 expanded features: all proven 2026-12-13 (40-step e2e,
      cargo escrow 4/4 + registry 4/4 + escrow-v2 8/8, escrow-v2 deployed)
      and folded into Section 2 with proof in Section 3.
- [ ] Re-verify demo URL loads: https://vexorhq.github.io/starflow/frontend/
- [ ] Re-verify repo is public and README matches this draft:
      https://github.com/VexorHQ/starflow
- [ ] Contract IDs and tx hashes above still match `deployment.json` /
      `asset.json` at submit time (re-deploy = update this file first).
- [ ] Category/track read from the live DoraHacks form — not guessed here.
- [ ] Video: round-3 `demo.mp4` is superseded, NOT final (Junes 2026-12-13:
      remake only after the project is truly finished and he says enough).
      Do not upload it.
- [ ] Hosting honesty kept in the pasted text (static Pages + Friendbot
      fallback vs. sponsor `api/` ready but not yet hosted) — update it if
      the sponsor deploy lands before submit.
- [ ] No secrets anywhere in the submission (sponsor secret stays in hosting
      env / `.env.local`, never in text, video, or repo).

---

## 5. Demo video script (~2 minutes, English narration, ~260 words)

> **Recorded 2026-12-13 as `demo.mp4`** (Kokoro `af_heart` narration over
> panel screenshots + title cards, English captions burned in). Every
> feature narrated below was proven in the round-3 e2e first. Narration is
> written to sound spoken, not read from a spec. Honest limits (localStorage
> schedules executing when the dashboard opens, split payout triggered by
> button/schedule, partly-local reputation, static public hosting with
> Friendbot fallback) are stated in Section 2, not hidden by the video.

| Time | Visual on screen | Narration |
|---|---|---|
| 0:00–0:15 | Dashboard opens; a 56-character address is crossed out, replaced by a username | "This is Starflow. Money that moves to people, not addresses. On Stellar, sending usually means copying a fifty-six character address, holding XLM for fees, and hoping the other person already has a wallet. Starflow removes all three." |
| 0:15–0:35 | Type a username, send; then create a claim link, open it in a fresh browser, account appears with the money | "Type a username and pay. If your friend has no account yet, lock the money in a claimable balance and send one link. Opening it creates their sponsored account, registers their username on-chain, and claims the money. No gas to buy, no seed-phrase lecture first." |
| 0:35–0:50 | Payment request + QR code, contacts list, recurring payment being scheduled | "Pay also handles the everyday stuff: request money with a QR code, save contacts, and schedule recurring payments, so rent, subscriptions, and regular support happen without rebuilding the same transaction every month." |
| 0:50–1:10 | Payroll batch: team list, one confirm, payslip view, batch history | "For teams, Payroll pays everyone in one transaction. Each person gets a claimable balance, so nobody needs a trustline before payday. Schedules, payslips, multiple assets, and batch history turn a crypto transfer into something an operations team can actually audit." |
| 1:10–1:30 | Escrow created with milestones; one milestone released; dispute/arbiter view | "Escrow locks funds in a Soroban contract, not with us. Release when the work is done, refund after the deadline, or split the job into milestones. If both sides disagree, a named arbiter resolves the dispute on-chain." |
| 1:30–1:45 | Creator page: tip converts XLM→FLOW with quote, tiers, payout schedule, analytics chart | "Creators get tips converted through a Stellar path payment, plus subscription tiers, scheduled payouts, and simple analytics showing who supports them and how that support grows." |
| 1:45–2:00 | Analytics/reputation dashboard, then back to the home dashboard with usernames in history; demo URL on screen | "Behind it, a sponsor covers reserves and fee-bumps every transaction, usernames live in a Soroban registry, and reputation and analytics sit in one dashboard. Starflow, on Stellar testnet today, built for people first." |

Production notes:

- Record the real dashboard (testnet), not mockups. Show the demo URL at the
  end: https://vexorhq.github.io/starflow/frontend/
- If the public demo is still on the Friendbot fallback at recording time,
  either record against the local sponsor service (`npm run serve`) and say
  so, or keep the hosting note from Section 2 in the submission text — do not
  imply the public link already runs the gasless sponsor path.
- Keep usernames on screen, not raw addresses, except one deliberate
  before/after moment in scene 1.

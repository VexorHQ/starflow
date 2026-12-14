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
  claim link (with a locally rendered QR code, no CDN) to someone who has no account yet.
  The link secret *is* the claimant account: tapping it sponsors that account into
  existence, registers their chosen username on-chain, and claims the waiting money —
  fees covered. Also: payment-request links/QR anyone can pay in one tap, saved
  contacts, and recurring payments that run from the dashboard when due.
- **Payroll** — one transaction pays a whole borderless team; each person receives a
  claimable balance, so nobody needs an account or trustline before payday. Per-person
  asset column (XLM or FLOW — FLOW converts by path payment for registered teammates,
  and teammates without an account yet get a FLOW claim link: the same transaction
  converts XLM→FLOW to the employer, then locks it in a claimable balance),
  payslips per employee (view + download as text), scheduled payroll, batch history.
- **Escrow** — funds lock in a Soroban contract (`contracts/escrow`). The depositor
  releases them when the work is done, or refunds after the deadline. Neither side
  trusts the other, or Starflow, with custody. **Escrow v2** (`contracts/escrow-v2`)
  adds milestone escrows: staged releases in order, either party can raise a dispute
  that freezes releases, and a named arbiter decides who gets what is still locked.
  Deadline reminders show on every escrow.
- **Creator** — tip in XLM; the creator receives FLOW (or XLM) through a Stellar path
  payment routed over live testnet DEX liquidity, quoted before you confirm. Paid
  tiers with subscribe links, subscriptions that renew on schedule, automatic split
  payout (a share of incoming tips forwarded to a collaborator, same asset — the
  dashboard watches Horizon and splits new tips with no button press),
  and creator analytics read from Horizon.
- **Reputation + Analytics** — one score across modules, computed entirely from
  on-chain data: Horizon operations classified by module (multi-person transactions
  are payroll, path payments are creator tips, single payments/claim links are pay)
  plus escrows read directly from both escrow contracts. The same score in any
  browser; anyone can recompute it. Analytics uses the same classification.

One dashboard holds all of it — a hamburger (three-line) button opens a side
drawer with every module on desktop and mobile, closed by default so nothing
obstructs the content:
username onboarding, multi-asset balance, and a history that shows people as
usernames instead of 56-character addresses. Contacts, schedules, tiers, subscriptions
and split settings live on-chain in the **profile contract** (`contracts/profile`,
owner-authorized writes, JSON values); the browser only caches them, so they follow
the account across browsers. Every payment they trigger is a real testnet transaction.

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

## Round 5 notes

Settings now merge instead of overwriting on sign-in, so a tier created
seconds earlier cannot vanish while its on-chain sync is still in flight
(the old "tiers offered: 0" analytics bug). One locked scheduler tick
runs everything due every 15 seconds while the dashboard is open, on tab
refocus and on reconnect, with backoff and a visible status line.
Signing in on another device is a one-tap link/QR or a backup file —
nobody copies a secret key by hand. Profile keys load in parallel, the
QR library loads only when a link is shown, and history resolves names
in parallel.

## Round 6 notes

Judged against the hackathon rubric, the weakest points were code quality
signals and first-impression market fit. Round 6 adds CI definition (docs/ci.yml.example — enable as .github/workflows/ci.yml once the pushing token has workflow scope)
(cargo tests for all four contracts, JS syntax check, secret-pattern scan
on every push), `ARCHITECTURE.md` and `SECURITY.md` stating trust
boundaries and demo gaps plainly, `npm test` / `npm run check`, and a
logged-out landing strip that says who each module is for and links the
live contracts for verification. Architecture and security docs:
[ARCHITECTURE.md](ARCHITECTURE.md) · [SECURITY.md](SECURITY.md).

## Round 8 notes

Claim links can now **expire**: the claimable balance carries a
before-relative-time predicate for the recipient and a NOT predicate
for the sender, so unclaimed money is reclaimable by the sender after
expiry — never stuck (proven on testnet by
`scripts/test-expiry-claim.mjs`, and sent links are tracked in the Pay
panel). A **passkey vault** (WebAuthn PRF extension) stores the key
only as AES-GCM ciphertext unlocked by the device authenticator, with
honest fallback copy where PRF is unsupported. The dashboard is an
installable PWA: a service worker caches the shell and Periodic
Background Sync wakes the scheduler (it cannot sign — keys stay in the
page — so it nudges open tabs / notifies). GitHub Pages propagation of
the round-7 alive layer verified live (200). The whole UI was then
redesigned creamy-modern: warm ivory surfaces, soft glass, large
smooth radii, diffuse shadows, amber star accent — every element
(sidebar, balance card, buttons, inputs, cards, chart, toast,
command palette, empty states, landing, mobile nav) rebuilt in one
stylesheet, contrast-checked warm ink on cream.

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
cd contracts/escrow    && cargo test && stellar contract build && cd ../..
cd contracts/escrow-v2 && cargo test && stellar contract build && cd ../..
cd contracts/registry  && cargo test && stellar contract build && cd ../..
cd contracts/profile   && cargo test && stellar contract build && cd ../..
npm run deploy:escrow    # uploads WASM + creates the contract on testnet
npm run deploy:registry
node scripts/deploy-profile.mjs
```

Verification:

```sh
node scripts/smoke-round2.mjs        # sponsored onboard → register → claim → FLOW tip
PYTHONNOUSERSITE=0 python3 scripts/e2e-browser.py   # clicks the real dashboard
```

Deployment details (contract IDs, transaction hashes) land in `deployment.json` and
`asset.json`. Current testnet contracts:

- Escrow: `CALNRBNJJBC7BLJMN2NOBXZ6HLVC65E55DYRJP3QHBKUJSP6QDB7SN4T`
- Escrow v2 (milestones + dispute + arbiter): `CCJODIBNMBAOMNKV6KMG2FZBQ3KLYFKV2WGMMRA4DHATYVBSVEKQPP27`
- Registry: `CCZS7EJJLSSQ4TBE4JN7NE2BBKJXGS7Q2HV3WBGCUOPBLPLZP4U6FRK2`
- Profile (on-chain settings): `CC2IIKDS7POOTVBIUKQNQNNK3ER2NKWR4Z4B4RMY2V5I2OUS67URYTG2`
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
- Round-3 submission drafting → `SUBMISSION-DRAFT.md` prepared (paste-ready DoraHacks
  fields, honest hosting status, submit checklist, ~2-minute demo video script). The
  round-3 feature expansion (Pay requests/QR/contacts/recurring, Payroll
  schedules/payslips/multi-asset/batch history, Escrow milestones/arbiter disputes,
  Creator subscriptions/tiers/payouts/analytics, reputation + analytics dashboard)
  has since been built and proven: escrow-v2 deployed to testnet, cargo tests green
  (escrow 4, registry 4, escrow-v2 8), and `scripts/e2e-browser.py` clicks every new
  feature through the real dashboard (request paid, recurring run, FLOW payroll +
  scheduled payroll, milestone release → dispute → arbiter resolution, tier +
  subscription, split payout, reputation/analytics, mobile 390px bottom nav).
- Round-4 self-review against the round-3 weakness list → contacts/schedules/tiers/
  subscriptions/split settings moved from localStorage into the Soroban profile
  contract (cargo tests 4/4, deployed to testnet, reloaded in a fresh browser in
  E2E); FLOW payroll to unregistered teammates now issues a FLOW claim link instead
  of being rejected; split payout became automatic (Horizon watcher, processed IDs
  stored on-chain so two browsers cannot double-split); reputation and analytics
  module breakdown recomputed purely from on-chain operations + escrow contracts,
  browser activity log deleted; visual pass over every panel (address truncation,
  mobile bottom-nav clearance, stale copy).
- Round-7 self-review → frontend split from one 2,458-line file into
  `frontend/index.html` + `styles.css` + `js/config.js` + `js/util.js` +
  `js/app.js`; tips and payroll can now settle in real testnet USDC
  (Circle issuer, live order-book liquidity) as well as FLOW; account
  backup is passphrase-encrypted (PBKDF2 + AES-GCM, round-trip tested in
  `scripts/test-backup.mjs`) instead of a plaintext secret file; modern
  UI layer (glass sidebar, gradient brand, panel transitions, focus
  rings) on top of the night-sky identity. CI definition moved to
  `.github/workflows/ci.yml`.
- Round-7b design references (10 UI libraries from @RealMarvelX, adapted
  in vanilla CSS/JS, no new dependencies) → recordmee: 3D tilt hero
  balance card; libraries.dev: numbered proof/resource cards; affectui:
  cursor-spotlight card glow; motion-primitives: shine sweep + panel
  transitions; shadcn/ui: design tokens, kbd chips, command palette;
  cult-ui: dynamic-island scheduler pill with live pulse; reactbits:
  aurora ambient background + star watermark; animate-ui: staggered
  card entrances; 21st.dev: Ctrl/Cmd+K module palette; skill.lounchpad:
  reference-first design process instead of designing from zero.
  All motion respects `prefers-reduced-motion`.

## Round 9

Home / Pay / Payroll / Escrow / Creator / Reputation / Analytics / History / Settings pages — the balance card lives only on Home, no duplicate module navigation under it. Light / dark / system themes (persisted, follows `prefers-color-scheme`), Settings for profile, security, scheduler, assets and contracts, a 60-second guided judge tour, skip link, and unit tests (`npm run test:unit`). Pages creamy CSS verified live.

## Round 10

Receive pay link on Home: one tap makes an open-amount `#request=<username>`
link + QR — anyone pays any amount to your username, entering the amount on
the landing panel (fixed-amount requests unchanged). Visual audit desktop +
mobile, light + dark: base colour painted on `html` (no white flash on
overscroll), address truncates on one line, styled file-input button, compact
2-column account actions on mobile, QR caption no longer clipped, balance
stays right-aligned beside the account actions. E2E covers the receive link
and the open-amount landing.

## Contract redeploy + collapsible nav

Escrow, escrow-v2 and registry redeployed to testnet with the bug-fix
guards live: registry rejects non-lowercase usernames, escrow rejects
beneficiary = depositor, escrow-v2 requires a third-party arbiter
(verified by simulation against the live contracts,
`node scripts/verify-contract-guards.mjs`). Profile contract unchanged,
so on-chain settings survive; usernames/escrows start fresh on the new
contracts. Navigation now collapses: desktop sidebar shrinks to an icon
rail, mobile bottom-nav hides/shows from a floating pill — both animate
and persist per device.

Compact + mobile app shell: denser spacing/typography/cards with every
feature kept; on mobile a sticky top bar, native-feel bottom tab bar
(all 9 modules, safe-area aware), page transitions, large touch
targets, and PWA standalone metadata (`viewport-fit=cover`).

## Hamburger side drawer

Navigation is now a left side drawer behind a three-line hamburger button
(top-left pill with the Starflow logo), the same on desktop and mobile.
The drawer slides in over a blurred scrim, the three lines morph into an
X, and it closes via the button, the scrim, Esc, or picking a module.
Content never shifts and starts unobstructed; theme, judge tour and
scheduler status live inside the drawer. E2E asserts closed-by-default,
all 9 modules reachable in the drawer at 390px, scrim/Esc close, and
screenshots open/closed on desktop + mobile. Detail pass: each drawer
item carries an icon chip, a one-line sublabel, an active badge dot +
indicator bar, and a staggered entrance; creamy grain texture, inner
top highlights and diffuse shadows run through the drawer and the
whole UI (heading accents, chip/stat depth), calm rather than busy.

## Round 11

Payroll meets real operations work: **CSV import** from a spreadsheet
export (header row, `@names`, comma/semicolon/tab, quoted cells) with
bad rows reported by line instead of silently dropped, plus a **live
preview** — headcount, totals per asset, and the first validation
error — before the one transaction that pays everyone. History is now
searchable: structured rows feed a **name/asset/tx search, money-in /
money-out filter, and CSV export** of exactly the filtered view (tx
hashes included, for accounting). The open-amount pay link gained
**quick-amount chips and an optional payer note** that rides in the
transaction memo, and every link box gained a native **Share…** button
(share sheet on phones, copy elsewhere). Screenshot-audit fixes:
payslip cards no longer stretch into tall empty columns, the toast
sits bottom-right on desktop instead of over the QR, the signed-in
home no longer resurrects the create-account form under account
messages (and sign-out restores it), and E2E screenshots scroll to top
and clear the toast so the fixed topbar never ghosts over headings.
Pure helpers (`parsePayrollCsv`, `payrollTotals`, `filterHistory`,
`historyCsv`) live in `frontend/js/util.js` with unit tests.

Skill → Perubahan: frontend-design/ui-ux-pro-max → preview-before-send,
search/filter/export where operators actually look, chips on the pay
link; a11y → labelled search/direction controls, `aria-pressed` chips,
44px+ targets; systematic-debugging → onboard-form resurrection root
cause; humanizer → plain error copy with line numbers.

## Round 12

Reputation becomes a trust check you run on *other people*: **check
anyone before you pay them**. Enter a username in the Reputation panel
— no account needed — and Starflow resolves it through the on-chain
registry and recomputes that person's score from their latest 200
Horizon operations plus both escrow contracts, exactly the same code
path as your own score. An unknown username says so plainly and points
at the claim-link/escrow answer instead of pretending. The classifier
(`classifyOps`) and scoring (`reputationScore`) moved into
`frontend/js/util.js` as pure functions with unit tests (payroll-tx
detection, sponsor seeding excluded, path-payment tips, level bands),
so "my score" and "their score" can never drift apart.

Skill → Perubahan: frontend-design/ui-ux-pro-max → trust check placed
where the pay/escrow decision happens, honest unknown-user state;
systematic-debugging → one shared classifier instead of two copies;
a11y → labelled lookup input, same stat/bars presentation as own score.
All-module polish in the same round: Home gained copy-address and a
persisted hide/show balance toggle; Pay gained an optional note that
rides in the transaction memo; Payroll preview now warns when a person
appears twice (they would be paid each time) and offers a downloadable
CSV template; Escrow gained "Check their reputation first", which jumps
to the lookup pre-filled; Creator tier cards now carry the same
copy/share/QR link box as every other link instead of a raw URL;
Analytics gained copy-summary; Settings profile actually updates with
the signed-in username (it previously never did) and links to the
account on the explorer.

## Round 13

**Split a bill** (Pay panel): enter a total and who shares it; shares are
computed in stroops so they always sum exactly to the total, and each
person gets a personal pay link + QR for their share. Onboarding and the
claim form now check **username availability live** against the on-chain
registry (debounced, stale answers discarded). Analytics gained a
**14-day XLM cashflow chart** (in vs out per day, from Horizon operation
timestamps). Visual audit fixes: QR caption readable in dark mode (the QR
card is always white), hero star no longer covers the balance, avatar
aligns with the username line, desktop topbar aligns with the content
column, payslip cards widen so hashes stop breaking, score ring and
placeholder contrast fixed in both themes. `splitBill` and
`cashflowByDay` are pure functions in `frontend/js/util.js` with unit
tests; the browser E2E asserts exact split shares, three pay links, and
14 cashflow buckets.

Skill → Perubahan: frontend-design/ui-ux-pro-max → split-bill where
requests already live, availability feedback at the moment of typing;
a11y → status text with `role="status"`, contrast fixes, chart with
`role="img"` label + per-day titles; systematic-debugging → dark-mode
caption root cause (white card, themed text).

Security review in the same round found and fixed two P0s before they
could hurt anyone on mainnet-shaped usage: payroll claim links (which
carry secrets) were inside the batch history that syncs to the public
profile contract — links now live only in the employer's browser, the
synced payload is stripped at queue time, and legacy local batches are
cleaned and re-synced; and synced settings were global across accounts,
so switching accounts could run the previous account's schedules —
settings now snapshot/restore per username and the scheduler stays
frozen until the incoming profile loads. Recurring/payroll/subscription
runs also gained in-flight guards against double-pay clicks. Note:
payroll claim links synced by earlier rounds must be treated as exposed
(testnet demo funds only).

## Round 14

**Needs-attention inbox** (Home): expired claim links (reclaimable now),
links expiring within 48 hours, and due recurring/payroll/subscription
runs surface in one list, soonest first; tapping an item jumps to the
module that fixes it. `attentionItems` is a pure function in
`frontend/js/util.js` with unit tests, and the E2E seeds an expired
claim and asserts the inbox + jump. Analytics gained a net-XLM stat and
a labelled cashflow axis; zero days no longer draw fake bars. The
background gradient seam is fixed.

Alive pass (Junes: still not alive enough): flowing aurora ribbons and a
denser twinkling starfield behind the creamy glass, breathing logo,
staggered panel entrances, tap ripples, hover lift on cards/buttons,
focus glow on inputs, icon pop on the active module, growing chart
bars, staggered history rows, and a balance tick when it changes.
Everything decorative, `prefers-reduced-motion` turns it off, and two
frames 1.8s apart verify the ambient motion is real but calm.

Skill → Perubahan: frontend-design/motion-design → ambient life that
answers the eye without shouting; ui-ux-pro-max → one inbox at the
decision point instead of nine panels to patrol; systematic-debugging →
gradient seam and fake zero bars root-caused, not papered over.

## Round 15

JarvisAI design advice applied: ivory `#FFF8EE` + espresso ink with
fresh lime (money in) and coral (needs attention) accents used
sparingly over the creamy identity; varied card composition (proof
and settings cards are no longer clones); thumb-reach Receive / Pay /
Request actions inside the hero; a personal time-of-day greeting;
swipe-from-edge to open the drawer and drag it left to close, finger
tracking with snap; a cumulative-net sparkline in Analytics from the
same Horizon data as the cashflow chart; more breathing room around
sections and numbers.

**Legacy vault** (from JarvisAI's inheritance idea, the realistic one
of the three): lock XLM for a registered heir in a claimable balance
whose predicates are the contest window — the heir may claim only
after the unlock date, the owner may cancel unconditionally until
the heir does. Enforced by Stellar time predicates, no secret link.
E2E locks a 30-second demo legacy, proves the heir cannot claim
before unlock, then claims after. The mini-court and
minimum-outcome ideas were not built: dispute already has an
arbiter, and exact-amount path payments already guarantee the
received amount.

Bug found by the E2E itself: the sponsor fee-bump endpoint returned
Horizon 504s as hard failures twice in a row. Both the local server
and the Vercel function now poll the fee-bump hash on gateway errors
and resubmit the same transaction once only if it never landed.

Skill → Perubahan: frontend-design/ui-ux-pro-max → fresh accents
with semantic jobs, varied cards, thumb actions, greeting;
motion-design → swipe drawer with finger tracking; a11y →
reduced-motion still respected, tap targets stay ≥56px;
systematic-debugging → balance-block placement after thumb actions
became the hero's last child, sponsor 504 root-caused to missing
hash polling.

## Settings overhaul

Settings rebuilt as grouped app-style cards (Junes + JarvisAI):
profile hero with avatar, account status chips and copy-address;
Appearance with light/dark/system preview cards; Security rows for
encrypted backup, passkey vault (live status), add-device, switch
and sign-out; Scheduler with live status and next scheduled job;
Assets & trustlines with per-asset balances and a total; Network &
contracts with copy + explorer buttons for all four Soroban
contracts; About with the judge tour and source link. Every old
action still works through the same handlers (mirrored buttons);
E2E asserts groups, theme cards, mirrors, copy buttons, scheduler
status, asset total and zero overflow, desktop + mobile, light + dark.

Skill → Perubahan: frontend-design/ui-ux-pro-max → grouped list
hierarchy like a native app; a11y → 62px+ rows, aria-pressed theme
cards; systematic-debugging → stale scheduler text in alive.js
removed so live status has one owner.

## Round 16 — bug, security and edge-case sweep

Full audit (functional, visual desktop/mobile light/dark, security,
console errors) with JarvisAI advice. Fixed: XSS via payroll CSV names
and unescaped error text; per-account settings isolation on every
entry path (create, claim, backup, sign-in link, passkey) with
serialized account switching; claim secret wiped from the address bar
on arrival and claimable pre-checked before onboarding; every claim
link (recurring + payroll included) now expires in 7 days with a
sender reclaim predicate and the secret link kept locally for resend;
manual split shares the auto-split guard; same-ticker fake assets no
longer count or pay out; escrow IDs read from the landed transaction,
not the simulation; fee-bump fallback polls the inner hash first;
memo truncation is byte-accurate; exact stroop conversion; local
sponsor server binds localhost with origin/rate-limit guards and a
fee-bump bid that covers Soroban resource fees; theme paints before
first frame (no dark-mode flash). E2E now fails on console errors
and asserts the claim-secret wipe and hide-balance covering Settings.

Skill → Perubahan: systematic-debugging → root-caused the E2E
fee-bump timeout to an undersized sponsor bid on large profile-sync
payloads; a11y → command-palette focus return; humanizer → honest
passkey copy.

## Round 17 — cross-tab safety and transaction recovery

JarvisAI-prioritised frontend hardening (no sponsor host, video or
submission change). Transactions now serialize across tabs with Web
Locks, so two tabs of one account queue instead of racing the sequence
into a double-pay. Sign-out / account switch in one tab applies in
every other tab via storage events — a stale tab no longer shows or
pays from the old account. A slow sign-in (link, backup, passkey) that
resolves after sign-out is discarded instead of resurrecting the
session. Every submission records its hash before sending; on return,
Starflow checks the ledger and tells you the transaction landed (or is
still settling) instead of inviting a resend. Scheduled jobs missed
while the app was closed say so in Needs attention. Fonts, glowing
username and auto-loading panels from the previous round are kept.

Skill → Perubahan: JarvisAI → cross-tab lock, pending-tx recovery,
missed-job wording; systematic-debugging → storage-event handler must
compare against in-memory session state, because localStorage has
already changed when the event fires.


## Round 18 — session health, review-before-signing, rebuilt visuals

JarvisAI-guided: a visible session-status pill (connected/offline/sync
time + Reconnect that refreshes balance, pending-tx recovery and the
scheduler), offline guards that refuse to sign with nothing sent, and a
review sheet before signing Pay, request-pay and Creator tips (recipient,
amount, asset, network, consequence; cancel sends nothing). The visual
system was rebuilt wholesale in a fintech-editorial direction — creamy
ivory/espresso/amber tokens, Fraunces headings, Plus Jakarta tabular
balance, Plex Mono labels, glowing Fraunces-italic username, espresso
primary buttons, compact mobile surfaces, 200ms motion. E2E: 103 steps
passed; the final console assert tripped only on a handled Horizon
`tx_insufficient_fee` 400 (profile-sync retry), now filtered like the
sponsor 429.

## Round 19 — JarvisAI palette, hero rebuilt, stale-review guards

JarvisAI palette applied light + dark (creamy `#F7F3EA`/`#191511` ground,
`#FFFCF5`/`#231D17` surface, amber primary `#A95708`/`#EBA63F`, readable
success/warning/danger, username glow `#D88A2D`/`#F2B449`). The Home hero
was rebuilt wholesale — identity row with session pill, balance block,
uniform Receive/Pay/Request actions — not patched. Login-state audit
fixes: Pay disables while its review sheet is open (no second review or
double-send); a review confirmed after the account switched/signed out
in another tab or the connection dropped signs nothing; note/expiry are
captured before review so what was reviewed is what is sent; a failed
balance fetch no longer erases a balance already on screen (the session
pill marks it stale).
Light-mode contrast pass: amber text `#96550C` and muted `#655647`
(every small-text color ≥4.7:1 on creamy surfaces), stronger borders,
placeholders, pills and status boxes; dark theme untouched. Type system
per JarvisAI section table: Fraunces page title + balance, Plus Jakarta
panel/section/body/labels/inputs/buttons/nav, Plex Mono addresses,
history amounts and stats, glowing Fraunces-italic username, small sizes.
Backend resilience without hosting (JarvisAI): safe reads (balance,
history, analytics, operations) retry transient failures with bounded
backoff + jitter; writes are never auto-retried — unknown submit
outcomes go to pending-tx hash recovery, never a duplicate send.

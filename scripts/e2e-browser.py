#!/usr/bin/env python3
"""Starflow browser E2E: click through the real dashboard on testnet.

Flow: create sponsored account -> pay unknown username (claim link) ->
open claim link in a fresh browser context -> claim -> tip creator in
FLOW -> payroll -> escrow create+release -> history. Screenshots saved
next to the repo root. Requires the sponsor server on localhost:4173 and
playwright (PYTHONNOUSERSITE=0). Testnet only.
"""
import json
import os
import re
import time

from playwright.sync_api import sync_playwright

BASE = "http://localhost:4173"
suffix = format(int(time.time()), "x")[-5:]
alice = f"e2e_alice_{suffix}"
bob = f"e2e_bob_{suffix}"
carol = f"e2e_carol_{suffix}"
results = {"alice": alice, "bob": bob, "carol": carol, "steps": []}


def step(name, detail=""):
    results["steps"].append({"step": name, "detail": detail})
    print(f"[ok] {name} {detail}", flush=True)


def wait_text(page, selector, needle, timeout=90_000):
    page.wait_for_function(
        """([sel, txt]) => document.querySelector(sel)?.textContent.includes(txt)""",
        arg=[selector, needle], timeout=timeout)
    return page.text_content(selector)


proxy = os.environ.get("https_proxy") or os.environ.get("HTTPS_PROXY")
proxy_cfg = None
if proxy:
    from urllib.parse import urlparse, unquote
    u = urlparse(proxy)
    proxy_cfg = {"server": f"{u.scheme}://{u.hostname}:{u.port}",
                 "bypass": "localhost,127.0.0.1"}
    if u.username:
        proxy_cfg["username"] = unquote(u.username)
        proxy_cfg["password"] = unquote(u.password or "")
with sync_playwright() as pw:
    browser = pw.chromium.launch(
        proxy=proxy_cfg,
        args=["--no-sandbox"])
    ctx = browser.new_context(viewport={"width": 1280, "height": 900})
    page = ctx.new_page()
    page.on("console", lambda m: print("  console:", m.type, m.text[:160], flush=True)
            if m.type in ("error", "warning") else None)
    page.goto(BASE, wait_until="networkidle")

    # 1. Sponsored onboarding + on-chain username.
    page.fill("#username", alice)
    page.click("#create-account")
    txt = wait_text(page, "#onboard-out", "Welcome")
    step("onboard sponsored", txt.strip()[:140])
    wait_text(page, "#balance", "100")
    step("balance seeded", page.text_content("#balance"))

    # 2. Pay unknown username -> claim link.
    page.fill("#pay-to", bob)
    page.fill("#pay-amount", "25")
    page.click("#pay-send")
    txt = wait_text(page, "#pay-out", "claim link")
    link = page.text_content("#pay-out .claimlink").strip()
    step("pay claimable", link.split("#")[0] + "#claim=…")

    # 3. Bob opens the link in a fresh context and claims.
    ctx2 = browser.new_context(viewport={"width": 1280, "height": 900})
    bob_page = ctx2.new_page()
    bob_page.goto(link, wait_until="networkidle")
    bob_page.wait_for_selector("#claim-panel", state="visible")
    assert bob_page.input_value("#claim-username") == bob
    bob_page.click("#claim-btn")
    txt = wait_text(bob_page, "#claim-out", "Claimed 25 XLM")
    step("claim redeemed", txt.strip()[:140])
    wait_text(bob_page, "#balance", "25")
    bob_page.screenshot(path="screenshot-claim.png", full_page=True)
    step("screenshot-claim.png")

    # 4. Bob tips Alice in FLOW (path payment, quoted).
    bob_page.click("nav.tabs button[data-panel='creator']")
    bob_page.fill("#tip-to", alice)
    bob_page.fill("#tip-amount", "5")
    bob_page.select_option("#tip-asset", "FLOW")
    bob_page.click("#tip-send")
    txt = wait_text(bob_page, "#tip-out", "FLOW")
    step("tip XLM->FLOW", txt.strip()[:160])

    # 5. Alice payroll: carol (unknown, claim link) + bob (registered).
    page.click("nav.tabs button[data-panel='payroll']")
    page.fill("#payroll-list", f"{carol}, 10\n{bob}, 10")
    page.click("#payroll-send")
    txt = wait_text(page, "#payroll-out", "Payroll done")
    step("payroll", re.sub(r"#claim=[A-Z2-7]+", "#claim=…", txt.strip())[:160])

    # 6. Alice escrows to Bob and releases.
    page.click("nav.tabs button[data-panel='escrow']")
    page.fill("#escrow-to", bob)
    page.fill("#escrow-amount", "10")
    page.click("#escrow-create")
    txt = wait_text(page, "#escrow-out", "locked")
    escrow_id = page.input_value("#escrow-id")
    step("escrow create", f"id={escrow_id} " + txt.strip()[:120])
    page.click("#escrow-release")
    txt = wait_text(page, "#escrow-action-out", "Released")
    step("escrow release", txt.strip()[:120])

    # 7. History shows usernames.
    page.click("nav.tabs button[data-panel='history']")
    page.click("#history-load")
    page.wait_for_function(
        "() => document.querySelectorAll('#history-list li').length > 2",
        timeout=60_000)
    hist = page.text_content("#history-list")
    step("history", re.sub(r"\s+", " ", hist)[:220])
    page.screenshot(path="screenshot-dashboard.png", full_page=True)
    step("screenshot-dashboard.png")

    browser.close()

with open("e2e-results.json", "w") as f:
    json.dump(results, f, indent=2)
print(json.dumps(results, indent=2))

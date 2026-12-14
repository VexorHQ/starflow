// "Alive" layer: interaction patterns adapted from the UI libraries
// Junes referenced (recordmee 3D tilt, affectui spotlight cards,
// shadcn/21st command palette), in vanilla JS. Everything here is
// decorative: it never touches money flows, and it fully respects
// prefers-reduced-motion.
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

// recordmee-style 3D tilt on the hero balance card.
const hero = document.getElementById("account-card");
if (hero && !reduced) {
  hero.addEventListener("pointermove", (e) => {
    const r = hero.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5;
    const y = (e.clientY - r.top) / r.height - 0.5;
    hero.style.setProperty("--tilt-y", `${(x * 5).toFixed(2)}deg`);
    hero.style.setProperty("--tilt-x", `${(-y * 5).toFixed(2)}deg`);
  });
  hero.addEventListener("pointerleave", () => {
    hero.style.setProperty("--tilt-x", "0deg");
    hero.style.setProperty("--tilt-y", "0deg");
  });
}

// affectui spotlight: cards track the cursor for their glow.
if (!reduced) {
  document.addEventListener("pointermove", (e) => {
    const card = e.target.closest?.(".card");
    if (!card) return;
    const r = card.getBoundingClientRect();
    card.style.setProperty("--mx", `${e.clientX - r.left}px`);
    card.style.setProperty("--my", `${e.clientY - r.top}px`);
  }, { passive: true });
}

// shadcn / 21st command palette: Ctrl/Cmd+K jumps between modules.
const panels = [...document.querySelectorAll("nav.tabs button")].map((b) => ({
  name: b.dataset.panel,
  label: b.querySelector(".nav-label")?.textContent.trim() || b.textContent.trim(),
}));
const backdrop = document.createElement("div");
backdrop.className = "cmdk-backdrop";
backdrop.innerHTML = `<div class="cmdk" role="dialog" aria-modal="true" aria-label="Jump to a module">
  <input type="text" placeholder="Jump to a module…" aria-label="Search modules">
  <div class="cmdk-list"></div></div>`;
document.body.appendChild(backdrop);
const input = backdrop.querySelector("input");
const list = backdrop.querySelector(".cmdk-list");
function renderCmdk(q = "") {
  const hits = panels.filter((p) => p.label.toLowerCase().includes(q.toLowerCase()));
  list.innerHTML = hits.map((p, i) =>
    `<button data-panel="${p.name}" class="${i === 0 ? "sel" : ""}"><span>${p.label}</span><kbd>↵</kbd></button>`).join("")
    || `<button disabled>No module matches</button>`;
  list.querySelectorAll("button[data-panel]").forEach((b) =>
    b.addEventListener("click", () => jump(b.dataset.panel)));
}
function jump(name) {
  closeCmdk();
  document.querySelector(`nav.tabs button[data-panel="${name}"]`)?.click();
  document.getElementById("panel-" + name)?.scrollIntoView({ behavior: reduced ? "auto" : "smooth" });
}
let cmdkReturn = null;
function closeCmdk() { backdrop.classList.remove("open"); cmdkReturn?.focus?.(); }
function openCmdk() { cmdkReturn = document.activeElement; backdrop.classList.add("open"); input.value = ""; renderCmdk(); input.focus(); }
input.addEventListener("input", () => renderCmdk(input.value));
input.addEventListener("keydown", (e) => {
  const items = [...list.querySelectorAll("button[data-panel]")];
  const cur = items.findIndex((b) => b.classList.contains("sel"));
  if (e.key === "Enter") items[Math.max(0, cur)]?.click();
  if (e.key === "Escape") closeCmdk();
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const next = Math.min(items.length - 1, Math.max(0,
      cur + (e.key === "ArrowDown" ? 1 : -1)));
    items.forEach((b, i) => b.classList.toggle("sel", i === next));
  }
});
backdrop.addEventListener("click", (e) => { if (e.target === backdrop) closeCmdk(); });
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); openCmdk(); }
});
const hint = document.createElement("div");
hint.className = "cmdk-hint";
hint.innerHTML = `Jump anywhere <kbd>Ctrl</kbd>+<kbd>K</kbd>`;
document.getElementById("scheduler-status")?.after(hint);

// Round 8, same reference shelf: motion-primitives magnetic primary
// buttons, reactbits starfield drift, animate-ui view transitions
// between panels. Decorative only; reduced-motion turns it all off.
if (!reduced) {
  document.addEventListener("pointermove", (e) => {
    const btn = e.target.closest?.(".btn:not(.ghost):not(.secondary)");
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    btn.style.setProperty("--mag-x",
      `${((e.clientX - r.left) / r.width - 0.5) * 4}px`);
    btn.style.setProperty("--mag-y",
      `${((e.clientY - r.top) / r.height - 0.5) * 3}px`);
  }, { passive: true });
  const stars = document.createElement("canvas");
  stars.className = "starfield"; stars.setAttribute("aria-hidden", "true");
  document.body.prepend(stars);
  const ctx = stars.getContext("2d");
  let pts = [];
  const sizeStars = () => {
    stars.width = innerWidth; stars.height = innerHeight;
    pts = Array.from({ length: 95 }, () => ({
      x: Math.random() * stars.width, y: Math.random() * stars.height,
      r: Math.random() * 1.9 + 0.5, s: Math.random() * 0.08 + 0.02,
      tw: Math.random() * Math.PI * 2 }));
  };
  sizeStars(); addEventListener("resize", sizeStars);
  (function drift(t) {
    if (document.hidden) { requestAnimationFrame(drift); return; }
    ctx.clearRect(0, 0, stars.width, stars.height);
    for (const p of pts) {
      p.y -= p.s; if (p.y < -2) { p.y = stars.height + 2; p.x = Math.random() * stars.width; }
      ctx.globalAlpha = 0.4 + 0.45 * (0.5 + 0.5 * Math.sin(t / 900 + p.tw));
      ctx.fillStyle = "#f3c877";
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 7); ctx.fill();
    }
    requestAnimationFrame(drift);
  })(0);
}
// (No empty view-transition: the panel switch already happened in
// app.js by the time this handler runs, so it only caused a flash.)

// Round 9: 60-second judge tour — walks every module, highlights live UI.
const TOUR=[
 ["pay","Pay a username, not an address","Send to @maya. If she has no account, she claims a link and is born with 0 XLM — sponsored reserves + fee-bump pay her way in. Links can expire and be reclaimed."],
 ["payroll","Borderless payroll, one transaction","Pay a whole team in XLM, FLOW or real testnet USDC. People without accounts get claimable balances; schedules and payslips live on-chain."],
 ["escrow","Milestone escrow in Soroban","Funds sit in the contract, release per milestone, freeze on dispute, and an arbiter decides. Not Starflow's custody — the contract's."],
 ["creator","Creators get paid automatically","Tips path-pay into USDC, subscriptions recur, and split payouts divide incoming money without anyone clicking."],
 ["reputation","Reputation anyone can recompute","Score is derived from Horizon history + escrow contracts. No Starflow database to trust — verify it yourself."],
 ["analytics","Every module, one balance","Volume per module, in and out, from the same username account. Settings sync from the on-chain profile contract."]];
document.getElementById("start-tour")?.addEventListener("click",()=>{
 document.querySelector(".tour-card")?.remove(); let i=0;
 const card=document.createElement("section"); card.className="tour-card";
 card.setAttribute("role","dialog"); card.setAttribute("aria-label","Starflow guided tour");
 document.body.append(card);
 const render=()=>{const [panel,title,body]=TOUR[i];
  document.querySelector(`nav.tabs button[data-panel="${panel}"]`)?.click();
  document.querySelectorAll(".tour-glow").forEach(e=>e.classList.remove("tour-glow"));
  document.querySelector(`nav.tabs button[data-panel="${panel}"]`)?.classList.add("tour-glow");
  document.getElementById("panel-"+panel)?.classList.add("tour-glow");
  card.innerHTML=`<h2>${title}</h2><p>${body}</p><div class="tour-row"><span class="tour-dots">${TOUR.map((_,j)=>`<i class="${j===i?"on":""}"></i>`).join("")}</span><span><button class="chip-btn" data-t="end">End</button> <button class="btn" data-t="next">${i===TOUR.length-1?"Finish":"Next"} →</button></span></div>`;
  card.querySelector('[data-t="next"]').onclick=()=>{i++; i<TOUR.length?render():end();};
  card.querySelector('[data-t="end"]').onclick=end;
  card.querySelector('[data-t="next"]').focus();
  card.onkeydown=(e)=>{if(e.key==="Escape")end();};};
 const end=()=>{card.remove();document.querySelectorAll(".tour-glow").forEach(e=>e.classList.remove("tour-glow"));};
 render();
});

// Round 9: theme light/dark/system, persisted; settings mirrors.
const themePref=()=>localStorage.getItem("starflow-theme")||"system";
const applyTheme=()=>{const p=themePref();
 const dark=p==="dark"||(p==="system"&&matchMedia("(prefers-color-scheme: dark)").matches);
 document.documentElement.dataset.theme=dark?"dark":"light";
 document.querySelector('meta[name="theme-color"]')
  ?.setAttribute("content",dark?"#211812":"#f7f1e5");
 document.querySelectorAll("[data-theme-set]").forEach(b=>
  b.setAttribute("aria-pressed",String(b.dataset.themeSet===p)));};
document.querySelectorAll("[data-theme-set]").forEach(b=>b.addEventListener("click",()=>{
 localStorage.setItem("starflow-theme",b.dataset.themeSet);applyTheme();}));
matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change",applyTheme);
applyTheme();
document.querySelectorAll("[data-mirror]").forEach(b=>b.addEventListener("click",()=>{
 const t=document.getElementById(b.dataset.mirror);
 t?.click();}));
const syncSettings=()=>{const w=document.getElementById("who")?.textContent;
 const sw=document.getElementById("settings-who"); if(sw&&w) sw.textContent=w.startsWith("No account")?"No account yet.":w;};
document.querySelector('nav.tabs button[data-panel="settings"]')
 ?.addEventListener("click",syncSettings);

// Hamburger side drawer: three-line button toggles a left drawer
// over a scrim (desktop + mobile). Closed by default so nothing
// obstructs the content; Esc / scrim / picking a module closes it.
const navBtn=document.getElementById("nav-toggle");
const sidebar=document.getElementById("sidebar");
const setNav=(open)=>{
 document.body.classList.toggle("nav-open",open);
 document.documentElement.classList.toggle("nav-open",open);
 navBtn?.setAttribute("aria-expanded",String(open));
 navBtn?.setAttribute("aria-label",open?"Close navigation":"Open navigation");
 if(sidebar) sidebar.inert=!open;
 const main=document.getElementById("main");
 if(main) main.inert=open; /* nothing behind the drawer is tappable */};
const navOpen=()=>document.body.classList.contains("nav-open");
navBtn?.addEventListener("click",()=>setNav(!navOpen()));
document.getElementById("nav-scrim")?.addEventListener("click",()=>setNav(false));
document.addEventListener("keydown",(e)=>{
 if(e.key==="Escape"&&navOpen()){setNav(false);navBtn?.focus();}});
document.querySelectorAll("nav.tabs button").forEach(b=>
 b.addEventListener("click",()=>setNav(false)));
document.getElementById("start-tour")?.addEventListener("click",()=>setNav(false));
document.getElementById("topbar-home")?.addEventListener("click",()=>{
 setNav(false);
 document.querySelector('nav.tabs button[data-panel="home"]')?.click();
 scrollTo({top:0,behavior:reduced?"auto":"smooth"});});
setNav(false);

// Round 14 alive pass: aurora ribbons + tap ripple + balance tick.
// Decorative only, reduced-motion respected.
if (!reduced) {
  const aurora = document.createElement("div");
  aurora.className = "aurora"; aurora.setAttribute("aria-hidden", "true");
  aurora.innerHTML = "<i></i><i></i><i></i>";
  document.body.prepend(aurora);
  document.addEventListener("pointerdown", (e) => {
    const btn = e.target.closest?.(".btn,.chip-btn,.file-btn,nav.tabs button,.attention-item");
    if (!btn) return;
    const r = btn.getBoundingClientRect(), d = Math.max(r.width, r.height) * 2.2;
    const rip = document.createElement("span");
    rip.className = "ripple";
    rip.style.cssText = `left:${e.clientX - r.left}px;top:${e.clientY - r.top}px;width:${d}px;height:${d}px`;
    btn.appendChild(rip);
    setTimeout(() => rip.remove(), 600);
  }, { passive: true });
  const bal = document.getElementById("balance");
  if (bal) new MutationObserver(() => {
    bal.classList.remove("tick"); void bal.offsetWidth; bal.classList.add("tick");
  }).observe(bal, { childList: true, characterData: true, subtree: true });
}

// Round 15 (JarvisAI design advice): personal greeting, thumb-reach
// money actions on Home, swipe-to-open/close drawer. Decorative /
// navigation only — never touches money flows.
const greeting = document.getElementById("home-greeting");
const whoEl = document.getElementById("who");
const paintGreeting = () => {
  if (!greeting) return;
  const m = whoEl?.textContent.match(/@([a-z0-9_]+)/i);
  if (!m) { greeting.textContent = "Send money to a username"; return; }
  const h = new Date().getHours();
  const part = h < 5 ? "Up late" : h < 12 ? "Good morning"
    : h < 18 ? "Good afternoon" : "Good evening";
  const name = document.createElement("span");
  name.className = "username";
  name.textContent = `@${m[1]}`;
  greeting.replaceChildren(`${part}, `, name);
};
if (whoEl) new MutationObserver(paintGreeting)
  .observe(whoEl, { childList: true, characterData: true, subtree: true });
paintGreeting();
document.querySelectorAll("[data-jump]").forEach((b) =>
  b.addEventListener("click", () => {
    document.querySelector(`nav.tabs button[data-panel="${b.dataset.jump}"]`)?.click();
    if (b.dataset.focus) setTimeout(() =>
      document.getElementById(b.dataset.focus)?.focus({ preventScroll: false }), 350);
  }));

// Swipe drawer: drag from the left edge to open, drag the drawer (or
// scrim) left to close. The drawer follows the finger and snaps;
// a plain tap/click still works because tracking only engages after
// a mostly-horizontal move past 10px.
(() => {
  const drawer = document.getElementById("sidebar");
  const scrim = document.getElementById("nav-scrim");
  if (!drawer) return;
  let drag = null;
  const width = () => drawer.getBoundingClientRect().width || 302;
  const paint = (openPx) => {
    const w = width(), x = Math.max(-w, Math.min(0, openPx - w));
    drawer.style.transition = "none";
    drawer.style.transform = `translateX(${x}px)`;
    drawer.style.visibility = "visible";
    if (scrim) { scrim.style.transition = "none";
      scrim.style.opacity = String(1 + x / w); }
  };
  const settle = (open) => {
    drawer.style.transition = ""; drawer.style.transform = "";
    drawer.style.visibility = "";
    if (scrim) { scrim.style.transition = ""; scrim.style.opacity = ""; }
    setNav(open);
  };
  document.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const open = navOpen();
    if (!open && e.clientX > 22) return;
    if (open && !e.target.closest?.("#sidebar,#nav-scrim")) return;
    drag = { x0: e.clientX, y0: e.clientY, open, active: false, dx: 0 };
  }, { passive: true });
  document.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
    if (!drag.active) {
      if (Math.abs(dx) < 10) return;
      if (Math.abs(dy) > Math.abs(dx)) { drag = null; return; }
      drag.active = true;
      if (!drag.open) { document.body.classList.add("nav-open");
        document.documentElement.classList.add("nav-open"); }
    }
    drag.dx = dx;
    paint(drag.open ? width() + dx : dx);
  }, { passive: true });
  const end = () => {
    if (!drag) return;
    const { open, active, dx } = drag; drag = null;
    if (!active) return;
    settle(open ? dx > -70 : dx > 70);
  };
  document.addEventListener("pointerup", end, { passive: true });
  document.addEventListener("pointercancel", end, { passive: true });
})();

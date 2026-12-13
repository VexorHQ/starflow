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
  label: b.textContent.trim(),
}));
const backdrop = document.createElement("div");
backdrop.className = "cmdk-backdrop";
backdrop.innerHTML = `<div class="cmdk" role="dialog" aria-label="Jump to a module">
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
  backdrop.classList.remove("open");
  document.querySelector(`nav.tabs button[data-panel="${name}"]`)?.click();
  document.getElementById("panel-" + name)?.scrollIntoView({ behavior: reduced ? "auto" : "smooth" });
}
function openCmdk() { backdrop.classList.add("open"); input.value = ""; renderCmdk(); input.focus(); }
input.addEventListener("input", () => renderCmdk(input.value));
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter") list.querySelector("button[data-panel]")?.click();
  if (e.key === "Escape") backdrop.classList.remove("open");
});
backdrop.addEventListener("click", (e) => { if (e.target === backdrop) backdrop.classList.remove("open"); });
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); openCmdk(); }
});
const hint = document.createElement("div");
hint.innerHTML = `Jump anywhere <kbd>Ctrl</kbd>+<kbd>K</kbd>`;
hint.style.cssText = "margin-top:10px;font-size:.8rem;color:#9db4d2";
document.getElementById("scheduler-status")?.after(hint);

// Demo of sign in, saved chats and a profile (student suggestions 3, 7 and 8).
// Loaded only in practice mode (?mock=1). No email is sent and nothing leaves
// the browser: the "account" lives in this browser's storage so the sponsor can
// see how coming back later would feel. Use made up details only.
// Real accounts need the sponsor's decision on sign in, where chats are stored,
// how long they are kept and consent for students aged 16 to 18.

const KEY = "cc-demo-account";

const SAMPLE_CHATS = [
  {
    id: "s1",
    date: "12 Nov",
    title: "Trade or apprenticeship",
    answers: ["19 to 25", "I don't know what to do", "Working", "Working with my hands", "Learn a trade"],
    cards: [
      { label: "Best fit", path: "Trade or apprenticeship", role: "Electrician apprentice", firstStep: "Look up one paid apprenticeship near you" },
      { label: "Stretch", path: "School or certificate", role: "HVAC technician", firstStep: "Find one HVAC certificate program" },
      { label: "Quick start", path: "A job now", role: "Construction helper", firstStep: "Apply to two helper jobs" },
    ],
  },
  {
    id: "s2",
    date: "20 Nov",
    title: "A job now",
    answers: ["19 to 25", "I need a job fast", "This month", "Full time", "Bus or train"],
    cards: [
      { label: "Best fit", path: "A job now", role: "Front desk receptionist", firstStep: "Apply to three front desk jobs near a bus line" },
      { label: "Stretch", path: "Move up or change careers", role: "Office assistant", firstStep: "Update your resume for office jobs" },
      { label: "Quick start", path: "A job now", role: "Customer service representative", firstStep: "Apply to two customer service jobs" },
    ],
  },
];

const SAMPLE_PROFILE = [
  { label: "From your resume", items: ["Missionary, 2 years: taught classes, kept records", "Cashier, 1 year", "Spanish"] },
  { label: "You added", items: ["Helping people", "Working with my hands"] },
];

function load() {
  try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; }
}
function store(account) {
  try { account ? localStorage.setItem(KEY, JSON.stringify(account)) : localStorage.removeItem(KEY); } catch { /* storage blocked: demo still works for this visit */ }
}

let account = load();

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}
function button(label, cls, onClick) {
  const b = el("button", cls, label);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

// ---------- header

const header = document.querySelector("header");
const restart = document.getElementById("restart");
const headerSlot = el("div", "acct-slot");
header.insertBefore(headerSlot, restart);

function renderHeader() {
  headerSlot.replaceChildren();
  if (!account) {
    headerSlot.appendChild(button("Sign in", "ghost acct-signin", openSignIn));
    return;
  }
  headerSlot.appendChild(button("My chats", "ghost acct-mychats", openDrawer));
  const avatar = el("span", "acct-avatar", account.email.charAt(0).toUpperCase());
  avatar.setAttribute("aria-hidden", "true");
  headerSlot.appendChild(avatar);
}

// ---------- sign in dialog (email code, the usual choice for teens without a Microsoft account)

const dialog = el("dialog", "acct-dialog");
dialog.setAttribute("aria-label", "Sign in");
document.body.appendChild(dialog);

function openSignIn() {
  dialog.replaceChildren();
  dialog.appendChild(button("Close", "acct-close", () => dialog.close()));
  dialog.appendChild(el("p", "acct-demo-tag", "Demo only. No email is sent. Use made up details."));
  dialog.appendChild(el("h2", null, "Save your chats"));
  dialog.appendChild(el("p", "acct-lead", "Sign in to come back to your plans on any phone or computer."));
  const form = el("form", "acct-form");
  const label = el("label", null, "Email");
  const emailInput = el("input");
  emailInput.type = "email";
  emailInput.required = true;
  emailInput.placeholder = "you@example.com";
  emailInput.autocomplete = "off";
  label.appendChild(emailInput);
  form.appendChild(label);
  const send = el("button", "primary", "Send me a code");
  send.type = "submit";
  form.appendChild(send);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    askCode(emailInput.value.trim() || "student@example.com");
  });
  dialog.appendChild(form);
  dialog.appendChild(el("p", "acct-fine", "Aged 16 to 18? A parent, guardian or advisor will be asked to agree first."));
  dialog.showModal();
  emailInput.focus();
}

function askCode(email) {
  const old = dialog.querySelector(".acct-form");
  const form = el("form", "acct-form");
  old.replaceWith(form);
  form.appendChild(el("p", "acct-lead", "We sent a 6 digit code to " + email + ". In this demo any 6 digits work."));
  const label = el("label", null, "Code");
  const codeInput = el("input", "acct-code");
  codeInput.inputMode = "numeric";
  codeInput.maxLength = 6;
  codeInput.pattern = "[0-9]{6}";
  codeInput.required = true;
  codeInput.placeholder = "123456";
  label.appendChild(codeInput);
  form.appendChild(label);
  const go = el("button", "primary", "Sign in");
  go.type = "submit";
  form.appendChild(go);
  form.onsubmit = (e) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(codeInput.value)) { codeInput.focus(); return; }
    account = { email, chats: SAMPLE_CHATS.slice(), profile: SAMPLE_PROFILE.map((g) => ({ ...g, items: g.items.slice() })) };
    store(account);
    dialog.close();
    renderHeader();
    openDrawer();
  };
  codeInput.focus();
}

// ---------- My chats drawer

const drawer = el("aside", "acct-drawer");
drawer.setAttribute("aria-label", "My chats");
drawer.hidden = true;
const scrim = el("div", "acct-scrim");
scrim.hidden = true;
scrim.addEventListener("click", closeDrawer);
document.body.append(scrim, drawer);
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !drawer.hidden) closeDrawer(); });

let closeTimer = 0;
function openDrawer() {
  clearTimeout(closeTimer);
  renderDrawer();
  drawer.hidden = false;
  scrim.hidden = false;
  requestAnimationFrame(() => document.body.classList.add("acct-open"));
  drawer.querySelector("button").focus();
}
function closeDrawer() {
  document.body.classList.remove("acct-open");
  clearTimeout(closeTimer);
  closeTimer = setTimeout(() => { drawer.hidden = true; scrim.hidden = true; }, 350);
}

function renderDrawer(openId) {
  drawer.replaceChildren();
  const top = el("div", "acct-top");
  top.appendChild(el("h2", null, "My chats"));
  top.appendChild(button("Close", "acct-close", closeDrawer));
  drawer.appendChild(top);
  drawer.appendChild(el("p", "acct-demo-tag", "Demo with made up chats. Signed in as " + account.email));

  const list = el("ul", "acct-list");
  for (const chat of account.chats) {
    const li = el("li", "acct-chat" + (chat.id === openId ? " open" : ""));
    const row = button("", "acct-row", () => renderDrawer(chat.id === openId ? null : chat.id));
    row.setAttribute("aria-expanded", String(chat.id === openId));
    row.appendChild(el("span", "acct-title", chat.title));
    row.appendChild(el("span", "acct-date", chat.date));
    li.appendChild(row);
    if (chat.id === openId) {
      const body = el("div", "acct-body");
      body.appendChild(el("p", "acct-sub", "Your answers"));
      const chips = el("div", "basis");
      for (const a of chat.answers) chips.appendChild(el("span", "basis-chip", a));
      body.appendChild(chips);
      for (const c of chat.cards) {
        const card = el("div", "acct-card");
        card.appendChild(el("strong", null, c.label + ": " + (c.role || c.path)));
        if (c.firstStep) card.appendChild(el("span", null, "First step: " + c.firstStep));
        body.appendChild(card);
      }
      body.appendChild(button("Delete this chat", "acct-delete", () => {
        account.chats = account.chats.filter((x) => x.id !== chat.id);
        store(account);
        renderDrawer();
      }));
      li.appendChild(body);
    }
    list.appendChild(li);
  }
  if (!account.chats.length) list.appendChild(el("li", "acct-empty", "No saved chats yet. Finish a chat and your plan saves here."));
  drawer.appendChild(list);

  const prof = el("section", "acct-profile");
  prof.appendChild(el("h3", null, "My profile"));
  for (const group of account.profile) {
    prof.appendChild(el("p", "acct-sub", group.label));
    const chips = el("div", "basis");
    for (const item of group.items) chips.appendChild(el("span", "basis-chip", item));
    prof.appendChild(chips);
  }
  const addForm = el("form", "acct-add");
  const addInput = el("input");
  addInput.placeholder = "Add a skill or job, like Babysitting";
  addInput.maxLength = 60;
  addInput.setAttribute("aria-label", "Add to my profile");
  const addBtn = el("button", "ghost", "Add");
  addBtn.type = "submit";
  addForm.append(addInput, addBtn);
  addForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const v = addInput.value.trim();
    if (!v) return;
    let mine = account.profile.find((g) => g.label === "You added");
    if (!mine) { mine = { label: "You added", items: [] }; account.profile.push(mine); }
    mine.items.push(v);
    store(account);
    renderDrawer(openId);
  });
  prof.appendChild(addForm);
  drawer.appendChild(prof);

  const foot = el("div", "acct-foot");
  foot.appendChild(button("Sign out", "ghost", () => { account = null; store(null); closeDrawer(); renderHeader(); }));
  foot.appendChild(button("Delete all my data", "acct-delete", () => {
    if (!window.confirm("Delete all your chats and your profile? This cannot be undone.")) return;
    account = null; store(null); closeDrawer(); renderHeader();
  }));
  drawer.appendChild(foot);
}

// ---------- save each finished plan

window.addEventListener("cc:plan", (e) => {
  if (!account) return;
  const { answers, cards } = e.detail;
  const best = cards.find((c) => /best/i.test(c.label)) || cards[0];
  const now = new Date();
  account.chats.unshift({
    id: "c" + now.getTime(),
    date: now.getDate() + " " + now.toLocaleString("en-US", { month: "short" }),
    title: (best && best.path) || "My plan",
    answers: (answers || []).slice(0, 8),
    cards: cards.map((c) => ({ label: c.label, path: c.path, role: c.role, firstStep: c.firstStep })),
  });
  store(account);
  const toast = el("div", "acct-toast", "Saved to My chats");
  toast.setAttribute("role", "status");
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 3200);
});

renderHeader();

// Page logic: renders agent messages and collects student answers.
// It holds messages in memory only and uses no browser storage.
// The practice mode sign in demo (accounts-demo.js) is the one exception.
// All network code is in transport.js.

import {
  parseMessage,
  pickLimit,
  togglePick,
  choiceFromTyped,
  isAgeQuestion,
  ageFromAnswer,
  RESUME_AGE_BANDS,
  START_AGE_CHOICES,
  validateResume,
  isResumeImage,
  resumeUploadName,
  inlineSegments,
} from "./parse.js";
import { createTransport } from "./transport.js";

const SLOW_HINT_MS = 10000;
const VERY_SLOW_HINT_MS = 120000;
const MAX_TEXT = 2000;
const MAX_PHOTO_SIDE = 2400;
const SLOW_TEXT = "Still working on it. This can take up to a minute.";
const VERY_SLOW_TEXT = "This is taking longer than usual. You can send your message again or tap Try a different path.";
const REACH_ERROR = "Sorry, I could not reach the coach. Check your connection and try again.";
const SEND_ERROR = "Sorry, your message did not go through. Please try again.";
const SETUP_ERROR = "The coach is not set up on this page yet. See the README. You can add ?mock=1 to the address to try the practice mode.";
const PHOTO_ERROR = "Sorry, I could not open that photo. Please try a JPG or PNG.";
const LOST_ERROR = "The connection to the coach was lost. It will keep trying. You can also tap Try a different path.";

const isMock = new URLSearchParams(window.location.search).get("mock") === "1";
const themeName = new URLSearchParams(window.location.search).get("theme");
const layoutName = new URLSearchParams(window.location.search).get("layout");
// The default look is "glass" with the focus layout (see DESIGN.md). ?theme=clear shows the earlier look. Others stay for comparison.
const pickedTheme = /^(clear|warm|dark|bold|blue|glass)$/.test(themeName || "") ? themeName : "glass";
const pickedLayout = /^(focus|app|chat)$/.test(layoutName || "") ? layoutName : "focus";
// "glass" builds on the clear layout, so it keeps the clear classes too.
if (pickedTheme === "glass") document.body.classList.add("theme-clear");
if (pickedTheme !== "blue") document.body.classList.add("theme-" + pickedTheme);
if (pickedLayout !== "chat") document.body.classList.add("layout-" + pickedLayout);
const isClear = pickedTheme === "clear" || pickedTheme === "glass";
// Small touches of motion for the glass look, never when less motion is asked for.
const glassMotion = pickedTheme === "glass" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// The newest question or result is "current". The focus layout shows only that.
function markCurrent(node) {
  logEl.querySelectorAll(".msg.current").forEach((n) => n.classList.remove("current"));
  node.classList.add("current");
}

const logEl = document.getElementById("log");
const form = document.getElementById("form");
const input = document.getElementById("input");
const attach = document.getElementById("attach");
const attachBtn = document.getElementById("attachBtn");
const attachError = document.getElementById("attachError");
const fileInput = document.getElementById("fileInput");
const progress = document.getElementById("progress");
const progressLabel = document.getElementById("progressLabel");
const progressBar = document.getElementById("progressBar");
const progressFill = document.getElementById("progressFill");
const stepsEl = document.getElementById("steps");
const answersEl = document.getElementById("answers");
const pathsEl = document.getElementById("paths");
const journeyStatus = document.getElementById("journeyStatus");
const ringEl = document.getElementById("ring");
const ringText = document.getElementById("ringText");

// ---------- journey side panel (shown on wide screens only)

function resetJourney() {
  stepsEl.replaceChildren();
  answersEl.replaceChildren(el("li", "empty", "Your answers will show here."));
  pathsEl.querySelectorAll("li").forEach((li) => li.classList.remove("hit"));
  journeyStatus.textContent = "Tap Let's start to begin.";
  setRing(0);
}

function journeySteps(current, total) {
  if (stepsEl.children.length !== total) {
    stepsEl.replaceChildren();
    for (let i = 1; i <= total; i++) stepsEl.appendChild(el("li", null, String(i)));
  }
  [...stepsEl.children].forEach((li, i) => {
    li.className = i + 1 < current ? "done" : i + 1 === current ? "now" : "";
  });
  journeyStatus.textContent = "Question " + current + " of " + total;
  setRing(Math.round(((current - 1) / total) * 100));
}

function setRing(pct) {
  ringEl.style.setProperty("--p", String(pct));
  countUp(ringText, pct);
}

function journeyAnswer(text) {
  const q = state && state.lastQuestion;
  if (!q || !text) return;
  state.lastQuestion = null;
  const empty = answersEl.querySelector(".empty");
  if (empty) empty.remove();
  const li = el("li");
  li.appendChild(el("span", "a-q", q.replace(/\?.*$/s, "?")));
  li.appendChild(el("span", "a-a", text));
  answersEl.appendChild(li);
  state.answers = state.answers || [];
  state.answers.push(text);
}

const PATH_KEYS = [["trade", /trade|apprentice/i], ["school", /school|certificate/i], ["mission", /mission/i], ["job", /job now/i], ["move", /move up|change careers/i]];

function journeyResults(cards) {
  for (const c of cards) {
    const hit = PATH_KEYS.find(([, re]) => re.test(c.path || ""));
    if (hit) pathsEl.querySelector('[data-path="' + hit[0] + '"]').classList.add("hit");
  }
  [...stepsEl.children].forEach((li) => { li.className = "done"; });
  journeyStatus.textContent = "Your plan is ready.";
  setRing(100);
}

let state = null;
let startCount = 0;
document.getElementById("mockTag").hidden = !isMock;
// Sign in, saved chats and profile are a practice mode demo for the sponsor (see accounts-demo.js).
if (isMock) import("./accounts-demo.js?v=2");

// ---------- small DOM helpers. Agent text only ever goes through textContent.

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function appendInline(parent, text) {
  for (const seg of inlineSegments(text)) {
    if (seg.type === "text") {
      parent.appendChild(document.createTextNode(seg.text));
    } else if (seg.type === "bold") {
      parent.appendChild(el("strong", null, seg.text));
    } else {
      const a = el("a", null, seg.text);
      a.href = seg.href;
      if (seg.type === "link") {
        a.target = "_blank";
        a.rel = "noopener noreferrer";
      }
      parent.appendChild(a);
    }
  }
}

// Short messages keep the view at the bottom. A tall message such as the
// result cards scrolls to its start so nothing is skipped.
function add(node) {
  logEl.appendChild(node);
  // Focus layout: once the plan is shown, keep its top in view.
  const shownPlan = document.body.classList.contains("layout-focus") && logEl.querySelector(".msg.current.result");
  if (shownPlan && node !== shownPlan) return node;
  if (node.offsetHeight > logEl.clientHeight * 0.8) {
    logEl.scrollTop = node.offsetTop - logEl.offsetTop;
  } else {
    logEl.scrollTop = logEl.scrollHeight;
  }
  return node;
}

function coachBubble(text, extra) {
  const wrap = el("div", "msg coach" + (extra ? " " + extra : ""));
  const bubble = el("div", "bubble");
  appendInline(bubble, text);
  wrap.appendChild(bubble);
  return add(wrap);
}

function userBubble(text) {
  journeyAnswer(text);
  const wrap = el("div", "msg user");
  wrap.appendChild(el("div", "bubble", text));
  return add(wrap);
}

function showError(message, retry) {
  const wrap = coachBubble(message, "error");
  if (retry) {
    const row = el("div", "choices");
    const button = el("button", "action", "Try again");
    button.type = "button";
    button.addEventListener("click", () => {
      wrap.remove();
      logEl.focus({ preventScroll: true });
      retry();
    });
    row.appendChild(button);
    wrap.appendChild(row);
  }
  return wrap;
}

// ---------- waiting indicator

function hideWaiting() {
  const s = state;
  clearTimeout(s.slowTimer);
  clearTimeout(s.verySlowTimer);
  if (s.waitingEl) s.waitingEl.remove();
  s.waitingEl = null;
}

function showWaiting() {
  hideWaiting();
  const s = state;
  const wrap = el("div", "msg coach");
  const dots = el("div", "bubble typing");
  dots.setAttribute("aria-hidden", "true");
  dots.append(el("span"), el("span"), el("span"));
  wrap.appendChild(el("span", "sr-only", "The coach is working."));
  wrap.appendChild(dots);
  const hint = (text) => {
    wrap.querySelectorAll(".slow").forEach((n) => n.remove());
    wrap.appendChild(el("p", "slow", text));
    logEl.scrollTop = logEl.scrollHeight;
  };
  s.slowTimer = setTimeout(() => hint(SLOW_TEXT), SLOW_HINT_MS);
  s.verySlowTimer = setTimeout(() => hint(VERY_SLOW_TEXT), VERY_SLOW_HINT_MS);
  s.waitingEl = add(wrap);
}

// ---------- progress bar

function setProgress(p) {
  if (!p) {
    progress.hidden = true;
    return;
  }
  const label = "Question " + p.current + " of " + p.total;
  progress.hidden = false;
  progressLabel.textContent = label;
  progressBar.setAttribute("aria-valuemax", String(p.total));
  progressBar.setAttribute("aria-valuenow", String(p.current));
  progressBar.setAttribute("aria-valuetext", label);
  progressFill.style.width = (p.current / p.total) * 100 + "%";
  journeySteps(p.current, p.total);
}

// ---------- choices

function freezeChoices() {
  const s = state;
  if (!s.activeChoices) return;
  s.activeChoices.classList.add("frozen");
  const owner = s.activeChoices.closest(".msg");
  if (owner) owner.classList.add("answered");
  s.activeChoices.querySelectorAll("button").forEach((b) => {
    b.disabled = true;
  });
  s.activeChoices = null;
  s.activeOptions = [];
  s.activeIsSingle = false;
}

const SKIP_RE = /^not sure yet$/i;

function singleChoices(box, choices) {
  for (const label of choices) {
    const button = el("button", SKIP_RE.test(label) ? "choice skip" : "choice", label);
    button.type = "button";
    button.addEventListener("click", () => {
      logEl.focus({ preventScroll: true });
      sendStudentText(label);
    });
    box.appendChild(button);
  }
}

function multiChoices(box, choices, limit) {
  box.classList.add("multi");
  let picked = [];
  const buttons = [];
  const footer = el("div", "choices-done");
  const done = el("button", "primary", "Done");
  done.type = "button";
  done.disabled = true;
  const count = el("p", "hint", "Pick up to " + limit + ".");

  for (const label of choices) {
    const button = el("button", "choice", label);
    button.type = "button";
    button.setAttribute("aria-pressed", "false");
    button.addEventListener("click", () => {
      picked = togglePick(picked, label, limit);
      buttons.forEach((b) => b.setAttribute("aria-pressed", String(picked.includes(b.textContent))));
      done.disabled = picked.length === 0;
      count.textContent = picked.length + " chosen. Pick up to " + limit + ".";
    });
    buttons.push(button);
    box.appendChild(button);
  }
  done.addEventListener("click", () => {
    if (!picked.length) return;
    logEl.focus({ preventScroll: true });
    sendStudentText(picked.join(", "));
  });
  footer.append(done, count);
  box.appendChild(footer);
}

function renderQuestion(parsed, choices, limit) {
  const s = state;
  const wrap = el("div", "msg coach");
  if (parsed.progress) wrap.appendChild(el("p", "meta", parsed.progress.current + " of " + parsed.progress.total));
  if (parsed.question) {
    s.lastQuestion = parsed.question;
    const bubble = el("div", "bubble");
    appendInline(bubble, parsed.question);
    wrap.appendChild(bubble);
  }
  if (choices.length) {
    freezeChoices();
    const box = el("div", "choices");
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", parsed.question || "Choices");
    if (isAgeQuestion(parsed.question || "")) box.classList.add("age-grid");
    if (limit > 0) multiChoices(box, choices, limit);
    else singleChoices(box, choices);
    if (parsed.progress && parsed.progress.current > 1 && s.studentHasActed) {
      const back = actionButton("Back", "back-link", goBack);
      back.setAttribute("aria-label", "Back to the last question");
      box.appendChild(back);
    }
    wrap.appendChild(box);
    // Said once, on the first question that has a skip choice.
    if (!s.skipHintShown && choices.some((c) => SKIP_RE.test(c))) {
      s.skipHintShown = true;
      wrap.appendChild(el("p", "skip-hint", "Not sure? Tap \"Not sure yet\" to skip. You can always go back."));
    }
    s.activeChoices = box;
    s.activeOptions = choices;
    s.activeIsSingle = limit === 0;
  }
  markCurrent(wrap);
  add(wrap);
  // Keyboard users land on the new choices. Someone typing keeps their place.
  if (choices.length && s.studentHasActed && document.activeElement !== input) {
    const first = wrap.querySelector("button");
    if (first) first.focus({ preventScroll: true });
  }
}

// ---------- result cards

function renderCards(cards) {
  const wrap = el("div", "msg coach wide");
  const head = el("div", "plan-head");
  head.appendChild(el("span", "plan-badge"));
  const ht = el("div");
  ht.appendChild(el("h2", null, "Your plan is ready"));
  ht.appendChild(el("p", null, "Three paths picked from your answers. Start with one small step this week."));
  head.appendChild(ht);
  const save = actionButton("Save or print my plan", "ghost save", () => window.print());
  head.appendChild(save);
  wrap.appendChild(head);
  const told = (state.answers || []).filter((a) => !/^(not sure|i'd rather not say)/i.test(a)).slice(1);
  if (told.length) {
    const basis = el("div", "basis");
    basis.appendChild(el("span", "basis-label", "Based on what you told us"));
    for (const a of told) basis.appendChild(el("span", "basis-chip", a));
    wrap.appendChild(basis);
  }
  const list = el("div", "cards");
  for (const c of cards) {
    const kind = /best/i.test(c.label) ? "best" : /stretch/i.test(c.label) ? "stretch" : /quick/i.test(c.label) ? "quick" : "other";
    const card = el("section", "card card-" + kind);
    card.setAttribute("aria-label", c.label);
    card.appendChild(el("span", "chip", c.label));
    if (c.path) card.appendChild(el("span", "chip", c.path));
    if (c.role) card.appendChild(el("h3", null, c.role));
    const dl = el("dl");
    for (const [title, value] of [["Why it fits", c.why], ["Rough time", c.time], ["First step this week", c.firstStep]]) {
      if (!value) continue;
      dl.appendChild(el("dt", null, title));
      const dd = el("dd");
      appendInline(dd, value);
      dl.appendChild(dd);
    }
    card.appendChild(dl);
    list.appendChild(card);
  }
  wrap.appendChild(list);
  markCurrent(wrap);
  wrap.classList.add("result");
  add(wrap);
  journeyResults(cards);
  // Practice mode only: lets the sign in demo save this plan to "My chats".
  if (isMock) window.dispatchEvent(new CustomEvent("cc:plan", { detail: { answers: state.answers || [], cards } }));
}

// ---------- agent messages

const DEFAULT_GREETING = /how can i help you today/i;

function clearStartRow(s) {
  if (document.body.classList.contains("is-welcome")) journeyStatus.textContent = "Getting started";
  document.body.classList.remove("is-welcome");
  if (s.startRow) s.startRow.remove();
  s.startRow = null;
  s.askingStartAge = false;
  s.startBand = null;
  s.startFile = null;
}

function beginWith(s, text) {
  clearStartRow(s);
  s.studentHasActed = true;
  showWaiting();
  deliver((transport) => transport.send(text));
}

function actionButton(label, cls, onClick) {
  const button = el("button", cls, label);
  button.type = "button";
  button.addEventListener("click", onClick);
  return button;
}

// The agent's stock greeting needs typing. This replaces it with two buttons,
// so no credits are used until a student chooses to begin.
function showWelcome(s) {
  hideWaiting();
  document.body.classList.add("is-welcome");
  const hero = el("section", "hero");
  hero.setAttribute("aria-label", "Welcome");

  const copy = el("div", "hero-copy");
  copy.appendChild(el("span", "eyebrow", "Career coach for ages 16 to 35"));
  const h = el("h2");
  h.append("Find the path ", el("span", "grad", "that fits you."));
  copy.appendChild(h);
  copy.appendChild(el("p", "hero-sub", "Answer about 8 quick questions. Get three career paths made for you and one thing to do this week. No wrong answers."));
  const row = el("div", "hero-actions");
  row.append(
    actionButton("Let's start", "primary big go", () => beginWith(s, "Hi")),
    actionButton("Start with my resume", "ghost big up", () => askStartAge(s)),
  );
  copy.appendChild(row);
  const trust = el("ul", "trust");
  for (const t of ["About 2 minutes", "Tap to answer", "Private by design"]) trust.appendChild(el("li", null, t));
  copy.appendChild(trust);
  copy.appendChild(el("p", "hero-foot", "Resume upload, or a photo of it, is for ages 19 and over."));

  // Decorative preview of a finished plan. Screen readers skip it.
  const art = el("div", "hero-art");
  art.setAttribute("aria-hidden", "true");
  art.appendChild(el("div", "orb o1"));
  art.appendChild(el("div", "orb o2"));
  const stack = el("div", "preview");
  const top = el("div", "pv-top");
  top.append(el("span", "pv-dot"), el("span", "pv-title", "Your plan"), el("span", "pv-tag", "Example"));
  stack.appendChild(top);
  for (const [kind, label, role, step] of [
    ["best", "Best fit", "Electrician apprentice", "Call one local training program"],
    ["stretch", "Stretch", "Nursing certificate", "Look up two programs near you"],
    ["quick", "Quick start", "Warehouse team member", "Apply to three openings"],
  ]) {
    const c = el("div", "pv-card pv-" + kind);
    c.append(el("span", "pv-chip", label), el("strong", null, role), el("span", "pv-step", step));
    stack.appendChild(c);
  }
  art.appendChild(stack);
  for (const [cls, text] of [["f1", "Trade or apprenticeship"], ["f2", "School or certificate"], ["f3", "A job now"], ["f4", "Mission first"], ["f5", "Move up or change careers"]]) {
    art.appendChild(el("span", "float " + cls, text));
  }

  if (isClear) {
    const how = el("div", "how");
    how.appendChild(el("h3", null, "How it works"));
    const ol = el("ol");
    for (const [t, d] of [
      ["Answer about 8 questions", "Tap an answer. Every question has \"Not sure yet\"."],
      ["See three paths", "A best fit, a stretch and a quick start, each with why it fits you."],
      ["Take one step this week", "Every path ends with one small thing you can do now."],
    ]) {
      const li = el("li");
      li.append(el("strong", null, t), el("span", null, d));
      ol.appendChild(li);
    }
    how.appendChild(ol);
    const ai = el("p", "ai-note");
    ai.append(el("strong", null, "About the AI. "), "Your coach is an AI. It only uses what you tell it and it never asks for your name, phone or address. Talk big decisions over with a parent, guardian or advisor.");
    how.appendChild(ai);
    hero.append(copy, how);
  } else {
    hero.append(copy, art);
  }
  s.startRow = hero;
  add(hero);
}

// Age comes first, so the file picker never opens for a student under 19.
function askStartAge(s) {
  clearStartRow(s);
  coachBubble("How old are you?");
  s.lastQuestion = "How old are you?";
  const row = el("div", "choices");
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", "How old are you?");
  row.classList.add("age-grid");
  for (const band of START_AGE_CHOICES) {
    row.appendChild(actionButton(band, "choice", () => pickStartAge(s, band)));
  }
  s.startRow = row;
  s.askingStartAge = true;
  add(row);
  row.querySelector("button").focus({ preventScroll: true });
}

function pickStartAge(s, band) {
  clearStartRow(s);
  userBubble(band);
  if (RESUME_AGE_BANDS.includes(band)) {
    showStartUpload(s, band);
    return;
  }
  if (band === "16 to 18") coachBubble("Let's build your resume here in the chat instead.");
  beginWith(s, "My age is " + band + ".");
}

function showStartUpload(s, band) {
  const box = el("section", "dropzone");
  box.setAttribute("aria-label", "Add your resume");
  const error = el("p", "attach-error");
  error.setAttribute("role", "alert");
  const choose = actionButton("Choose a file", "primary", () => fileInput.click());
  const actions = el("div", "dropzone-actions");
  actions.append(
    choose,
    actionButton("Continue without it", "ghost", () => {
      attach.hidden = false;
      beginWith(s, "My age is " + band + ".");
    }),
  );
  box.append(
    el("h2", null, "Add your resume"),
    el("p", "hint", "PDF, Word or a photo of it (JPG or PNG). Up to 15 MB."),
    actions,
    error,
  );
  box.addEventListener("dragover", (event) => {
    event.preventDefault();
    box.classList.add("over");
  });
  box.addEventListener("dragleave", () => box.classList.remove("over"));
  box.addEventListener("drop", (event) => {
    event.preventDefault();
    box.classList.remove("over");
    const file = event.dataTransfer && event.dataTransfer.files[0];
    if (file) s.startFile(file);
  });
  s.startFile = (file) => {
    sendResume(file, {
      text: "My age is " + band + ". I attached my resume.",
      errorEl: error,
      onReady: () => clearStartRow(s),
    });
  };
  s.startRow = box;
  s.startBand = band;
  add(box);
  choose.focus({ preventScroll: true });
}

function renderAgentMessage(message) {
  const s = state;
  if (!s.studentHasActed && DEFAULT_GREETING.test(message.text || "")) {
    showWelcome(s);
    return;
  }
  const parsed = parseMessage(message.text);
  const choices = parsed.choices.length ? parsed.choices : message.actions;
  const isQuestion = Boolean(parsed.question || choices.length);
  if (!isQuestion && !parsed.cards.length && !parsed.rest && !parsed.intro) return;

  hideWaiting();
  if (isAgeQuestion(message.text)) s.awaitingAge = true;
  else if (isQuestion) s.awaitingAge = false;

  if (parsed.progress) setProgress(parsed.progress);
  if (parsed.cards.length) setProgress(null);

  if (parsed.intro) coachBubble(parsed.intro, "intro");
  if (isQuestion) renderQuestion(parsed, choices, choices.length ? pickLimit(message.text) : 0);
  if (parsed.cards.length) renderCards(parsed.cards);
  if (parsed.rest) coachBubble(parsed.rest);
}

// ---------- sending

function noteAgeAnswer(text) {
  const s = state;
  if (!s.awaitingAge) return;
  const band = ageFromAnswer(text);
  if (band) s.awaitingAge = false;
  // Hiding the button is a convenience, not a security control. See the README.
  attach.hidden = !RESUME_AGE_BANDS.includes(band);
  if (attach.hidden) attachError.textContent = "";
}

function deliver(action) {
  const s = state;
  s.queue = s.queue
    .then(() => s.connected)
    .then(() => action(s.transport))
    .catch(() => {
      if (state !== s) return;
      hideWaiting();
      showError(SEND_ERROR, () => {
        showWaiting();
        deliver(action);
      });
    });
}

// Asks the coach for the last question again and drops that answer from the side panel.
function goBack() {
  const s = state;
  freezeChoices();
  s.lastQuestion = null;
  if (s.answers && s.answers.length) {
    s.answers.pop();
    const items = answersEl.querySelectorAll("li:not(.empty)");
    if (items.length) items[items.length - 1].remove();
  }
  const wrap = el("div", "msg user");
  wrap.appendChild(el("div", "bubble", "Back"));
  add(wrap);
  if (s.notConfigured) {
    showError(SETUP_ERROR);
    return;
  }
  showWaiting();
  deliver((transport) => transport.send("back"));
}

function sendStudentText(raw) {
  const s = state;
  let text = raw.trim().slice(0, MAX_TEXT);
  if (!text) return;
  if (s.askingStartAge) {
    const band = START_AGE_CHOICES.find((c) => c.toLowerCase() === text.toLowerCase()) || ageFromAnswer(text);
    if (band) {
      pickStartAge(s, band);
      return;
    }
  }
  s.studentHasActed = true;
  if (/^back$/i.test(text) && !s.askingStartAge) {
    clearStartRow(s);
    goBack();
    return;
  }
  // Typing past the upload box still counts as giving that age.
  if (s.startBand) attach.hidden = false;
  clearStartRow(s);
  if (s.activeIsSingle) text = choiceFromTyped(text, s.activeOptions);
  freezeChoices();
  noteAgeAnswer(text);
  userBubble(text);
  if (s.notConfigured) {
    showError(SETUP_ERROR);
    return;
  }
  showWaiting();
  deliver((transport) => transport.send(text));
}

// Redraws a photo so the data a phone stores in it, such as where it was taken,
// is not sent. White fills any see through parts of a PNG.
async function cleanPhoto(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_PHOTO_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
  if (!blob) throw new Error("The photo could not be redrawn");
  return blob;
}

async function sendResume(original, { text, errorEl = attachError, onReady } = {}) {
  const s = state;
  const problem = validateResume(original);
  errorEl.textContent = problem || "";
  if (problem || s.preparing) return;
  let file = original;
  if (isResumeImage(original.name)) {
    s.preparing = true;
    try {
      file = await cleanPhoto(original);
    } catch {
      errorEl.textContent = PHOTO_ERROR;
      return;
    } finally {
      s.preparing = false;
    }
    if (state !== s) return;
  }
  if (onReady) onReady();
  const name = resumeUploadName(original.name);
  s.studentHasActed = true;
  userBubble("Attached " + name);
  if (s.notConfigured) {
    showError(SETUP_ERROR);
    return;
  }
  showWaiting();
  deliver((transport) => transport.upload(file, name, text));
}

// ---------- conversation start

function connect(s) {
  s.transport.connect().then(s.markConnected, (err) => {
    if (state !== s) return;
    hideWaiting();
    if (err && err.code === "not_configured") {
      s.notConfigured = true;
      showError(SETUP_ERROR);
      return;
    }
    // The status is useful for setup checks. Tokens and URLs are never logged.
    console.warn("Career Coach could not connect:", err && err.message);
    showError(REACH_ERROR, () => {
      showWaiting();
      connect(s);
    });
  });
}

async function startSession() {
  if (state && state.transport) state.transport.disconnect();
  if (state) hideWaiting();
  const ticket = ++startCount;

  logEl.replaceChildren();
  input.value = "";
  autoSize();
  attach.hidden = true;
  attachError.textContent = "";
  setProgress(null);
  resetJourney();
  document.body.classList.add("is-welcome");

  const s = {
    transport: null,
    activeChoices: null,
    activeOptions: [],
    activeIsSingle: false,
    awaitingAge: false,
    askingStartAge: false,
    startBand: null,
    startFile: null,
    preparing: false,
    studentHasActed: false,
    notConfigured: false,
    waitingEl: null,
    slowTimer: null,
    verySlowTimer: null,
    queue: Promise.resolve(),
    lostEl: null,
  };
  s.connected = new Promise((resolve) => {
    s.markConnected = resolve;
  });
  state = s;
  showWaiting();

  const transport = await createTransport({ mock: isMock });
  if (ticket !== startCount) return;
  s.transport = transport;
  transport.onMessage((message) => {
    if (state === s) renderAgentMessage(message);
  });
  transport.onStatus((status) => {
    if (state !== s) return;
    if (status === "lost" && !s.lostEl) {
      s.lostEl = showError(LOST_ERROR);
    } else if (status === "ok" && s.lostEl) {
      s.lostEl.remove();
      s.lostEl = null;
    }
  });
  connect(s);
}

// ---------- page events

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const text = input.value;
  input.value = "";
  autoSize();
  sendStudentText(text);
});

input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    form.requestSubmit();
  }
});

function autoSize() {
  input.style.height = "auto";
  if (input.scrollHeight) input.style.height = Math.min(input.scrollHeight, 140) + "px";
}
input.addEventListener("input", autoSize);

attachBtn.addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", () => {
  const file = fileInput.files && fileInput.files[0];
  fileInput.value = "";
  if (!file) return;
  if (state.startFile) state.startFile(file);
  else sendResume(file);
});

document.getElementById("restart").addEventListener("click", startSession);

startSession();


// ---------- glass look: small touches of motion ----------
// Only for ?theme=glass, and never when the visitor asks for less motion.

// The journey ring counts up to its new percentage instead of jumping.
function countUp(node, to) {
  const from = parseInt(node.textContent, 10) || 0;
  if (!glassMotion || from === to) { node.textContent = to + "%"; return; }
  const start = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - start) / 600);
    const eased = 1 - Math.pow(1 - t, 3);
    node.textContent = Math.round(from + (to - from) * eased) + "%";
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// A soft light follows the pointer across answer tiles and plan cards.
if (glassMotion) {
  document.addEventListener("pointermove", (e) => {
    const tile = e.target.closest && e.target.closest(".choice, .action, .card");
    if (!tile) return;
    const r = tile.getBoundingClientRect();
    tile.style.setProperty("--mx", e.clientX - r.left + "px");
    tile.style.setProperty("--my", e.clientY - r.top + "px");
  }, { passive: true });
}

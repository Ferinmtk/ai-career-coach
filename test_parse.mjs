// Run with: node test_parse.mjs
import assert from "node:assert/strict";
import {
  parseMessage, pickLimit, togglePick, choiceFromTyped, isAgeQuestion, ageFromAnswer,
  RESUME_AGE_BANDS, START_AGE_CHOICES, isResumeImage, validateResume, resumeUploadName, resumeMimeType, MAX_RESUME_BYTES,
  inlineSegments, safeHttpsUrl,
} from "./parse.js";
import {
  regionalSettingsUrl, directLineBase, isBotMessage, toMessage, createMockTransport,
} from "./transport.js";

const SAMPLE_QUESTION = "Great that you're starting early! 🙌\n\n3 of 8 What are you doing right now?\n\n1. In high school\n2. Just finished high school\n3. Getting ready for a mission\n4. Working part time\n5. Not sure yet";
const SAMPLE_CARDS = "**Best fit**\nPath: Trade or apprenticeship\nExample role: Automotive service technician\nWhy it fits: You love cars and fixing things, and you chose a trade.\nRough time: 2 to 4 years\nFirst step this week: Ask your school counselor about auto or trade classes.\n\n**Stretch**\nPath: School or certificate\nExample role: Diesel technician\nWhy it fits: You enjoy building.\nRough time: 1 to 2 years\nFirst step this week: Look up programs.\n\n**Quick start**\nPath: A job now\nExample role: Tire helper\nWhy it fits: You can earn.\nRough time: A few weeks\nFirst step this week: List 3 shops.\n\nShare this plan with a parent, guardian or advisor.\n\nWant help with your first step this week, a resume, or a short summary?";
const SAMPLE_SAFETY = "I'm really glad you told me. You matter. Are you thinking about suicide? If you are in danger right now, call 911. You can call or text 988 any time. There is also help at suicide.ChurchofJesusChrist.org. Please talk today with a parent, leader or someone you trust.";

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
  } catch (err) {
    failures.push(name + "\n  " + err.message);
  }
}

await test("sample question with intro, progress and numbered list", () => {
  const p = parseMessage(SAMPLE_QUESTION);
  assert.equal(p.intro, "Great that you're starting early! 🙌");
  assert.deepEqual(p.progress, { current: 3, total: 8 });
  assert.equal(p.question, "What are you doing right now?");
  assert.deepEqual(p.choices, ["In high school", "Just finished high school", "Getting ready for a mission", "Working part time", "Not sure yet"]);
  assert.deepEqual(p.cards, []);
  assert.equal(p.rest, "");
});

await test("colon after the counter", () => {
  const p = parseMessage("1 of 8: How old are you?");
  assert.deepEqual(p.progress, { current: 1, total: 8 });
  assert.equal(p.question, "How old are you?");
  assert.deepEqual(p.choices, []);
});

await test("inline list keeps numbers inside labels", () => {
  const p = parseMessage("1 of 8: How old are you? 1) 16 to 18 2) 19 to 25 3) 26 to 30 4) 31 to 35 5) Under 16 6) Over 35");
  assert.equal(p.question, "How old are you?");
  assert.deepEqual(p.choices, ["16 to 18", "19 to 25", "26 to 30", "31 to 35", "Under 16", "Over 35"]);
});

await test("short inline list", () => {
  assert.deepEqual(parseMessage("2 of 8 Pick one? 1) A 2) B").choices, ["A", "B"]);
});

await test("list with ) on separate lines", () => {
  const p = parseMessage("2 of 8 What brings you here today?\n1) I need a job fast\n2) Not sure yet");
  assert.deepEqual(p.choices, ["I need a job fast", "Not sure yet"]);
});

await test("bold labels and loose Markdown lists", () => {
  const p = parseMessage("3 of 8 Which one?\n\n1. **Learn a trade**\n\n2. **Go to school**");
  assert.deepEqual(p.choices, ["Learn a trade", "Go to school"]);
});

await test("question with no counter splits greeting from question", () => {
  const p = parseMessage("Hi! I'm your career coach. No wrong answers.\n\nHow old are you?\n1) 16 to 18 2) 19 to 25");
  assert.equal(p.progress, null);
  assert.equal(p.intro, "Hi! I'm your career coach. No wrong answers.");
  assert.equal(p.question, "How old are you?");
  assert.deepEqual(p.choices, ["16 to 18", "19 to 25"]);
});

await test("counter after intro with no line break", () => {
  const p = parseMessage("Love that! 🙌 3 of 8 What are you doing right now? 1) Working 2) Not sure yet");
  assert.equal(p.intro, "Love that! 🙌");
  assert.deepEqual(p.progress, { current: 3, total: 8 });
  assert.equal(p.question, "What are you doing right now?");
});

await test("counter on its own line and Question prefix", () => {
  assert.equal(parseMessage("3 of 8\nWhat are you doing?\n1. A\n2. B").question, "What are you doing?");
  assert.deepEqual(parseMessage("Question 2 of 7: Which field?\n1. A\n2. B").progress, { current: 2, total: 7 });
});

await test("counter with no choices keeps free text question", () => {
  const p = parseMessage("6 of 7 Do you have a job in mind?\n\nType it here.");
  assert.deepEqual(p.progress, { current: 6, total: 7 });
  assert.equal(p.question, "Do you have a job in mind?");
  assert.equal(p.rest, "Type it here.");
});

await test("text that only looks like a counter stays plain", () => {
  for (const text of ["You are one of 8 people.", "About 3 of 8 people finish in a year.", "9 of 8 is odd. Is it?"]) {
    const p = parseMessage(text);
    assert.equal(p.progress, null, text);
    assert.equal(p.rest, text);
  }
});

await test("Pick up to 3 is read as multi select", () => {
  const text = "4 of 8 What do you enjoy? Pick up to 3.\n\n1. Cars\n2. Art or music\n3. Business\n4. Not sure yet";
  const p = parseMessage(text);
  assert.equal(p.question, "What do you enjoy? Pick up to 3.");
  assert.equal(p.choices.length, 4);
  assert.equal(pickLimit(text), 3);
  assert.equal(pickLimit("What do you enjoy? Choose up to three."), 3);
  assert.equal(pickLimit("How old are you?"), 0);
});

await test("numbered plan with no question is not a set of choices", () => {
  const text = "Your plan:\n1. Finish the GED (3 months)\n2. Apply to a program (1 month)\n3. Start classes (2 months)";
  const p = parseMessage(text);
  assert.deepEqual(p.choices, []);
  assert.equal(p.rest, text);
});

await test("very long list items are not choices", () => {
  const long = "x".repeat(130);
  assert.deepEqual(parseMessage("Which one?\n1. " + long + "\n2. Short").choices, []);
});

await test("text after the list goes to rest", () => {
  const p = parseMessage("2 of 8 Which?\n1. A\n2. B\n\nOr type your own.");
  assert.deepEqual(p.choices, ["A", "B"]);
  assert.equal(p.rest, "Or type your own.");
});

await test("sample result cards", () => {
  const p = parseMessage(SAMPLE_CARDS);
  assert.equal(p.cards.length, 3);
  assert.deepEqual(p.cards[0], {
    label: "Best fit",
    path: "Trade or apprenticeship",
    role: "Automotive service technician",
    why: "You love cars and fixing things, and you chose a trade.",
    time: "2 to 4 years",
    firstStep: "Ask your school counselor about auto or trade classes.",
  });
  assert.equal(p.cards[1].label, "Stretch");
  assert.equal(p.cards[1].role, "Diesel technician");
  assert.equal(p.cards[2].label, "Quick start");
  assert.equal(p.cards[2].firstStep, "List 3 shops.");
  assert.equal(p.intro, "");
  assert.equal(p.question, null);
  assert.deepEqual(p.choices, []);
  assert.equal(p.rest, "Share this plan with a parent, guardian or advisor.\n\nWant help with your first step this week, a resume, or a short summary?");
});

await test("cards with no line breaks give the same result", () => {
  const p = parseMessage(SAMPLE_CARDS.replace(/\n+/g, " "));
  const full = parseMessage(SAMPLE_CARDS);
  assert.deepEqual(p.cards, full.cards);
  assert.ok(p.rest.startsWith("Share this plan"));
  assert.ok(p.rest.endsWith("a short summary?"));
});

await test("cards with no space between blocks", () => {
  const p = parseMessage("**Best fit**Path: A Example role: B Why it fits: C Rough time: D First step this week: E.**Stretch**Path: F Example role: G Why it fits: H Rough time: I First step this week: J.");
  assert.equal(p.cards.length, 2);
  assert.equal(p.cards[0].firstStep, "E.");
  assert.equal(p.cards[1].path, "F");
});

await test("intro before cards and bold or heading variants", () => {
  const p = parseMessage("Here are your options.\n\n**Best fit:**\n**Path:** A\n**Example role:** B\n\n### Stretch\nPath: C\n\nBest fit Path: D");
  assert.equal(p.intro, "Here are your options.");
  assert.equal(p.cards[0].path, "A");
  assert.equal(p.cards[0].role, "B");
  assert.equal(p.cards[1].label, "Stretch");
  assert.equal(p.cards[1].path, "C");
  assert.equal(p.cards[2].path, "D");
});

await test("card labels in ordinary text stay as text", () => {
  for (const text of ["Your best fit is a trade.", "**Stretch** is a good word for this goal.", "Best fit depends on you."]) {
    const p = parseMessage(text);
    assert.deepEqual(p.cards, [], text);
    assert.equal(p.rest, text);
  }
});

await test("a field word inside a value stays in the value", () => {
  const p = parseMessage("**Best fit**\nPath: Trade\nWhy it fits: The path: a good one.");
  assert.equal(p.cards[0].why, "The path: a good one.");
});

await test("safety message is plain text with no choices", () => {
  const p = parseMessage(SAMPLE_SAFETY);
  assert.equal(p.rest, SAMPLE_SAFETY);
  assert.equal(p.intro, "");
  assert.equal(p.progress, null);
  assert.equal(p.question, null);
  assert.deepEqual(p.choices, []);
  assert.deepEqual(p.cards, []);
});

await test("resume style message keeps its line breaks", () => {
  const text = "Objective\n[The role you want]\n\nExperience\n[What you did]\n\nAnything else I can help with?";
  assert.equal(parseMessage(text).rest, text);
});

await test("empty and non text input", () => {
  const empty = { intro: "", progress: null, question: null, choices: [], cards: [], rest: "" };
  for (const value of ["", "   ", null, undefined, 7]) assert.deepEqual(parseMessage(value), empty);
});

await test("raw HTML is kept as inert text", () => {
  const text = "<img src=x onerror=alert(1)>";
  assert.equal(parseMessage(text).rest, text);
  assert.deepEqual(inlineSegments(text), [{ type: "text", text }]);
});

await test("inline segments make safety links", () => {
  const segs = inlineSegments(SAMPLE_SAFETY);
  assert.deepEqual(segs.filter((s) => s.type === "tel").map((s) => s.href), ["tel:911", "tel:988"]);
  const link = segs.find((s) => s.type === "link");
  assert.equal(link.href, "https://suicide.churchofjesuschrist.org/");
  assert.equal(link.text, "suicide.ChurchofJesusChrist.org");
  assert.equal(segs.map((s) => s.text).join(""), SAMPLE_SAFETY);
});

await test("only https becomes a link", () => {
  assert.deepEqual(inlineSegments("See https://example.org/a."), [
    { type: "text", text: "See " },
    { type: "link", text: "https://example.org/a", href: "https://example.org/a" },
    { type: "text", text: "." },
  ]);
  assert.deepEqual(inlineSegments("See http://example.org"), [{ type: "text", text: "See http://example.org" }]);
  assert.deepEqual(inlineSegments("[click](javascript:alert(1))").filter((s) => s.type === "link"), []);
  assert.deepEqual(inlineSegments("[click](http://example.org)"), [{ type: "text", text: "click" }]);
  assert.deepEqual(inlineSegments("[site](https://example.org)")[0].type, "link");
  assert.equal(safeHttpsUrl("https://user:pw@example.org"), null);
  assert.equal(safeHttpsUrl("not a url"), null);
});

await test("other numbers do not become phone links and bold is read", () => {
  assert.deepEqual(inlineSegments("Call 9880 or 1988 or $911"), [{ type: "text", text: "Call 9880 or 1988 or $911" }]);
  assert.deepEqual(inlineSegments("a **b** c"), [
    { type: "text", text: "a " }, { type: "bold", text: "b" }, { type: "text", text: " c" },
  ]);
});

await test("togglePick respects the limit and standalone choices", () => {
  assert.deepEqual(togglePick([], "A", 3), ["A"]);
  assert.deepEqual(togglePick(["A"], "A", 3), []);
  assert.deepEqual(togglePick(["A", "B", "C"], "D", 3), ["A", "B", "C"]);
  assert.deepEqual(togglePick(["A", "B"], "Not sure yet", 3), ["Not sure yet"]);
  assert.deepEqual(togglePick(["Nothing really"], "A", 3), ["A"]);
  assert.equal(["Cars", "Business"].join(", "), "Cars, Business");
});

await test("typed answers map to choices", () => {
  const choices = ["16 to 18", "19 to 25"];
  assert.equal(choiceFromTyped("2", choices), "19 to 25");
  assert.equal(choiceFromTyped("19 TO 25", choices), "19 to 25");
  assert.equal(choiceFromTyped("7", choices), "7");
  assert.equal(choiceFromTyped("something else", choices), "something else");
});

await test("age answers control the resume button", () => {
  assert.ok(isAgeQuestion("1 of 8: How old are you?"));
  assert.ok(!isAgeQuestion("What brings you here today?"));
  const allowed = (t) => RESUME_AGE_BANDS.includes(ageFromAnswer(t));
  for (const yes of ["19 to 25", "26 to 30", "31 to 35", "22", "I'm 30", "19-25"]) assert.ok(allowed(yes), yes);
  for (const no of ["16 to 18", "17", "Under 16", "Over 35", "15", "36", "not sure", "10 to 30"]) assert.ok(!allowed(no), no);
});

await test("resume file rules", () => {
  assert.equal(validateResume({ name: "a.pdf", size: 10 }), null);
  assert.equal(validateResume({ name: "a.DOCX", size: 10 }), null);
  assert.equal(validateResume({ name: "a.doc", size: MAX_RESUME_BYTES }), null);
  assert.match(validateResume({ name: "a.pdf", size: MAX_RESUME_BYTES + 1 }), /15 MB/);
  assert.match(validateResume({ name: "a.pdf.exe", size: 10 }), /PDF, Word, JPG or PNG/);
  assert.match(validateResume({ name: "noextension", size: 10 }), /PDF, Word, JPG or PNG/);
  assert.match(validateResume({ name: "a.heic", size: 10 }), /PDF, Word, JPG or PNG/);
  for (const ok of ["a.jpg", "a.JPEG", "a.png"]) {
    assert.equal(validateResume({ name: ok, size: 10 }), null);
    assert.equal(isResumeImage(ok), true);
    assert.equal(resumeUploadName(ok), "resume.jpg");
  }
  assert.equal(isResumeImage("a.pdf"), false);
  assert.equal(resumeMimeType("resume.jpg"), "image/jpeg");
  assert.deepEqual(START_AGE_CHOICES, ["16 to 18", "19 to 25", "26 to 30", "31 to 35", "Under 16", "Over 35"]);
  assert.match(validateResume({ name: "a.pdf", size: 0 }), /empty/);
  assert.equal(resumeUploadName("Jane Doe Resume.PDF"), "resume.pdf");
  assert.equal(resumeMimeType("resume.pdf"), "application/pdf");
});

await test("Direct Line URL helpers", () => {
  assert.equal(
    regionalSettingsUrl("https://abc.environment.api.powerplatform.com/powervirtualagents/botsbyschema/x/directline/token?api-version=2022-03-01-preview"),
    "https://abc.environment.api.powerplatform.com/powervirtualagents/regionalchannelsettings?api-version=2022-03-01-preview",
  );
  assert.equal(
    regionalSettingsUrl("https://HOST.example/copilotstudio/agenticruntime/botsbyschema/SCHEMA/directline/token?api-version=2022-03-01-preview"),
    "https://host.example/powervirtualagents/regionalchannelsettings?api-version=2022-03-01-preview",
  );
  assert.equal(directLineBase("https://unitedstates.directline.botframework.com/v3/directline"), "https://unitedstates.directline.botframework.com/v3/directline/");
  const expected = "https://europe.directline.botframework.com/v3/directline/";
  assert.equal(directLineBase("https://europe.directline.botframework.com/"), expected);
  assert.equal(directLineBase("https://europe.directline.botframework.com"), expected);
  assert.equal(directLineBase("https://europe.directline.botframework.com/v3/directline/"), expected);
  assert.throws(() => directLineBase("http://example.org/"));
});

await test("only bot messages pass the activity filter", () => {
  const bot = { id: "b", name: "Career Coach", role: "bot" };
  assert.ok(isBotMessage({ type: "message", from: bot, text: "Hi" }, "dl_me"));
  assert.ok(!isBotMessage({ type: "typing", from: bot }, "dl_me"));
  assert.ok(!isBotMessage({ type: "event", name: "thinking", from: bot }, "dl_me"));
  assert.ok(!isBotMessage({ type: "message", from: { id: "dl_me" }, text: "echo" }, "dl_me"));
  assert.ok(!isBotMessage({ type: "message", from: { id: "x", role: "user" } }, "dl_me"));
  assert.ok(!isBotMessage(null, "dl_me"));
  assert.ok(!isBotMessage({ type: "message", from: { id: "rewritten" }, text: "Hi" }, "dl_me"));
  assert.ok(isBotMessage({ type: "message", from: { id: "b1", name: "Career Coach" }, text: "Hi" }, "dl_me"));
  assert.ok(isBotMessage({ type: "message", from: { id: "b1" }, replyToId: "a1", text: "Hi" }, "dl_me"));
  assert.deepEqual(toMessage({ text: "Hi", suggestedActions: { actions: [{ type: "imBack", title: "Yes" }, { type: "openUrl", title: "No" }] } }), { text: "Hi", actions: ["Yes"] });
  assert.deepEqual(toMessage({}), { text: "", actions: [] });
});

await test("mock script parses as questions 1 to 8 then cards", async () => {
  for (const age of ["16 to 18", "19 to 25"]) {
    const transport = createMockTransport({ delayMs: 0 });
    const next = () => new Promise((resolve) => transport.onMessage(resolve));
    let waiting = next();
    await transport.connect();
    assert.match((await waiting).text, /how can i help you today/i);
    waiting = next();
    await transport.send("Hi");
    for (let n = 1; n <= 8; n += 1) {
      const message = await waiting;
      const p = parseMessage(message.text);
      assert.deepEqual(p.progress, { current: n, total: 8 });
      assert.ok(p.question && p.choices.length >= 2, "question " + n);
      assert.equal(pickLimit(message.text), n === 4 || n === 8 ? 3 : 0);
      waiting = next();
      await transport.send(n === 1 ? age : p.choices[0]);
    }
    const result = parseMessage((await waiting).text);
    assert.equal(result.cards.length, 3);
    assert.equal(result.rest.includes("Share this plan"), age === "16 to 18");
    waiting = next();
    await transport.send("test safety");
    const safety = parseMessage((await waiting).text);
    assert.deepEqual(safety.choices, []);
    assert.equal(safety.rest, SAMPLE_SAFETY);
    transport.disconnect();
  }
});

await test("mock starts at question 2 when a resume comes first", async () => {
  const transport = createMockTransport({ delayMs: 0 });
  const next = () => new Promise((resolve) => transport.onMessage(resolve));
  let waiting = next();
  await transport.connect();
  await waiting;
  waiting = next();
  await transport.upload(new Blob(["x"]), "resume.jpg", "My age is 19 to 25. I attached my resume.");
  assert.deepEqual(parseMessage((await waiting).text).progress, { current: 2, total: 8 });
  transport.disconnect();
});

console.log(passed + " passed, " + failures.length + " failed");
for (const failure of failures) console.error("FAIL: " + failure);
if (failures.length) process.exit(1);

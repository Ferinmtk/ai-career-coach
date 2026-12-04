// Pure functions that turn an agent message into display data.
// Nothing here touches the DOM or the network. Tested by test_parse.mjs.

const CARD_LABELS = ["Best fit", "Stretch", "Quick start"];
const CARD_FIELDS = [
  ["Path", "path"],
  ["Example role", "role"],
  ["Why it fits", "why"],
  ["Rough time", "time"],
  ["First step this week", "firstStep"],
];
const MAX_CHOICE_LENGTH = 120;
const PICK_RE = /\b(?:pick|choose|select)\s+up\s+to\s+(\d+|one|two|three|four|five)\b/i;
const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5 };
const CARD_START_RE = new RegExp(
  "\\*\\*\\s*(" + CARD_LABELS.join("|") + ")\\s*:?\\s*\\*\\*\\s*:?" +
    "|(?:^|(?<=\\n|[.!?]\\s*))#{0,4}\\s*(" + CARD_LABELS.join("|") + ")\\s*:?\\s*(?=\\*{0,2}Path\\*{0,2}\\s*:)",
  "gi",
);
// Closing lines the agent adds after the cards when line breaks are missing.
const CARD_CLOSING_RE = /\s(?=Share this plan\b|Want help with\b|Anything else I can help\b)/;

function cleanInline(text) {
  return text.replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
}

function normalise(raw) {
  return typeof raw === "string" ? raw.replace(/\r\n?/g, "\n").trim() : "";
}

function joinParts(parts) {
  return parts.map((p) => p.trim()).filter(Boolean).join("\n\n");
}

function canonicalLabel(found) {
  return CARD_LABELS.find((l) => l.toLowerCase() === found.toLowerCase());
}

// Reads one card body. The first use of each field label counts, so a label
// word inside a value stays in the value. Returns null when no field is found.
function parseCardBody(label, body) {
  const hits = [];
  for (const [name, key] of CARD_FIELDS) {
    const re = new RegExp("(?<![\\p{L}\\p{N}])\\*{0,2}" + name + "\\*{0,2}\\s*:\\s*\\*{0,2}\\s*", "u");
    const m = re.exec(body);
    if (m) hits.push({ key, start: m.index, end: m.index + m[0].length });
  }
  if (!hits.length) return null;
  hits.sort((a, b) => a.start - b.start);

  const card = { label, path: "", role: "", why: "", time: "", firstStep: "" };
  const extra = [body.slice(0, hits[0].start)];
  hits.forEach((hit, i) => {
    const next = hits[i + 1];
    if (next) {
      card[hit.key] = cleanInline(body.slice(hit.end, next.start));
      return;
    }
    // The last field ends at the line break or at a known closing line.
    let tail = body.slice(hit.end).replace(/^\s+/, "");
    let cut = tail.indexOf("\n");
    const closing = tail.search(CARD_CLOSING_RE);
    if (closing >= 0 && (cut < 0 || closing < cut)) cut = closing;
    if (cut < 0) cut = tail.length;
    card[hit.key] = cleanInline(tail.slice(0, cut));
    extra.push(tail.slice(cut));
  });
  return { card, extra: extra.map((t) => t.replace(/\*\*/g, "").trim()) };
}

function extractCards(text) {
  const marks = [...text.matchAll(CARD_START_RE)];
  if (!marks.length) return null;
  const cards = [];
  const before = [text.slice(0, marks[0].index)];
  const after = [];
  marks.forEach((m, i) => {
    const bodyStart = m.index + m[0].length;
    const bodyEnd = i + 1 < marks.length ? marks[i + 1].index : text.length;
    const parsed = parseCardBody(canonicalLabel(m[1] || m[2]), text.slice(bodyStart, bodyEnd));
    if (parsed) {
      cards.push(parsed.card);
      after.push(...parsed.extra);
    } else {
      (cards.length ? after : before).push(text.slice(m.index, bodyEnd));
    }
  });
  if (!cards.length) return null;
  return { cards, intro: joinParts(before), rest: joinParts(after) };
}

function cleanChoice(text) {
  return cleanInline(text).replace(/[,;]$/, "").replace(/\s+or$/i, "").trim();
}

// Walks markers 1, 2, 3 in order, so numbers inside a label cannot split it.
function readChain(text, firstMatch) {
  const delimiter = firstMatch[2];
  const escaped = delimiter === "." ? "\\." : "\\)";
  const start = firstMatch.index + firstMatch[1].length;
  let cursor = firstMatch.index + firstMatch[0].length;
  const items = [];
  for (let n = 2; ; n += 1) {
    const re = new RegExp("(^|\\s)\\*{0,2}" + n + escaped + "\\*{0,2}\\s+", "g");
    re.lastIndex = cursor;
    const m = re.exec(text);
    if (!m) break;
    items.push(text.slice(cursor, m.index));
    cursor = m.index + m[0].length;
  }
  if (!items.length) return null;
  const newline = text.indexOf("\n", cursor);
  const end = newline < 0 ? text.length : newline;
  items.push(text.slice(cursor, end));
  const choices = items.map(cleanChoice);
  if (choices.some((c) => !c || c.length > MAX_CHOICE_LENGTH)) return null;
  return { start, end, choices };
}

function findChoiceList(text) {
  for (const m of text.matchAll(/(^|\s)\*{0,2}1([.)])\*{0,2}\s+/g)) {
    const chain = readChain(text, m);
    if (chain) return chain;
  }
  return null;
}

// Finds "X of Y". Text such as "one of 8" or "top 3 of 8" is not a counter.
function findProgress(head, hasList) {
  const re = /(?<![\p{L}\p{N},][ \t]*)\(?\*{0,2}((?:Question|Step)\s+)?(\d{1,2})\s+of\s+(\d{1,2})(?!\d)\*{0,2}\)?\s*([:.\-\u2013\u2014]?)\*{0,2}\s*/giu;
  for (const m of head.matchAll(re)) {
    const current = Number(m[2]);
    const total = Number(m[3]);
    if (current < 1 || total < 2 || current > total || total > 30) continue;
    const following = head.slice(m.index + m[0].length).split(/\n\s*\n/)[0];
    if (hasList || m[1] || m[4] || following.includes("?")) {
      return { current, total, index: m.index, end: m.index + m[0].length };
    }
  }
  return null;
}

function lastParagraph(text) {
  const parts = text.trim().split(/\n\s*\n/);
  return parts[parts.length - 1];
}

// A numbered list is only a set of choices when it follows a question.
// This keeps plans and milestones as ordinary text.
function looksLikeQuestion(head) {
  const last = lastParagraph(head);
  return last.includes("?") || PICK_RE.test(last) || /\b(?:pick|choose|select|tap)\b/i.test(last);
}

function splitQuestion(head) {
  const trimmed = head.trim();
  const last = lastParagraph(trimmed);
  const earlier = trimmed.slice(0, trimmed.length - last.length);
  const mark = last.lastIndexOf("?");
  const anchor = mark >= 0 ? mark : last.replace(/[.!:\s]+$/, "").length;
  let start = 0;
  for (let i = anchor - 1; i >= 0; i -= 1) {
    if (".!?\n".includes(last[i])) {
      start = i + 1;
      break;
    }
  }
  return {
    intro: joinParts([earlier, last.slice(0, start)]),
    question: cleanInline(last.slice(start)),
  };
}

export function parseMessage(raw) {
  const result = { intro: "", progress: null, question: null, choices: [], cards: [], rest: "" };
  const text = normalise(raw);
  if (!text) return result;

  const found = extractCards(text);
  if (found) return { ...result, intro: found.intro, cards: found.cards, rest: found.rest };

  let list = findChoiceList(text);
  let progress = null;
  if (list) {
    const head = text.slice(0, list.start);
    progress = findProgress(head, true);
    if (!progress && !(head.trim() && looksLikeQuestion(head))) list = null;
  }
  if (!list) progress = findProgress(text, false);

  if (progress) {
    const head = list ? text.slice(0, list.start) : text;
    const after = head.slice(progress.end);
    const progressData = { current: progress.current, total: progress.total };
    if (list) {
      return {
        ...result,
        intro: head.slice(0, progress.index).trim(),
        progress: progressData,
        question: cleanInline(after) || null,
        choices: list.choices,
        rest: text.slice(list.end).trim(),
      };
    }
    const paragraphs = after.trim().split(/\n\s*\n/);
    return {
      ...result,
      intro: head.slice(0, progress.index).trim(),
      progress: progressData,
      question: cleanInline(paragraphs[0]) || null,
      rest: paragraphs.slice(1).join("\n\n").trim(),
    };
  }

  if (list) {
    const { intro, question } = splitQuestion(text.slice(0, list.start));
    return { ...result, intro, question, choices: list.choices, rest: text.slice(list.end).trim() };
  }
  return { ...result, rest: text };
}

// Returns the most a student may pick. Returns 0 when it is not a multi select.
export function pickLimit(text) {
  const m = PICK_RE.exec(typeof text === "string" ? text : "");
  if (!m) return 0;
  return NUMBER_WORDS[m[1].toLowerCase()] || Number(m[1]);
}

const EXCLUSIVE_RE = /^(?:not sure yet|nothing(?: yet| right now| really)?)$/i;

// Next list of picked labels. "Not sure yet" and "Nothing" stand alone.
export function togglePick(picked, label, max) {
  if (picked.includes(label)) return picked.filter((p) => p !== label);
  if (EXCLUSIVE_RE.test(label)) return [label];
  const kept = picked.filter((p) => !EXCLUSIVE_RE.test(p));
  return kept.length >= max ? kept : [...kept, label];
}

// A typed "2" means the second choice of a single select question.
export function choiceFromTyped(text, choices) {
  const typed = text.trim();
  if (/^\d{1,2}$/.test(typed)) {
    const hit = choices[Number(typed) - 1];
    if (hit) return hit;
  }
  return choices.find((c) => c.toLowerCase() === typed.toLowerCase()) || typed;
}

export function isAgeQuestion(text) {
  return /\bhow old are you\b|\bwhat is your age\b/i.test(typeof text === "string" ? text : "");
}

const AGE_BANDS = [
  { label: "16 to 18", low: 16, high: 18 },
  { label: "19 to 25", low: 19, high: 25 },
  { label: "26 to 30", low: 26, high: 30 },
  { label: "31 to 35", low: 31, high: 35 },
];
export const RESUME_AGE_BANDS = ["19 to 25", "26 to 30", "31 to 35"];
export const START_AGE_CHOICES = ["16 to 18", ...RESUME_AGE_BANDS, "Under 16", "Over 35"];

// Maps an age answer to its band. Returns null when it is outside 16 to 35 or unclear.
export function ageFromAnswer(text) {
  const t = typeof text === "string" ? text.trim().toLowerCase() : "";
  if (/\b(?:under|over)\b/.test(t)) return null;
  const range = /\b(\d{2})\s*(?:to|-|\u2013|\u2014)\s*(\d{2})\b/.exec(t);
  if (range) {
    const band = AGE_BANDS.find((b) => b.low === Number(range[1]) && b.high === Number(range[2]));
    return band ? band.label : null;
  }
  const single = /\b(\d{1,3})\b/.exec(t);
  if (!single) return null;
  const age = Number(single[1]);
  const band = AGE_BANDS.find((b) => age >= b.low && age <= b.high);
  return band ? band.label : null;
}

export const MAX_RESUME_BYTES = 15 * 1024 * 1024;
const RESUME_TYPES = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
};
const IMAGE_EXTENSIONS = ["jpg", "jpeg", "png"];

function extensionOf(name) {
  const m = /\.([a-z0-9]+)$/i.exec(typeof name === "string" ? name : "");
  return m ? m[1].toLowerCase() : "";
}

// Returns a message for the student. Returns null when the file is fine.
export function validateResume(file) {
  if (!RESUME_TYPES[extensionOf(file && file.name)]) return "Please choose a PDF, Word, JPG or PNG file.";
  if (file.size > MAX_RESUME_BYTES) return "That file is over the 15 MB limit. Please choose a smaller one.";
  if (!file.size) return "That file looks empty. Please choose another one.";
  return null;
}

export function isResumeImage(name) {
  return IMAGE_EXTENSIONS.includes(extensionOf(name));
}

// A student's file name often holds their own name, so it is replaced.
// The page turns every photo into a JPG before sending it.
export function resumeUploadName(name) {
  return "resume." + (isResumeImage(name) ? "jpg" : extensionOf(name));
}

export function resumeMimeType(name) {
  return RESUME_TYPES[extensionOf(name)] || "application/octet-stream";
}

export function safeHttpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

// Splits text into segments for safe rendering with textContent:
// plain text, bold, https links and tel links for 988 and 911.
export function inlineSegments(raw) {
  const text = typeof raw === "string" ? raw : "";
  const re = /\[([^\]\n]+)\]\(([^)\s]+)\)|(https:\/\/[^\s<>"'\])]+)|\*\*([^*\n]+)\*\*|(\bsuicide\.churchofjesuschrist\.org\b)|(?<![\d$.,-])\b(988|911)\b(?![\d,-]|\.\d)/gi;
  const out = [];
  let last = 0;
  const pushText = (t) => {
    if (!t) return;
    const prev = out[out.length - 1];
    if (prev && prev.type === "text") prev.text += t;
    else out.push({ type: "text", text: t });
  };
  for (const m of text.matchAll(re)) {
    pushText(text.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1] !== undefined) {
      const href = safeHttpsUrl(m[2]);
      if (href) out.push({ type: "link", text: m[1], href });
      else pushText(m[1]);
    } else if (m[3] !== undefined) {
      const trailing = /[.,;:!?]+$/.exec(m[3]);
      const url = trailing ? m[3].slice(0, -trailing[0].length) : m[3];
      const href = safeHttpsUrl(url);
      if (href) out.push({ type: "link", text: url, href });
      else pushText(url);
      if (trailing) pushText(trailing[0]);
    } else if (m[4] !== undefined) {
      out.push({ type: "bold", text: m[4] });
    } else if (m[5] !== undefined) {
      out.push({ type: "link", text: m[5], href: "https://" + m[5].toLowerCase() + "/" });
    } else {
      out.push({ type: "tel", text: m[6], href: "tel:" + m[6] });
    }
  }
  pushText(text.slice(last));
  return out;
}

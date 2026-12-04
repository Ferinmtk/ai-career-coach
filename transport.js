// All network code lives here. The page only uses the object returned by
// createTransport, so a new connection type can replace Direct Line by adding
// one implementation below. Every transport has the same shape:
//
//   connect()            Promise. Starts the conversation so the agent greets.
//   send(text)           Promise. Sends what the student typed or tapped.
//   upload(file, name, text)  Promise. Sends a resume under the given file name with a short message.
//   onMessage(callback)  callback gets { text, actions } for each agent message.
//   onStatus(callback)   callback gets "lost" or "ok" when polling breaks or recovers.
//   disconnect()         Stops all timers and requests.
//
// connect rejects with err.code "not_configured" when no agent is set up.

import { ageFromAnswer, resumeMimeType } from "./parse.js";

const API_VERSION = "2022-03-01-preview";
const POLL_MS = 1500;
const MAX_POLL_BACKOFF_MS = 15000;
const POLL_FAILURES_BEFORE_LOST = 5;

export async function createTransport({ mock }) {
  if (mock) return createMockTransport();
  let endpoint = "";
  try {
    const config = await import("./config.js");
    endpoint = config.TOKEN_ENDPOINT;
  } catch {
    // config.js is optional. A missing file is reported by connect below.
  }
  return createDirectLineTransport(endpoint);
}

// ---------- helpers that are safe to test without a network

export function regionalSettingsUrl(tokenEndpoint) {
  return new URL(tokenEndpoint).origin + "/powervirtualagents/regionalchannelsettings?api-version=" + API_VERSION;
}

// The settings call returns a host such as https://europe.directline.botframework.com/
// while the API sits under v3/directline. Both forms end up the same here.
export function directLineBase(value) {
  const url = new URL(value);
  if (url.protocol !== "https:") throw new Error("Direct Line URL must use https");
  const path = url.pathname.replace(/\/+$/, "");
  const full = /\/v3\/directline$/i.test(path) ? path : path + "/v3/directline";
  return url.origin + full + "/";
}

// Only agent messages reach the page. Typing and event activities carry
// progress and reasoning updates, so they are dropped here.
export function isBotMessage(activity, userId) {
  return Boolean(
    activity &&
      activity.type === "message" &&
      activity.from &&
      activity.from.id !== userId &&
      activity.from.role !== "user" &&
      // Direct Line echoes the student's own messages with a rewritten id and no
      // name. Agent messages carry a name or reply to a student message.
      (activity.from.role === "bot" || activity.from.name || activity.replyToId),
  );
}

export function toMessage(activity) {
  const list = (activity.suggestedActions && activity.suggestedActions.actions) || [];
  const actions = list
    .filter((a) => ["imBack", "postBack", "messageBack"].includes(a.type))
    .map((a) => a.title || a.text || (typeof a.value === "string" ? a.value : ""))
    .filter(Boolean);
  return { text: typeof activity.text === "string" ? activity.text : "", actions };
}

function isConfigured(endpoint) {
  if (typeof endpoint !== "string" || !endpoint || endpoint.includes("YOUR_")) return false;
  try {
    return new URL(endpoint).protocol === "https:";
  } catch {
    return false;
  }
}

function makeUserId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return "dl_" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------- Direct Line

export function createDirectLineTransport(tokenEndpoint) {
  let onMessage = () => {};
  let onStatus = () => {};
  let controller = null;
  let base = "";
  let token = "";
  let conversationId = "";
  let watermark = "";
  let userId = "";
  let seen = new Set();
  let pollTimer = null;
  let refreshTimer = null;
  let failures = 0;

  async function request(url, options = {}) {
    const res = await fetch(url, {
      credentials: "omit",
      cache: "no-store",
      signal: controller.signal,
      ...options,
    });
    if (!res.ok) {
      const err = new Error("Request failed with status " + res.status);
      err.status = res.status;
      throw err;
    }
    return res.json().catch(() => ({}));
  }

  function api(path, options = {}) {
    const headers = { Authorization: "Bearer " + token, ...(options.headers || {}) };
    return request(base + path, { ...options, headers });
  }

  function postJson(path, body) {
    return api(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  function activitiesPath() {
    return "conversations/" + encodeURIComponent(conversationId) + "/activities";
  }

  function scheduleRefresh(expiresIn) {
    clearTimeout(refreshTimer);
    const seconds = Number(expiresIn) > 0 ? Number(expiresIn) : 1800;
    refreshTimer = setTimeout(refresh, seconds * 750);
  }

  async function refresh() {
    try {
      const data = await api("tokens/refresh", { method: "POST" });
      if (data.token) token = data.token;
      scheduleRefresh(data.expires_in);
    } catch {
      // Polling reports the lost connection if the token really has expired.
    }
  }

  async function poll() {
    const signal = controller.signal;
    try {
      const query = watermark ? "?watermark=" + encodeURIComponent(watermark) : "";
      const data = await api(activitiesPath() + query);
      if (failures >= POLL_FAILURES_BEFORE_LOST) onStatus("ok");
      failures = 0;
      if (data.watermark !== undefined && data.watermark !== null) watermark = data.watermark;
      for (const activity of data.activities || []) {
        if (activity.id && seen.has(activity.id)) continue;
        if (activity.id) seen.add(activity.id);
        if (isBotMessage(activity, userId)) onMessage(toMessage(activity));
      }
    } catch {
      if (signal.aborted) return;
      failures += 1;
      if (failures === POLL_FAILURES_BEFORE_LOST) onStatus("lost");
    }
    if (signal.aborted) return;
    const wait = failures ? Math.min(POLL_MS * 2 ** failures, MAX_POLL_BACKOFF_MS) : POLL_MS;
    pollTimer = setTimeout(poll, wait);
  }

  function stopAll() {
    clearTimeout(pollTimer);
    clearTimeout(refreshTimer);
    if (controller) controller.abort();
  }

  return {
    onMessage(callback) {
      onMessage = callback;
    },
    onStatus(callback) {
      onStatus = callback;
    },
    async connect() {
      if (!isConfigured(tokenEndpoint)) {
        const err = new Error("No token endpoint is set");
        err.code = "not_configured";
        throw err;
      }
      stopAll();
      controller = new AbortController();
      seen = new Set();
      watermark = "";
      failures = 0;
      userId = makeUserId();

      const issued = await request(tokenEndpoint);
      if (!issued.token) throw new Error("The token endpoint returned no token");
      const settings = await request(regionalSettingsUrl(tokenEndpoint));
      const regional = settings.channelUrlsById && settings.channelUrlsById.directline;
      if (!regional) throw new Error("The settings call returned no Direct Line URL");
      base = directLineBase(regional);
      token = issued.token;

      const conversation = await api("conversations", { method: "POST" });
      if (!conversation.conversationId) throw new Error("No conversation was started");
      conversationId = conversation.conversationId;
      // Direct Line only accepts the token returned by the start call when it sends one.
      if (conversation.token) token = conversation.token;
      scheduleRefresh(conversation.expires_in || issued.expires_in);

      await postJson(activitiesPath(), {
        type: "event",
        name: "startConversation",
        from: { id: userId },
        locale: "en-US",
      });
      poll();
    },
    async send(text) {
      await postJson(activitiesPath(), {
        type: "message",
        from: { id: userId },
        locale: "en-US",
        textFormat: "plain",
        text,
      });
    },
    async upload(file, name, text) {
      const form = new FormData();
      form.append("file", new File([file], name, { type: resumeMimeType(name) }), name);
      form.append(
        "activity",
        new Blob(
          [JSON.stringify({ type: "message", from: { id: userId }, locale: "en-US", text: text || "I attached my resume." })],
          { type: "application/vnd.microsoft.activity" },
        ),
      );
      const path = "conversations/" + encodeURIComponent(conversationId) + "/upload?userId=" + encodeURIComponent(userId);
      await api(path, { method: "POST", body: form });
    },
    disconnect: stopAll,
  };
}

// ---------- Mock: scripted replies with no network. Open index.html?mock=1

const MOCK_SAFETY =
  "I'm really glad you told me. You matter. Are you thinking about suicide? If you are in danger right now, call 911. You can call or text 988 any time. There is also help at suicide.ChurchofJesusChrist.org. Please talk today with a parent, leader or someone you trust.";

const MOCK_CARDS =
  "**Best fit**\nPath: Trade or apprenticeship\nExample role: Automotive service technician\nWhy it fits: You love cars and fixing things. You also chose a trade.\nRough time: 2 to 4 years\nFirst step this week: Ask your school counselor about auto or trade classes.\n\n" +
  "**Stretch**\nPath: School or certificate\nExample role: Diesel technician\nWhy it fits: You enjoy building.\nRough time: 1 to 2 years\nFirst step this week: Look up programs.\n\n" +
  "**Quick start**\nPath: A job now\nExample role: Tire helper\nWhy it fits: You can earn.\nRough time: A few weeks\nFirst step this week: List 3 shops.\n\n";

const MOCK_OFFER = "Want help with your first step this week, a resume, finding job openings near you, checking a job post against what you have or a short summary?";
const MOCK_PRAISE = ["Nice pick! 👍", "Love that.", "Good to know!", "Awesome, thanks.", "Cool, nearly there."];

function numbered(options, marker) {
  return options.map((o, i) => (i + 1) + marker + " " + o).join("\n");
}

// Wording follows flow.json from the sponsor demo, Situation 1.
function mockQuestion(step, teen) {
  switch (step) {
    case 0:
      return "Hi! I'm your career coach. A few quick taps and I'll help you find your next step. No wrong answers. You can skip any question or type back to change an answer.\n\n1 of 8: How old are you?\n\n1) 16 to 18 2) 19 to 25 3) 26 to 30 4) 31 to 35 5) Under 16 6) Over 35";
    case 1:
      return "2 of 8 What brings you here today?\n\n" + numbered(["I don't know what to do", "I know what I want, help me get there", "I need a job fast", "Something went wrong and I'm starting over", "I'm applying but not getting hired", "Not sure yet"], ")");
    case 2:
      return (teen ? "Great that you're starting early! 🙌\n\n" : "") + "3 of 8 What are you doing right now?\n\n" + numbered(
        teen
          ? ["In high school", "Just finished high school", "Getting ready for a mission", "Working part time", "Not sure yet"]
          : ["Working", "In school or training", "Looking for work", "Home from a mission", "Caring for family", "Not sure yet"],
        ".",
      );
    case 3:
      return "4 of 8 What do you enjoy? Pick up to 3.\n\n" + numbered(
        teen
          ? ["Building or fixing things", "Helping people", "Gaming and tech", "Art or music", "Sports and outdoors", "Cars", "Business", "Not sure yet"]
          : ["Working with my hands", "Helping people", "Computers and tech", "Creating or design", "Numbers and business", "Being outdoors", "Organizing", "Leading or teaching", "Not sure yet"],
        ".",
      );
    case 4:
      return teen
        ? "5 of 8 What do people ask you to help with?\n\n" + numbered(["Fixing things", "Explaining stuff", "Making people feel welcome", "Organizing", "Creative stuff", "Computers or phones", "Not sure yet"], ".")
        : "5 of 8 What is the highest school you have finished?\n\n" + numbered(["Didn't finish high school", "High school or GED", "Some college or trade school", "Certificate or associate degree", "A college degree", "Not sure yet"], ".");
    case 5:
      return "6 of 8 Which sounds most like you?\n\n" + numbered(["Learn a trade", "Go to school", "Serve a mission first", "Start working now", "Not sure yet"], ".");
    case 6:
      return "7 of 8 How soon do you need to earn money?\n\n" + numbered(["Right now", "Within 6 months", "Within a year", "Not urgent", "Not sure yet"], ".");
    default:
      return "8 of 8 What might get in the way? Pick up to 3.\n\n" + numbered(["Getting around", "Money for training", "Feeling unsure of myself", "Not knowing where to start", "Nothing really", "Not sure yet"], ".");
  }
}

export function createMockTransport({ delayMs = 1000 } = {}) {
  let onMessage = () => {};
  let timers = new Set();
  let step = 0;
  let teen = false;
  let stopped = false;

  function reply(text, delay = delayMs) {
    const id = setTimeout(() => {
      timers.delete(id);
      onMessage({ text, actions: [] });
    }, delay);
    timers.add(id);
  }

  function result() {
    return MOCK_CARDS + (teen ? "Share this plan with a parent, guardian or advisor.\n\n" : "") + MOCK_OFFER;
  }

  function followUp(text) {
    if (/resume/i.test(text)) {
      return "Objective\n[The role you want]\n\nEducation\n[Your school]\n\nExperience\n[What you did]\n\nSkills\n[Your skills]\n\nAnything else I can help with?";
    }
    if (/job|opening/i.test(text)) {
      return "Which city or county in Utah are you in?";
    }
    if (/^(ogden|provo|orem|logan|st george|salt lake|.* county)/i.test(text.trim())) {
      return "Jobs from employers across Utah: https://jobs.utah.gov/jobseeker\nSearch for auto technician near " + text.trim() + ".\n\nFederal jobs: https://www.usajobs.gov/search/results/?k=automotive&l=" + encodeURIComponent(text.trim() + ", Utah") + "\n\nChurch jobs: https://careers.churchofjesuschrist.org/en/sites/ChurchEmployment/jobs?keyword=automotive&location=Utah\nSome Church jobs ask for Church membership.\n\nState of Utah jobs: https://statejobs.utah.gov\n\nCheck that a job is still open before you apply.";
    }
    if (/first step/i.test(text)) return "Your first step this week: List 3 shops. Anything else I can help with?";
    if (/summary/i.test(text)) return "Your plan starts with a trade path and one small step this week. Anything else I can help with?";
    return "This is practice mode so I only have a few scripted replies. Anything else I can help with?";
  }

  function answer(text) {
    const lower = text.toLowerCase();
    if (lower.includes("test safety")) return reply(MOCK_SAFETY);
    if (lower.includes("test slow")) return reply("Thanks for waiting. This reply took 12 seconds.", 12000);
    if (stopped) return reply("Tap Try a different path to begin again.");
    if (lower.trim() === "back") {
      if (step <= 1) return reply("This is the first question.\n\n" + mockQuestion(step, teen));
      if (step > 7) return reply("Your plan is ready above. Anything else I can help with?");
      step -= 1;
      return reply(mockQuestion(step, teen));
    }
    if (step === 0) {
      if (/under 16/i.test(text)) {
        stopped = true;
        return reply("Thanks for stopping by! This coach is for ages 16 and up. Until then, talk with a parent or youth leader about your ideas. They would love to help.");
      }
      if (/over 35/i.test(text)) {
        stopped = true;
        return reply("Thanks for reaching out. This coach is built for ages 16 to 35. A Church Employment Services advisor can help you directly. Your ward or branch leaders can help you connect with one.");
      }
      const band = ageFromAnswer(text);
      if (!band) return reply(mockQuestion(0, false));
      teen = band === "16 to 18";
    }
    step += 1;
    if (step > 8) return reply(followUp(text));
    if (step === 8) return reply(result());
    const praise = teen && step > 2 ? MOCK_PRAISE[(step - 3) % MOCK_PRAISE.length] + "\n\n" : "";
    return reply(praise + mockQuestion(step, teen));
  }

  return {
    onMessage(callback) {
      onMessage = callback;
    },
    onStatus() {},
    async connect() {
      reply("Hello, how can I help you today?");
    },
    async send(text) {
      answer(text);
    },
    async upload(file, name, text) {
      const notRead = "Thanks. Practice mode does not read or send your file.";
      if (step === 0 && ageFromAnswer(text)) {
        step = 1;
        reply(notRead + "\n\n" + mockQuestion(1, false));
      } else {
        reply(notRead + " Anything else I can help with?");
      }
    },
    disconnect() {
      timers.forEach(clearTimeout);
      timers = new Set();
    },
  };
}

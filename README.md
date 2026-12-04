# Career Coach student chat page

A static chat page for the Microsoft Copilot Studio agent called Career Coach. It reuses the look of the sponsor demo in `../web/public/`. It runs locally and nothing here deploys it.

## Known limit: the token address is not in the public docs

The standard Direct Line token URL (`/powervirtualagents/botsbyschema/SCHEMA/directline/token`) returned 404 with ErrorCode 4100 ObjectNotFound for this agent. The agent uses the newer `cliagent-1.0.0` template and its portal only offers an iframe embed or the Microsoft 365 Agents SDK.

This address does work and is the pattern in `config.example.js`:

    GET https://HOST/copilotstudio/agenticruntime/botsbyschema/SCHEMA/directline/token?api-version=2022-03-01-preview

It returned 200 with `token`, `expires_in` and `conversationId`, plus `access-control-allow-origin: *`. Microsoft's own webchat page uses it, followed by `HOST/powervirtualagents/regionalchannelsettings` and `https://unitedstates.directline.botframework.com/v3/directline/conversations`. **This address is not in Microsoft's public docs,** so it could change without notice.

All network code is in `transport.js`. To change the connection, add one implementation there with the methods listed at the top of that file (`connect`, `send`, `upload`, `onMessage`, `onStatus`, `disconnect`) and return it from `createTransport`. `parse.js` and the page do not need to change.

## Reply times

Replies typically take 3 to 12 seconds, with occasional slow first replies. The waiting text therefore appears after 10 seconds.

## Run it

From this folder:

    python3 -m http.server 8765

Then open one of these. Opening the file directly does not work as browsers block ES modules on `file://`.

- `http://localhost:8765/index.html?mock=1` is mock mode. It uses no network and no config.
- `http://localhost:8765/index.html` is the real agent and needs `config.js`.

## Mock mode

It replays questions 1 to 8 and then the result cards with a 1 second delay. Wording comes from the demo's `flow.json`. The cards are sample text.

- Type `test safety` to see the safety message.
- Type `test slow` to wait 12 seconds and see the "Still working on it" text.
- Choose 16 to 18 to see the resume button stay hidden. Choose an older band to see it appear.
- Tap "Start with my resume or a photo of it" to see the age check and then the upload box.

## Connect the real agent

Copy `config.example.js` to `config.js` and replace `YOUR_HOST` and `YOUR_SCHEMA`. The agent must be published.

`config.js` is in `.gitignore` so the URL stays out of the repository. This is not a secret from visitors: anyone who opens a hosted copy of this page can read the URL in their browser.

## How the Direct Line transport works

1. GET the token endpoint for a token.
2. GET `/powervirtualagents/regionalchannelsettings` on the same host for `channelUrlsById.directline`. `directLineBase` adds `v3/directline` when the value does not already include it.
3. POST `conversations` and use the token from that reply if it returns one.
4. POST the `startConversation` event so the agent greets.
5. Poll `activities` with the watermark every 1.5 seconds and POST student messages to the same path.

Only activities of type `message` from the agent are shown. Typing and event activities are dropped, so reasoning never appears.

## Decisions

- **Light theme only.** The demo turns its dark theme off, so this page matches it.
- **Old choices are disabled and hidden,** as in the demo. The student's answer stays as a bubble.
- **Resume files are sent as `resume.pdf`, `resume.doc` or `resume.docx`.** A file name often holds the student's name.
- **Photos are redrawn and sent as `resume.jpg`.** This removes data a phone stores in a photo, such as where it was taken. Both PNG and JPG were read by the published agent on 6 Nov 2026 with a fictional resume, although Microsoft only documents PDF and Word for this type of agent.
- **Age comes before upload.** A student who starts with a resume taps an age first, and the file picker only opens for 19 to 35. The age is what the student says it is, so the agent's own rules must still refuse files from younger students.
- **Numbered lists only become buttons after a question.** A numbered plan stays as text.
- **Typed answers:** a typed `2` is sent as the second choice of a single select question.

## Security and privacy

- Hiding the resume button is a convenience, not a security control. Anyone can call the upload endpoint directly or edit the page. The agent's own instructions must still refuse files from students aged 16 to 18.
- Agent text is rendered with `textContent`, so no raw HTML is used. Links are made for `https` only, plus `tel:` for 988 and 911.
- There is no analytics or browser storage. Messages live in memory until the page closes or the student taps Try a different path.
- The page has a Content Security Policy and loads no external scripts.

## Tests

    node test_parse.mjs

## Not verified

- This page against the real Direct Line service, including CORS on the settings and Direct Line calls and upload. The tests make no network calls and use mock mode.
- Whether this agent accepts file uploads or reads them. The portal embed sets `enableFileAttachment=false`.
- Whether real agent messages always match the formats in `parse.js`. Unknown text falls back to plain text.

## Design (19 November)

- Welcome screen with two ways to start, then the chat in a white card on a blue gradient.
- Wide screens (over 1080px) show a "Your journey" side panel: question steps, the student's answers so far and the five paths, ticked when they appear in the result cards. The panel is hidden on phones and tablets.
- Result cards are colour coded: green Best fit, purple Stretch, orange Quick start.
- Font is Plus Jakarta Sans, hosted in `fonts/` under the SIL Open Font License, so the page loads no outside font service.
- The page no longer shows "Leave out your name, phone and address". The coach's own rules still say it before a resume is shared.
- Round 2: landing screen (headline, two start buttons, example plan preview marked "Example"), soft moving background, progress ring, age answers as tiles, a "Your plan is ready" banner and a "Save or print my plan" button. Printing shows only the answers and the three cards.
- Three alternative looks in `themes.css`: add `?theme=warm` (cream, green and serif headlines), `?theme=dark` (night mode with cyan and violet) or `?theme=bold` (yellow with black outlines). No theme gives the blue design.
- Two layout variations in `layouts.css`: `?layout=focus` shows one big question at a time with tile answers, and `?layout=app` shows the coach inside a phone frame next to the journey panel. Layouts and themes combine, for example `?layout=focus&theme=warm`.

## Practice mode extras

- `?theme=glass` is a clean look with soft motion (frosted header, rounded cards, message style bubbles). Motion is off when the visitor's device asks for less motion.
- In practice mode (`?mock=1`) a **Sign in** button shows a demo of student suggestions 3, 7 and 8: sign in with an email code, "My chats" with saved plans, a profile they can add to, delete one chat and delete all data. It uses made up chats, sends no email and keeps the demo account only in that browser (`accounts-demo.js`). Real accounts wait for the sponsor's decision on sign in, where chats are stored, how long they are kept and consent for ages 16 to 18.

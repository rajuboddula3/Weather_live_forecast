# CLAUDE.md: Live Weather Agent

Chrome extension (Manifest V3, side panel): a live forecast plus a Claude agent that shows its full reasoning chain. An EAG V4 (TSAI) sample project. README.md has the user-facing docs; this file is for changing the code.

## Assignment requirements (don't break them)

1. **Multi-query loop with full history.** Every query sends all earlier messages: question, LLM replies, tool calls, tool results.
2. **Visible reasoning chain.** Every tool call and result is displayed, not only the final answer.
3. **At least 3 custom tools** that fit the use case (there are 4).
4. **Each tool has a clear name, a described schema and helpful error messages.**
5. **Very simple.** Plain JavaScript, no dependencies, no build step. Don't add a framework, bundler or package without being asked.

## Commands

```bash
node --test
```

Runs 11 tests in `test/test.mjs`. Needs internet (live Open-Meteo), no API key.

To run the extension: `chrome://extensions` > Developer mode > Load unpacked > this folder. After any edit, click ↻ there and reopen the panel.

## Layout

| File | Role |
|---|---|
| `tools.js` | Tool functions, `TOOLS` (name, description, `input_schema`, `run`), `runTool(name, input)` |
| `agent.js` | `SYSTEM` prompt, `callClaude()` (HTTP), `runAgent()` (the loop) |
| `sidepanel.js` | Forecast view, city search, settings, chat and step rendering |
| `sidepanel.html`, `sidepanel.css` | Markup, including the example questions, and styles |
| `log-writer.js` | `startLog()` saves each run, `mergeLogs()` adds runs to the existing Markdown, and the folder functions write it to disk |
| `LLM logs.md` | Generated output, committed to Git on purpose. Never edit by hand |
| `background.js` | Opens the side panel on icon click |
| `test/test.mjs` | Tests |

`tools.js` and `agent.js` must not use `chrome.*` or the DOM, because the tests import them in Node.

## How a question runs

1. `ask()` in `sidepanel.js` appends the city on screen, with coordinates, to the question.
2. `runAgent({ question, history, callLLM, onStep })` copies `history` and adds the question.
3. Each turn calls `callLLM(messages)`, then appends the reply's whole `content`.
4. `stop_reason: "tool_use"`: run all requested tools in parallel, append all results in **one** user message, and loop. `"end_turn"`: return the answer. Anything else throws.
5. `onStep` emits `query`, `thinking`, `tool_call`, `tool_result`, `tool_error` and `final`. `stepView()` draws each one.
6. A `get_live_forecast` result also updates the forecast on screen.

The loop stops with an error after `MAX_QUERIES` (10).

## Rules that are easy to break

**Conversation**
- `messages` is append-only. Never edit, trim or reorder it, and send thinking blocks back unchanged: the API ties them to the conversation and can reject an edited history.
- The panel keeps the new `history` only after a run succeeds, so a failed run can't leave a tool call without its result.
- Saving settings clears `history`, because thinking blocks belong to one account and model.
- Keep `SYSTEM` constant. Put changing facts in the user message or a tool result.

**Claude API**
- Called with plain `fetch`, since the official SDK would need a build step. `anthropic-dangerous-direct-browser-access` is required for calls from a browser.
- Opus 5.6 rejects `temperature`, `budget_tokens`, disabled thinking and forced `tool_choice`.
- `display: "summarized"` is what makes the reasoning visible. Without it, thinking text comes back empty.
- The models offered are the `<option>`s in `sidepanel.html`. The first one is the default.

**Tools**
- Tools throw `Error`s that say what went wrong **and what to do next**. `runAgent` sends them to Claude with `is_error: true`.
- Validate inputs inside the tool. The schemas aren't sent with `strict`, so Claude's input may not match them.
- Times are local to the place, as ISO strings without an offset. Slice them (`time.slice(11, 16)`). Don't pass them to `new Date()`, which would read them in the user's time zone.
- Units are °C and km/h everywhere, including the thresholds in `find_best_time`.
- `find_place` splits hints from the name and drops trailing words until something matches. `RENAMED` covers old names Open-Meteo doesn't know, such as Bangalore.
- The panel calls the same tools directly for its own forecast, search and air quality, so changing a result's shape affects both the UI and the agent.

**Logs**
- Each question is one `llmLog-<ISO time>` key in `chrome.storage.local`, saved after every step. Storage is only a queue: `writeLogFile()` adds finished runs to the file, then deletes them from storage.
- Each question is a `## Question N: …` section that follows the assignment's order: Query, LLM response, Tool call, Tool result, next Query, and so on to Final result. `mergeLogs()` reads N from those headings and spots duplicates by the `**Asked:**` line, so keep both if the layout changes.
- `mergeLogs()` must keep everything already in the file. Storage is wiped when the extension is removed, so never rebuild the file from storage alone (that lost entries once).
- The file is written with the File System Access API. The user picks the folder once, and its handle is kept in IndexedDB because `chrome.storage` can't hold it. Don't go back to `chrome.downloads`: it shows a download, or a save prompt, for every question.
- `showDirectoryPicker()` and `requestPermission()` only work from a click. `finish()` never prompts. Without permission it skips the file, and the logs wait in storage.
- Never pass the API key to `startLog()` or into a step.
- A new `onStep` type needs a case in both `stepView()` and `formatQuery()`.

**UI**
- Build elements with `el()`, which adds strings as plain text. Never put tool or model output into `innerHTML`.
- `latestLoad` and `latestSearch` discard slow, outdated replies. Keep them when changing loading or search.

## Common changes

- **Add a tool:** write the function in `tools.js`, add it to `TOOLS` with a description for the tool and every input, add tests for a good and a bad input, and update the README table. The loop, UI and logs need no change.
- **Add an example question:** add a `<button type="button">` inside `#examples` in `sidepanel.html`.
- **Call a new website:** add it to `host_permissions` in `manifest.json`.

## Testing notes

- `runAgent` takes `callLLM` as a parameter, so tests pass scripted replies instead of calling Claude.
- Folder writing was tested in Chrome with the browser's private file system standing in for a real folder. The real folder dialog, and permission after a restart, need a check by hand.
- Weather values change, so assert shapes and ordering, not numbers.
- The panel needs `chrome.storage.local`. To open it as an ordinary web page, stub that first.
- **Verified by the project owner on 2026-12-25:** a run against the real Claude API, and the unpacked extension loaded in Chrome. The automated tests cover neither, so check both by hand after changing `callClaude()`, `manifest.json` or the panel.

## Data source

Open-Meteo, no key: `geocoding-api`, `api` (forecast) and `air-quality-api`, all under `open-meteo.com`. Free for non-commercial use, and the attribution link in the panel's footer must stay.

## Secrets

The user's API key lives only in `chrome.storage.local`. Never write a key into the code, tests or docs.

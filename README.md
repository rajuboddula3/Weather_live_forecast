# Live Weather Agent

A Chrome side panel that shows a live forecast in the style of a weather app, with a Claude agent you can ask questions. The agent shows every step it takes: each query, tool call, tool result and error.

**Why an agent?** An LLM alone doesn't know the weather right now, so it can only guess. It's also unreliable at scoring dozens of hourly values by hand. Here, live data and arithmetic come from tools, and Claude decides which tools to use and explains the result.

## Features

- Current conditions, next 24 hours and a 10-day forecast, refreshed every 10 minutes while the panel is open
- Air quality, UV, feels-like, humidity, wind, sunrise and sunset
- City search with suggestions. "Paris, Texas", "Austin TX" and "London UK" all work
- Ask anything about the weather, with 8 example questions to start from
- Follow-up questions remember the conversation
- Every question is logged automatically to `LLM logs.md`, once you choose the folder

## Install

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and pick this folder.
3. Click the extension icon to open the side panel. The forecast works right away, without a key.
4. To use the agent, click ⚙, add a Claude API key from https://platform.claude.com and click **Save**.

There is nothing to build. After changing or updating the files, click ↻ on the extension in `chrome://extensions` and reopen the panel.

Agent questions are billed to your Anthropic account. You can choose the model in ⚙:

| Model | Notes |
|---|---|
| Claude Opus 5.6 (default) | Most capable. Requires 30-day data retention on the Anthropic account |
| Claude Haiku 5.5 | Cheapest |

## How it meets the assignment

| # | Requirement | How | Where |
|---|---|---|---|
| 1 | Call the LLM in a loop, each query carrying all past interaction | `messages` only grows, and all of it is sent with every query | `runAgent()` in `agent.js` |
| 2 | Show the reasoning chain | Every query, reasoning summary, tool call, result and error appears in the panel as it happens | `onStep` in `agent.js`, `stepView()` in `sidepanel.js` |
| 3 | At least 3 custom tools | 4 tools, listed below | `tools.js` |
| 4 | Clear names, described schemas, helpful errors | Every tool and input has a description. Errors say what to do next | `TOOLS` in `tools.js` |
| 5 | Keep it simple | Plain JavaScript, no dependencies, no build step | Whole project |

### The loop

```
Query 1  [question]                                  -> Claude asks for find_place
Query 2  [question, reply, result]                   -> Claude asks for get_live_forecast
Query 3  [question, reply, result, reply, result]    -> Claude asks for find_best_time
Query 4  [everything so far]                         -> final answer
```

This is a typical run. Claude chooses the tools and their order, so the number of queries varies, up to a limit of 10. If Claude asks for several tools at once, they run in parallel and their results go back together.

### The tools

| Tool | Inputs | Returns |
|---|---|---|
| `find_place` | `name` | Up to 5 matching places with coordinates |
| `get_live_forecast` | `place`, `latitude`, `longitude` | Local time, current conditions, next 24 hours, 10 days |
| `get_air_quality` | `latitude`, `longitude` | US AQI with its level, PM2.5, PM10, ozone |
| `find_best_time` | `latitude`, `longitude`, `date`, `duration_hours`, `ideal_min_temp`, `ideal_max_temp`, `daylight_only` (optional, default true) | The 3 best time windows that day, each with a score |

**How `find_best_time` scores.** Each hour starts at 100 and loses points. A window's score is the average of its hours, never below 0.

| Factor | Points lost |
|---|---|
| Rain | 0.6 per 1% chance |
| Temperature | 5 per °C outside the ideal range |
| Wind | 2 per km/h above 20 |
| UV | 5 per index point above 6 |

These weights are simple choices made for this project, not a scientific standard.

**Example errors**, which Claude reads and uses to correct itself:

- `No place called "Lodnonn" was found. Check the spelling, or try a larger city nearby.`
- `Invalid coordinates. Call find_place first and pass its latitude and longitude as numbers.`
- `No forecast for 2020-01-01. Choose a date from <first day> to <last day>.`

## LLM logs

After each question, the extension updates `LLM logs.md` with the question, each query, Claude's reasoning summaries, tool calls, tool responses, errors and the final answer. Each question gets its own numbered section, separated by a line. The newest is at the top, and earlier ones are never removed.

```
## Question 6: When is the best time to run tomorrow?
### Query 1
### LLM response       <- reasoning, and which tools it chose
### Tool call: get_live_forecast
### Tool result: get_live_forecast
### Query 2            <- sends everything above again
### LLM response
### Final result
```

Tool results are long, so they're folded. In GitHub or a Markdown preview, click one to open it. Your API key is never logged.

**Set it up once:** at the bottom of the panel, click **Choose project folder**, pick this project's folder and allow Chrome to edit files in it. From then on the file is updated silently after each question, with no download. The line next to the button shows where the log is going.

After a restart, Chrome may ask for permission again. If the button says **Allow**, click it. Nothing is lost in the meantime: unsaved questions wait in Chrome's storage and are added on the next save.

A question is added when its answer finishes, not while it is running. The "Last updated" time at the top shows the latest save. If your editor shows an older time, reopen the file. To start a fresh log, delete the file and the next question creates a new one.

## Questions to try

| Shows | Question |
|---|---|
| Several tools in a row | When is the best time for a 2-hour bike ride in London tomorrow? |
| Custom scoring | I want to play tennis for 2 hours in Bengaluru tomorrow, between 20 and 27 degrees. When? |
| Comparing cities | Rank Delhi, Mumbai and Chennai by air quality right now. |
| Memory | What's the weather in Paris tomorrow? Then: How does that compare with Rome? |
| Error handling | What's the weather in Zzqqxxville? |
| Not guessing | What will the weather be in Paris 30 days from now? |

## Files

| File | Purpose |
|---|---|
| `manifest.json` | Extension settings and permissions |
| `background.js` | Opens the side panel when the icon is clicked |
| `sidepanel.html`, `sidepanel.css`, `sidepanel.js` | The panel: forecast, search, settings, chat |
| `agent.js` | The agent loop and the Claude API call |
| `tools.js` | The 4 tools and their schemas |
| `log-writer.js` | Saves the logs |
| `LLM logs.md` | The logs, created after your first question |
| `test/test.mjs` | Tests |

## Tests

```bash
node --test
```

The 11 tests need Node.js and internet, but no API key. They use the live weather services and scripted replies in place of Claude, so they check the tools and the loop, not the quality of Claude's answers.

## Privacy

- The API key is stored unencrypted in this Chrome profile and sent only to `api.anthropic.com`. Never share the extension with a key written into the code.
- Questions, the city on screen and tool results go to Anthropic. City names and coordinates go to Open-Meteo.
- `LLM logs.md` is committed to Git, so anyone who can see the repository can read your questions and the city on screen. Look through it before each push.
- The extension can edit files only in the folder you choose for the logs, and only writes `LLM logs.md` there.
- The extension can't read your tabs or browsing history, and doesn't use your device's location. On first run it guesses a city from your time zone.

## Limits

- Covers live conditions, 10 days ahead and current air quality. No past weather or official storm alerts, so don't rely on it for safety decisions.
- Temperatures are in °C and wind in km/h.
- City names must be typed in English letters.
- The conversation is cleared when the panel closes or settings are saved. The logs are kept.

## Troubleshooting

| Problem | Fix |
|---|---|
| A change doesn't show up | Click ↻ in `chrome://extensions`, then reopen the panel |
| "Add your Claude API key to ask the agent." | Add the key in ⚙ |
| "Claude rejected the API key." | Copy the key again from the Claude Console |
| "Claude error (…)" | The message after it comes from Anthropic, for example low credit or a rate limit |
| `LLM logs.md` isn't updating | Look at the line at the bottom of the panel. Click **Choose project folder** or **Allow** if shown, or **Change folder** if the folder is wrong |
| The wrong city opens | Pick from the suggestions, or add the state or country |

## Credits

Weather, air quality and place data by [Open-Meteo](https://open-meteo.com/), free for non-commercial use without a key.

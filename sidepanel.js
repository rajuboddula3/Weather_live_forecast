import { runTool } from "./tools.js";
import { runAgent, callClaude } from "./agent.js";
import { startLog, logFolderStatus, chooseLogFolder, allowLogFolder } from "./log-writer.js";

const $ = (id) => document.getElementById(id);
const REFRESH_MS = 10 * 60 * 1000;

function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children); // strings are added as plain text, never as HTML
  return node;
}

// ---------- Weather view ----------
let current = null;  // { place, latitude, longitude }
let latestLoad = 0;  // ignores slow replies for a city the user already left

function icon(condition, isDay = true) {
  const c = condition.toLowerCase();
  if (c.includes("thunder")) return "⛈️";
  if (c.includes("snow")) return "🌨️";
  if (/rain|drizzle|shower/.test(c)) return "🌧️";
  if (c.includes("fog")) return "🌫️";
  if (c === "cloudy") return "☁️";
  if (c === "partly cloudy") return isDay ? "⛅" : "☁️";
  return isDay ? "☀️" : "🌙";
}
const deg = (t) => `${Math.round(t)}°`;
const rain = (pct) => (pct >= 10 ? `${pct}%` : "");
const weekday = (date) => new Date(`${date}T12:00`).toLocaleDateString("en", { weekday: "short" });

function tile(title, value, note) {
  return el("div", "card tile", el("h2", "", title), el("b", "", value), note);
}

function showForecast(f) {
  current = { place: f.place, latitude: f.latitude, longitude: f.longitude };
  chrome.storage.local.set({ lastPlace: current });
  const { current: now, daily, next_24_hours: hours } = f;
  const today = daily[0];

  const symbol = icon(now.condition);
  document.body.className = !now.is_day ? "night" : "🌧️⛈️🌨️".includes(symbol) ? "rain" : "☁️🌫️".includes(symbol) ? "cloudy" : "";
  $("place").textContent = f.place;
  $("temp").textContent = deg(now.temp);
  $("condition").textContent = now.condition;
  $("highLow").textContent = `H:${deg(today.high)}  L:${deg(today.low)}`;

  $("hourly").replaceChildren(...hours.map((h, i) => el("div", "hour",
    el("span", "", i ? h.time.slice(11, 16) : "Now"),
    el("span", "icon", icon(h.condition, h.is_day)),
    el("span", "rain-chance", rain(h.rain_chance_pct)),
    el("span", "", deg(i ? h.temp : now.temp)))));

  const min = Math.min(...daily.map((d) => d.low));
  const range = Math.max(...daily.map((d) => d.high)) - min || 1;
  $("daily").replaceChildren(...daily.map((d, i) => {
    const fill = el("i");
    fill.style.left = `${((d.low - min) / range) * 100}%`;
    fill.style.width = `${((d.high - d.low) / range) * 100}%`;
    return el("div", "day",
      el("span", "", i ? weekday(d.date) : "Today"), el("span", "icon", icon(d.condition)),
      el("span", "rain-chance", rain(d.rain_chance_pct)), el("span", "low", deg(d.low)),
      el("div", "bar", fill), el("span", "", deg(d.high)));
  }));

  const aqi = tile("Air quality (US AQI)", "…", "Loading");
  $("tiles").replaceChildren(aqi,
    tile("UV index, today's max", today.uv_max == null ? "–" : Math.round(today.uv_max), today.uv_max >= 6 ? "Use sun protection" : "Low to moderate"),
    tile("Feels like", deg(now.feels_like), `Actual ${deg(now.temp)}`),
    tile("Humidity", `${now.humidity_pct}%`, "Relative humidity"),
    tile("Wind", `${Math.round(now.wind_kmh)} km/h`, "At 10 m height"),
    tile("Sunset", today.sunset.slice(11), `Sunrise ${today.sunrise.slice(11)}`));
  runTool("get_air_quality", f).then(
    (a) => aqi.replaceWith(tile("Air quality (US AQI)", a.us_aqi, a.level)),
    () => aqi.replaceWith(tile("Air quality (US AQI)", "–", "Not available")));

  $("weather").hidden = false;
  $("status").textContent = `Live · local time ${now.local_time.slice(11)}`;
}

async function loadWeather(getPlace) {
  const load = ++latestLoad;
  $("status").textContent = "Loading live weather…";
  try {
    const forecast = await runTool("get_live_forecast", await getPlace());
    if (load === latestLoad) showForecast(forecast);
  } catch (err) {
    if (load === latestLoad) $("status").textContent = err.message;
  }
}

const label = (p) => [...new Set([p.name, p.region, p.country])].filter(Boolean).join(", ");
const toPlace = (p) => ({ place: [p.name, p.region || p.country].join(", "), latitude: p.latitude, longitude: p.longitude });

async function searchPlace(name) {
  return toPlace((await runTool("find_place", { name })).matches[0]);
}

let typingTimer;
let latestSearch = 0; // ignores slow suggestions for text that has since changed

function closeSuggestions() {
  clearTimeout(typingTimer);
  latestSearch++;
  $("suggestions").hidden = true;
}

function openPlace(getPlace) {
  closeSuggestions();
  $("city").value = "";
  loadWeather(getPlace);
}

// While typing, list matching places so the right "Paris" can be picked.
$("city").addEventListener("input", () => {
  closeSuggestions();
  const name = $("city").value.trim();
  if (name.length < 2) return;
  const search = latestSearch;
  typingTimer = setTimeout(async () => {
    const { matches } = await runTool("find_place", { name }).catch(() => ({ matches: [] }));
    if (search !== latestSearch || !matches.length) return;
    $("suggestions").replaceChildren(...matches.map((p) => {
      const button = el("button", "", label(p));
      button.type = "button";
      button.addEventListener("click", () => openPlace(() => toPlace(p)));
      return button;
    }));
    $("suggestions").hidden = false;
  }, 300);
});

$("search").addEventListener("submit", (e) => {
  e.preventDefault();
  const name = $("city").value;
  openPlace(() => searchPlace(name));
});
setInterval(() => current && loadWeather(() => current), REFRESH_MS);

// ---------- Settings ----------
$("settingsBtn").addEventListener("click", () => { $("settings").hidden = !$("settings").hidden; });
$("settings").addEventListener("submit", (e) => {
  e.preventDefault();
  chrome.storage.local.set({ apiKey: $("apiKey").value.trim(), model: $("model").value });
  history = []; // a conversation belongs to one key and model
  $("settings").hidden = true;
});

// ---------- Agent and its reasoning chain ----------
let history = []; // full conversation, sent again with every query

function details(className, title, data) {
  return el("details", `step ${className}`, el("summary", "", title), el("pre", "", JSON.stringify(data, null, 2)));
}

function stepView(s) {
  switch (s.type) {
    case "query": return el("div", "step query", `Query ${s.query} → Claude (sending ${s.messageCount} message${s.messageCount > 1 ? "s" : ""})`);
    case "thinking": return el("div", "step thinking", `💭 ${s.text}`);
    case "tool_call": return el("div", "step", `🔧 Tool call: ${s.name}`, el("pre", "", JSON.stringify(s.input, null, 2)));
    case "tool_result": return details("", `✅ Tool result: ${s.name}`, s.result);
    case "tool_error": return el("div", "step error", `⚠️ Tool error: ${s.name}. ${s.error}`);
    case "final": return el("div", "answer", s.text);
  }
}

async function ask(question) {
  if ($("askBtn").disabled) return;
  const { apiKey, model = $("model").value } = await chrome.storage.local.get(["apiKey", "model"]);
  if (!apiKey) {
    $("settings").hidden = false;
    $("apiKey").focus();
    $("status").textContent = "Add your Claude API key to ask the agent.";
    return;
  }
  $("askBtn").disabled = true;
  $("question").value = "";
  const add = (node) => { $("chat").append(node); node.scrollIntoView({ block: "nearest" }); };
  add(el("div", "question", question));
  // Tell the agent which city is on screen, so "tomorrow" or "here" makes sense.
  const context = current ? `\n(City on screen: ${current.place}, latitude ${current.latitude}, longitude ${current.longitude})` : "";
  const log = startLog({ question: question + context, model });
  try {
    const run = await runAgent({
      question: question + context,
      history,
      callLLM: (messages) => callClaude({ apiKey, model, messages }),
      onStep: (step) => {
        add(stepView(step));
        log.add(step);
        if (step.type === "tool_result" && step.name === "get_live_forecast") {
          latestLoad++;
          showForecast(step.result);
        }
      },
    });
    history = run.history;
  } catch (err) {
    add(el("div", "step error", err.message));
    log.add({ type: "error", error: err.message });
  } finally {
    await log.finish().catch((err) => add(el("div", "step error", `Could not save the log file: ${err.message}`)));
    $("askBtn").disabled = false;
    showLogStatus();
  }
}

$("ask").addEventListener("submit", (e) => { e.preventDefault(); ask($("question").value.trim()); });
$("examples").addEventListener("click", (e) => { if (e.target.matches("button")) ask(e.target.textContent); });

// ---------- LLM logs ----------
let logState = "none";

async function showLogStatus() {
  const { state, name } = await logFolderStatus();
  logState = state;
  $("logText").textContent = {
    none: "LLM logs.md is not being saved yet.",
    blocked: `Chrome needs your OK to update ${name}/LLM logs.md.`,
    ready: `Logging to ${name}/LLM logs.md`,
  }[state];
  $("logBtn").textContent = { none: "Choose project folder", blocked: "Allow", ready: "Change folder" }[state];
}

$("logBtn").addEventListener("click", async () => {
  try {
    await (logState === "blocked" ? allowLogFolder() : chooseLogFolder());
    await showLogStatus();
  } catch (err) {
    if (err.name === "AbortError") return; // the user closed the folder dialog
    $("logText").textContent = `Could not save the log file: ${err.message}`;
    logState = "none"; // the next click lets the user pick a folder again
    $("logBtn").textContent = "Choose project folder";
  }
});

// ---------- Start ----------
showLogStatus();
const saved = await chrome.storage.local.get(["lastPlace", "apiKey", "model"]);
$("apiKey").value = saved.apiKey ?? "";
if (saved.model) $("model").value = saved.model;
// First run: guess a city from the time zone, e.g. "Asia/Kolkata" gives "Kolkata".
const guess = Intl.DateTimeFormat().resolvedOptions().timeZone.split("/").at(-1).replaceAll("_", " ");
loadWeather(() => saved.lastPlace ?? searchPlace(guess));

// Run: node --test
// Uses the real weather services, and a scripted stand-in for Claude (no API key needed).
import test from "node:test";
import assert from "node:assert/strict";
import { TOOLS, runTool } from "../tools.js";
import { runAgent } from "../agent.js";
import { mergeLogs } from "../log-writer.js";

const HYD = { latitude: 17.384, longitude: 78.456 };

test("every tool has a name, description and described schema", () => {
  assert.ok(TOOLS.length >= 3);
  for (const t of TOOLS) {
    assert.ok(t.name && t.description);
    for (const p of Object.values(t.input_schema.properties)) assert.ok(p.description);
  }
});

test("find_place understands a region hint", async () => {
  const { matches } = await runTool("find_place", { name: "Paris, Texas" });
  assert.equal(matches[0].region, "Texas");
});

test("find_place handles the ways people type a city", async () => {
  const cases = {
    "Hyderabad India": "Telangana", "Austin TX": "Texas", "Dallas, TX, USA": "Texas", "London UK": "England",
    "Bangalore": "Karnataka", "New York City": "New York", "Paris": "Île-de-France Region",
  };
  for (const [name, region] of Object.entries(cases)) {
    assert.equal((await runTool("find_place", { name })).matches[0].region, region, name);
  }
});

test("live forecast has 24 hours and 10 days", async () => {
  const f = await runTool("get_live_forecast", { place: "Hyderabad", ...HYD });
  assert.equal(f.next_24_hours.length, 24);
  assert.equal(f.daily.length, 10);
  assert.equal(typeof f.current.temp, "number");
  const all = [...f.next_24_hours, ...f.daily];
  assert.ok(all.every((x) => x.condition !== "Unknown"));
});

test("air quality returns an AQI and a level", async () => {
  const a = await runTool("get_air_quality", HYD);
  assert.equal(typeof a.us_aqi, "number");
  assert.ok(a.level);
});

test("find_best_time returns windows ranked by score", async () => {
  const f = await runTool("get_live_forecast", { place: "Hyderabad", ...HYD });
  const r = await runTool("find_best_time", { ...HYD, date: f.daily[1].date, duration_hours: 2, ideal_min_temp: 15, ideal_max_temp: 24 });
  assert.equal(r.best.length, 3);
  assert.ok(r.best[0].score >= r.best[1].score && r.best[1].score >= r.best[2].score);
});

test("bad input gives helpful errors", async () => {
  await assert.rejects(runTool("find_place", { name: "Zzqqxxville" }), /Check the spelling/);
  await assert.rejects(runTool("get_live_forecast", { latitude: 999, longitude: 0 }), /Call find_place first/);
  await assert.rejects(runTool("find_best_time", { ...HYD, date: "2020-01-01", duration_hours: 2, ideal_min_temp: 15, ideal_max_temp: 24 }), /Choose a date from/);
  await assert.rejects(runTool("nope", {}), /Available tools/);
});

test("each query carries all past interaction, and tool errors go back to the LLM", async () => {
  const use = (id, name, input) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id, name, input }] });
  const script = [
    use("a", "find_place", { name: "Zzqqxxville" }),
    use("b", "find_place", { name: "Hyderabad" }),
    { stop_reason: "end_turn", content: [{ type: "text", text: "Done" }] },
  ];
  const sent = [], steps = [];
  const { answer, history } = await runAgent({
    question: "Weather?",
    callLLM: async (messages) => { sent.push(structuredClone(messages)); return script[sent.length - 1]; },
    onStep: (s) => steps.push(s.type),
  });
  assert.equal(answer, "Done");
  assert.deepEqual(sent.map((m) => m.length), [1, 3, 5]);
  assert.deepEqual(sent[2].slice(0, 3), sent[1]); // nothing dropped or changed
  assert.equal(sent[1][2].content[0].is_error, true);
  assert.equal(history.length, 6);
  assert.deepEqual(steps, ["query", "tool_call", "tool_error", "query", "tool_call", "tool_result", "query", "final"]);
});

test("the loop stops if the LLM never finishes", async () => {
  const callLLM = async () => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: "x", name: "nope", input: {} }] });
  await assert.rejects(runAgent({ question: "?", callLLM, onStep() {} }), /No final answer/);
});

test("the log follows the loop: query, LLM response, tool call, tool result, ..., final result", () => {
  const text = mergeLogs("", [{ started: "now", model: "m", question: "Weather?", steps: [
    { type: "query", query: 1, messageCount: 1 },
    { type: "thinking", text: "Look it up" },
    { type: "tool_call", id: "a", name: "find_place", input: { name: "Pune" } },
    { type: "tool_call", id: "b", name: "get_air_quality", input: {} },
    { type: "tool_error", id: "b", name: "get_air_quality", error: "Not found" }, // finishes first
    { type: "tool_result", id: "a", name: "find_place", result: { matches: [] } },
    { type: "query", query: 2, messageCount: 3 },
    { type: "final", text: "Sunny" },
  ] }, { started: "earlier", model: "m", question: "Rain?", steps: [
    { type: "query", query: 1, messageCount: 1 }, { type: "error", error: "Offline" },
  ] }]);
  assert.deepEqual(text.match(/^##+ .*/gm), [
    "## Question 2: Weather?", "### Query 1", "### LLM response",
    "### Tool call: find_place", "### Tool result: find_place",
    "### Tool call: get_air_quality", "### Tool result: get_air_quality (error)",
    "### Query 2", "### LLM response", "### Final result",
    "## Question 1: Rain?", "### Query 1", "### Final result",
  ]);
  for (const part of ["Look it up", '"name": "Pune"', '"matches": []', "Not found", "Sunny", "Offline"]) {
    assert.ok(text.includes(part), part);
  }
  assert.ok(!text.includes("undefined"));
});

test("saving to the log keeps earlier entries and never repeats one", () => {
  const run = (started, text) => ({ started, model: "m", question: "Q", steps: [{ type: "query", query: 1, messageCount: 1 }, { type: "final", text }] });
  const first = mergeLogs("", [run("day 1", "one")]);
  const second = mergeLogs(first, [run("day 2", "two"), run("day 1", "one")]);
  assert.equal(second.match(/^## /gm).length, 2);
  assert.ok(second.indexOf("day 2") < second.indexOf("day 1")); // newest first
  assert.ok(second.endsWith(first.slice(first.indexOf("## "))));
  assert.deepEqual(second.match(/^## .*/gm), ["## Question 2: Q", "## Question 1: Q"]);
  assert.match(second, /## Question 2: Q[\s\S]*### Final result\n\ntwo[\s\S]*## Question 1: Q[\s\S]*### Final result\n\none/);
  assert.equal(second.match(/^# LLM logs/gm).length, 1);
});

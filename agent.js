// The agent loop:
//   Query 1 -> LLM response -> tool call -> tool result ->
//   Query 2 -> LLM response -> tool call -> tool result -> ... -> final answer
// `messages` only ever grows, and ALL of it is sent with every query.
import { TOOLS, runTool } from "./tools.js";

const MAX_QUERIES = 10;

const SYSTEM = `You are a live weather assistant inside a Chrome extension.
- Every weather number, date and time you state must come from a tool result in this conversation. Never use memory or guesses. If you have no tool result for it, call a tool or say you don't know.
- Weather changes, so fetch fresh data for each new question.
- If a tool returns an error, read it, fix the input and try again.
- Answer in 2 to 4 short plain-text sentences without markdown. Lead with the direct answer, then the numbers behind it.`;

export async function callClaude({ apiKey, model, messages }) {
  let res;
  try {
    res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      signal: AbortSignal.timeout(120000),
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2026-10-21",
        "anthropic-dangerous-direct-browser-access": "true",
      },
      body: JSON.stringify({
        model,
        max_tokens: 16000,
        thinking: { type: "adaptive", display: "summarized" }, // readable reasoning for the chain
        output_config: { effort: "medium" },
        system: SYSTEM,
        tools: TOOLS.map(({ run, ...definition }) => definition),
        messages,
      }),
    });
  } catch {
    throw new Error("Could not reach Claude. Check the internet connection and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) throw new Error("Claude rejected the API key. Check it in Settings (⚙).");
  if (!res.ok) throw new Error(`Claude error (${res.status}): ${data.error?.message ?? "please try again"}`);
  return data;
}

// Returns the final answer and the full history (pass it back in for follow-up questions).
// onStep receives every step so the UI can show the reasoning chain live.
export async function runAgent({ question, history = [], callLLM, onStep }) {
  const messages = [...history, { role: "user", content: question }];

  for (let query = 1; query <= MAX_QUERIES; query++) {
    onStep({ type: "query", query, messageCount: messages.length });
    const reply = await callLLM(messages);

    if (reply.stop_reason === "refusal") throw new Error("Claude declined to answer this question.");
    if (reply.stop_reason !== "tool_use" && reply.stop_reason !== "end_turn") {
      throw new Error(`Claude stopped early (${reply.stop_reason}). Please try again.`);
    }

    messages.push({ role: "assistant", content: reply.content });
    const text = reply.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
    for (const b of reply.content) if (b.type === "thinking" && b.thinking) onStep({ type: "thinking", text: b.thinking });

    if (reply.stop_reason === "end_turn") {
      onStep({ type: "final", text });
      return { answer: text, history: messages };
    }
    if (text) onStep({ type: "thinking", text });

    // Run every tool Claude asked for. All results go back in one message.
    const calls = reply.content.filter((b) => b.type === "tool_use");
    const results = await Promise.all(calls.map(async (call) => {
      onStep({ type: "tool_call", id: call.id, name: call.name, input: call.input });
      try {
        const result = await runTool(call.name, call.input);
        onStep({ type: "tool_result", id: call.id, name: call.name, result });
        return { type: "tool_result", tool_use_id: call.id, content: JSON.stringify(result) };
      } catch (err) {
        onStep({ type: "tool_error", id: call.id, name: call.name, error: err.message });
        return { type: "tool_result", tool_use_id: call.id, content: err.message, is_error: true };
      }
    }));
    messages.push({ role: "user", content: results });
  }
  throw new Error(`No final answer after ${MAX_QUERIES} queries. Try a simpler question.`);
}

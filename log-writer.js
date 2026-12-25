// Automatically logs every question: the conversation, tool calls and tool responses.
// Each step is saved to Chrome storage as it happens. When a question ends,
// it is added to "LLM logs.md" directly on disk, inside a folder the user chose once.

const FILE_NAME = "LLM logs.md";
const PREFIX = "llmLog-";
const ABANDONED_MS = 15 * 60 * 1000; // e.g. the panel was closed before the answer arrived

// Starts the log for one question. The API key is never passed in, so it is never logged.
export function startLog({ question, model }) {
  const started = new Date();
  const key = `${PREFIX}${started.toISOString()}`;
  const run = { started: started.toLocaleString(), model, question, steps: [] };
  const save = () => chrome.storage.local.set({ [key]: run });
  return {
    add(step) { run.steps.push(step); return save(); },
    async finish() { run.done = true; await save(); await writeLogFile(); },
  };
}

// ---------- The chosen folder ----------
// Chrome storage can't hold a folder handle, so it is kept in IndexedDB.
function folderStore(mode, action) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("llm-logs", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("folder");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction("folder", mode);
      const request = action(tx.objectStore("folder"));
      tx.oncomplete = () => { open.result.close(); resolve(request.result); };
      tx.onerror = () => { open.result.close(); reject(tx.error); };
    };
  });
}
const getFolder = () => folderStore("readonly", (store) => store.get("handle"));
const WRITE = { mode: "readwrite" };

// state: "none" (no folder yet), "blocked" (Chrome wants permission again) or "ready"
export async function logFolderStatus() {
  const folder = await getFolder();
  if (!folder) return { state: "none" };
  const ready = (await folder.queryPermission(WRITE)) === "granted";
  return { state: ready ? "ready" : "blocked", name: folder.name };
}

// Both must be called from a click, because Chrome shows its own dialog.
export async function chooseLogFolder() {
  const folder = await window.showDirectoryPicker({ id: "llm-logs", ...WRITE });
  await folderStore("readwrite", (store) => store.put(folder, "handle"));
  await writeLogFile();
}
export async function allowLogFolder() {
  const folder = await getFolder();
  if ((await folder.requestPermission(WRITE)) === "granted") await writeLogFile();
}

// Adds finished questions to the file, then removes them from storage.
// Without a usable folder this does nothing: the logs wait in storage for the next write.
async function writeLogFile() {
  if ((await logFolderStatus()).state !== "ready") return;
  const all = await chrome.storage.local.get(null);
  // Skip a question still running in another window, unless it was abandoned long ago.
  const finished = (k) => all[k].done || Date.now() - new Date(k.slice(PREFIX.length)) > ABANDONED_MS;
  const keys = Object.keys(all).filter((k) => k.startsWith(PREFIX) && finished(k)).sort().reverse(); // newest first
  const file = await (await getFolder()).getFileHandle(FILE_NAME, { create: true });
  const oldText = await (await file.getFile()).text();
  const writer = await file.createWritable();
  await writer.write(mergeLogs(oldText, keys.map((k) => all[k])));
  await writer.close();
  await chrome.storage.local.remove(keys);
}

const json = (data) => `\`\`\`json\n${JSON.stringify(data, null, 2)}\n\`\`\``;

// Same order as the agent loop:
// Query 1, LLM response, Tool call, Tool result, Query 2, ... , LLM response, Final result
function formatSteps(steps) {
  const out = [];
  steps.forEach((s, i) => {
    if (s.type === "query") {
      const next = steps.findIndex((x, j) => j > i && x.type === "query");
      out.push(...formatQuery(s, steps.slice(i + 1, next < 0 ? undefined : next)));
    }
  });
  return out;
}

function formatQuery({ query, messageCount }, steps) {
  const calls = steps.filter((s) => s.type === "tool_call");
  const final = steps.find((s) => s.type === "final");
  const error = steps.find((s) => s.type === "error");
  const out = [`### Query ${query}`, query === 1
    ? `Sent the question${messageCount > 1 ? ` and ${messageCount - 1} earlier messages` : ""} (${messageCount} in total).`
    : `Sent everything above again, including the tool results (${messageCount} messages in total).`];

  if (calls.length || final) {
    out.push("### LLM response", ...steps.filter((s) => s.type === "thinking").map((s) => `**Reasoning:** ${s.text}`),
      calls.length ? `**Decision:** call ${calls.map((c) => `\`${c.name}\``).join(", ")}` : "**Decision:** no more tools needed, give the final result");
  }
  for (const call of calls) { // tools can run in parallel, so match each result to its call by id
    out.push(`### Tool call: ${call.name}`, json(call.input));
    const reply = steps.find((s) => s.id === call.id && s !== call);
    if (reply?.type === "tool_error") out.push(`### Tool result: ${call.name} (error)`, reply.error);
    // Results are long, so they are folded: click to open in GitHub or a Markdown preview.
    else if (reply) out.push(`### Tool result: ${call.name}`, `<details><summary>Show result</summary>\n\n${json(reply.result)}\n\n</details>`);
  }
  if (final) out.push("### Final result", final.text);
  if (error) out.push("### Final result", `No answer. The run failed: ${error.error}`);
  return out;
}

const asked = (r) => `**Asked:** ${r.started} · **Model:** ${r.model}`; // also identifies an entry

// One section per question.
function formatRun(r, number) {
  const [question, ...context] = r.question.split("\n");
  const ended = ["final", "error"].includes(r.steps.at(-1)?.type);
  return [`## Question ${number}: ${question}`, asked(r), ...context, ...formatSteps(r.steps),
    ...(ended ? [] : ["### Final result", "No answer. The panel was closed before the run finished."]), "---"].join("\n\n") + "\n";
}

// Puts new questions (newest first) above the ones already in the file.
// Existing entries are never changed or removed.
export function mergeLogs(oldText, runs, now = new Date().toLocaleString()) {
  const start = oldText.search(/^## /m); // everything before the first question is the header
  const oldEntries = start < 0 ? "" : oldText.slice(start);
  const lastNumber = Math.max(0, ...[...oldEntries.matchAll(/^## Question (\d+):/gm)].map((m) => Number(m[1])));
  const fresh = runs.filter((r) => !oldEntries.includes(asked(r)));
  const added = fresh.map((r, i) => formatRun(r, lastNumber + fresh.length - i));
  return [`# LLM logs\n\nWritten automatically by Live Weather Agent. Newest question first. Last updated: ${now}\n\n---\n`,
    ...added, oldEntries].filter(Boolean).join("\n");
}

#!/usr/bin/env node
// A stand-in model that records what a harness sends (#1386). It lets a real harness run with no model account and no token
// cost, and shows what the model would have received, for example after a compaction, a resume or in a subagent.
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const USAGE = `Usage: node scripts/stub-model.mjs <port> <log-dir>
Answers the Anthropic Messages API (/v1/messages) and OpenAI chat completions (/v1/chat/completions) on 127.0.0.1.
Each request body is written to <log-dir>/req-NNN.json. Headers are never written.
Words in the newest prompt steer the reply:
  SHELL<<command>>  call the shell tool
  SPAWN<<prompt>>   start a subagent
  TEAM<<prompt>>    start a named teammate (Claude Code)
  BIG               report a nearly full context, to set off an automatic compaction
The first directive wins, and ends at the last >> on its line. Claude Code's system reminders do not steer.
Claude Code: ANTHROPIC_BASE_URL=http://127.0.0.1:<port> and any ANTHROPIC_API_KEY, with a scratch HOME.
OpenCode: an @ai-sdk/openai-compatible provider with baseURL http://127.0.0.1:<port>/v1, with a scratch HOME.`;

// OpenCode refuses a compaction whose summary does not follow its template.
const SUMMARY = ["Objective", "Requirements", "Decisions", "Work State", "Next Move", "Relevant Files", "Important Context"]
  .map((h) => `## ${h}\n- (stub)`)
  .join("\n\n");

const textOf = (m) => {
  if (typeof m?.content === "string") return m.content;
  return (m?.content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
};

// Claude Code puts CLAUDE.md, memory and hook text in the user's turn. It is recorded, but it does not steer the reply.
const withoutReminders = (text) => text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "");

/**
 * The outermost directive, if the prompt holds one. It ends at the last `>>` on its first line, so that a redirect or a
 * nested directive stays inside it, or at the first `>>` on a later line.
 */
const directive = (text) => {
  const open = /(SHELL|SPAWN|TEAM)<</.exec(text);
  if (!open) return undefined;
  const from = open.index + open[0].length;
  const newline = text.indexOf("\n", from);
  const sameLine = text.slice(from, newline < 0 ? text.length : newline).lastIndexOf(">>");
  const end = sameLine < 0 ? text.indexOf(">>", from) : from + sameLine;
  return end < 0 ? undefined : { kind: open[1], body: text.slice(from, end) };
};

const fill = (text) => (/\bBIG\b/.test(text) ? 990_000 : 1000);

/** The tool call the prompt asks for, among the tools the request offers. */
function toolCall(text, offered) {
  const asked = directive(text);
  if (!asked) return undefined;
  const first = (...names) => names.find((n) => offered.has(n));
  if (asked.kind === "SHELL") {
    const name = first("Bash", "shell", "bash");
    return name && { name, input: { command: asked.body, description: "stub" } };
  }
  const name = first("Agent", "subagent", "task");
  if (!name) return undefined;
  const input = { description: "stub child", prompt: asked.body, subagent_type: "general-purpose", agent: "general", run_in_background: false };
  return { name, input: asked.kind === "TEAM" ? { ...input, name: "mate" } : input };
}

const json = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

function anthropic(body, n, res) {
  const last = body.messages.findLast((m) => m.role === "user");
  const answered = Array.isArray(last?.content) && last.content.some((b) => b.type === "tool_result");
  const text = answered ? "" : withoutReminders(textOf(last));
  const call = toolCall(text, new Set((body.tools ?? []).map((t) => t.name)));
  const block = call
    ? { type: "tool_use", id: `toolu_${n}`, name: call.name, input: call.input }
    : { type: "text", text: `<summary>stub summary ${n}</summary> stub reply ${n}` };
  const stop = call ? "tool_use" : "end_turn";
  const usage = { input_tokens: fill(text), output_tokens: 10 };
  const message = { id: `msg_${n}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage };
  if (!body.stream) return json(res, 200, { ...message, content: [block], stop_reason: stop });
  res.writeHead(200, { "content-type": "text/event-stream" });
  const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  send("message_start", { message });
  send("content_block_start", { index: 0, content_block: call ? { ...block, input: {} } : { type: "text", text: "" } });
  send("content_block_delta", { index: 0, delta: call ? { type: "input_json_delta", partial_json: JSON.stringify(call.input) } : { type: "text_delta", text: block.text } });
  send("content_block_stop", { index: 0 });
  send("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 10 } });
  send("message_stop", {});
  res.end();
}

function openai(body, n, res) {
  const last = body.messages.at(-1);
  const text = last?.role === "user" ? textOf(last) : "";
  const call = toolCall(text, new Set((body.tools ?? []).map((t) => t.function?.name)));
  const reply = text.includes("structured summary") ? SUMMARY : `stub reply ${n}`;
  const message = call
    ? { role: "assistant", tool_calls: [{ index: 0, id: `call_${n}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.input) } }] }
    : { role: "assistant", content: reply };
  const finish_reason = call ? "tool_calls" : "stop";
  const prompt_tokens = fill(text);
  const usage = { prompt_tokens, completion_tokens: 10, total_tokens: prompt_tokens + 10 };
  const base = { id: `chatcmpl-${n}`, created: 0, model: body.model };
  if (!body.stream) return json(res, 200, { ...base, object: "chat.completion", choices: [{ index: 0, message, finish_reason }], usage });
  res.writeHead(200, { "content-type": "text/event-stream" });
  const send = (data) => res.write(`data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", ...data })}\n\n`);
  send({ choices: [{ index: 0, delta: message }] });
  send({ choices: [{ index: 0, delta: {}, finish_reason }], usage });
  res.end("data: [DONE]\n\n");
}

/** The stub as a server that is not yet listening. */
export function createStub(logDir) {
  mkdirSync(logDir, { recursive: true });
  // Number on from what is there, so that a restarted stub keeps an earlier run's requests.
  let n = readdirSync(logDir).reduce((max, file) => Math.max(max, Number(/^req-(\d+)\.json$/.exec(file)?.[1] ?? 0)), 0);
  return createServer((req, res) => {
    let raw = "";
    req.setEncoding("utf8"); // a character can be split between two chunks
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const path = (req.url ?? "").split("?")[0];
      const isAnthropic = path === "/v1/messages";
      const isOpenai = path === "/v1/chat/completions";
      if (req.method === "POST" && path === "/v1/messages/count_tokens") return json(res, 200, { input_tokens: 1000 });
      if (req.method !== "POST" || !(isAnthropic || isOpenai)) return json(res, 404, { error: "not found" });
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        body = undefined;
      }
      if (!Array.isArray(body?.messages)) return json(res, 400, { error: "expected a JSON body with messages" });
      n += 1;
      writeFileSync(join(logDir, `req-${String(n).padStart(3, "0")}.json`), JSON.stringify(body, null, 1), { mode: 0o600 });
      return (isAnthropic ? anthropic : openai)(body, n, res);
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [port, logDir] = process.argv.slice(2);
  if (!port || !logDir || port === "--help" || port === "-h") {
    console.log(USAGE);
    process.exit(port === "--help" || port === "-h" ? 0 : 2);
  }
  createStub(logDir).listen(Number(port), "127.0.0.1", () => console.log(`stub model on http://127.0.0.1:${port}, requests in ${logDir}`));
}

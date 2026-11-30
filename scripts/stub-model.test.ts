// #1386: the stand-in model the harness probes run against.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error a plain script with no types
import { createStub } from "./stub-model.mjs";

let dir: string;
let server: Server;
let base: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "stub-model-"));
  server = createStub(dir) as Server;
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
  rmSync(dir, { recursive: true, force: true });
});

const post = (path: string, body: unknown) =>
  fetch(`${base}${path}`, { method: "POST", headers: { authorization: "Bearer secret-header" }, body: typeof body === "string" ? body : JSON.stringify(body) });

const user = (content: unknown) => ({ role: "user", content });
const claudeTools = [{ name: "Bash" }, { name: "Agent" }];
const openTools = ["shell", "subagent"].map((name) => ({ type: "function", function: { name } }));

describe("the stub model", () => {
  it("records the request body and never a header", async () => {
    await post("/v1/messages?beta=true", { model: "m", messages: [user("hello")] });
    const [first] = readdirSync(dir).sort();
    const text = readFileSync(join(dir, first!), "utf8");
    expect(JSON.parse(text).messages[0].content).toBe("hello");
    expect(text).not.toContain("secret-header");
  });

  it("answers Claude Code with text, a shell call, a subagent, a teammate and a full context", async () => {
    const ask = async (content: unknown, tools = claudeTools) => (await post("/v1/messages", { model: "m", messages: [user(content)], tools })).json() as Promise<any>;
    expect((await ask("plain")).content[0].type).toBe("text");
    expect((await ask("SHELL<<echo hi>>")).content[0]).toMatchObject({ name: "Bash", input: { command: "echo hi" } });
    expect((await ask([{ type: "text", text: "SPAWN<<child>>" }])).content[0].input).toMatchObject({ prompt: "child" });
    expect((await ask("TEAM<<mate>>")).content[0].input).toMatchObject({ name: "mate", prompt: "mate" });
    expect((await ask("BIG")).usage.input_tokens).toBeGreaterThan(900_000);
    // A tool the request does not offer is not called, an unclosed directive is plain text, and a tool's result gets text.
    expect((await ask("SHELL<<x>>", [])).stop_reason).toBe("end_turn");
    expect((await ask("SPAWN<<x>>", [])).stop_reason).toBe("end_turn");
    expect((await ask("SHELL<<never closed")).stop_reason).toBe("end_turn");
    expect((await ask([{ type: "tool_result", content: "SHELL<<again>>" }])).stop_reason).toBe("end_turn");
  });

  it("streams both kinds of Claude Code reply", async () => {
    for (const [content, delta] of [["plain", "text_delta"], ["SHELL<<ls>>", "input_json_delta"]]) {
      const res = await post("/v1/messages", { model: "m", stream: true, messages: [user(content)], tools: claudeTools });
      const text = await res.text();
      expect(text).toContain(delta);
      expect(text).toContain("message_stop");
    }
  });

  it("answers OpenCode, with a summary in its template when asked to compact", async () => {
    const ask = async (content: string) => (await post("/v1/chat/completions", { model: "m", messages: [user(content)], tools: openTools })).json() as Promise<any>;
    expect((await ask("plain")).choices[0].message.content).toMatch(/^stub reply/);
    expect((await ask("write a structured summary")).choices[0].message.content).toContain("## Work State");
    expect((await ask("SHELL<<ls>>")).choices[0].message.tool_calls[0].function.name).toBe("shell");
    expect((await ask("SPAWN<<go>>")).choices[0].message.tool_calls[0].function.name).toBe("subagent");
    const stream = await post("/v1/chat/completions", { model: "m", stream: true, messages: [{ role: "tool", content: "done" }] });
    expect(await stream.text()).toContain("data: [DONE]");
  });

  it("counts tokens and refuses everything else", async () => {
    expect(((await (await post("/v1/messages/count_tokens", {})).json()) as any).input_tokens).toBe(1000);
    expect((await post("/v1/other", {})).status).toBe(404);
    expect((await fetch(`${base}/v1/messages`)).status).toBe(404);
    expect((await post("/v1/messages", "not json")).status).toBe(400);
    expect((await post("/v1/messages", { model: "m" })).status).toBe(400);
  });

  const claude = async (content: unknown) => (await post("/v1/messages", { model: "m", messages: [user(content)], tools: claudeTools })).json() as Promise<any>;

  it("keeps a redirect and a nested directive inside the outer one", async () => {
    expect((await claude("SHELL<<echo hi >> notes.md>>")).content[0].input.command).toBe("echo hi >> notes.md");
    expect((await claude("SPAWN<<SHELL<<ls>>>> then stop")).content[0]).toMatchObject({ name: "Agent", input: { prompt: "SHELL<<ls>>" } });
    expect((await claude("SHELL<<echo a\necho b>>")).content[0].input.command).toBe("echo a\necho b");
  });

  it("is not steered by what the harness injects as a system reminder", async () => {
    const reminder = { type: "text", text: "<system-reminder>\nBIG SHELL<<from memory>>\n</system-reminder>" };
    const reply = await claude([reminder, { type: "text", text: "plain" }]);
    expect(reply.stop_reason).toBe("end_turn");
    expect(reply.usage.input_tokens).toBe(1000);
  });

  it("answers a request that offers a tool with no function", async () => {
    const res = await post("/v1/chat/completions", { model: "m", messages: [user("SHELL<<ls>>")], tools: [{ type: "custom" }, ...openTools] });
    expect(((await res.json()) as any).choices[0].message.tool_calls[0].function.name).toBe("shell");
  });

  it("records a character that arrives in two chunks", async () => {
    const bytes = Buffer.from(JSON.stringify({ model: "m", messages: [user("é")] }));
    const cut = bytes.indexOf(Buffer.from("é")) + 1;
    const req = request(`${base}/v1/messages`, { method: "POST" });
    const done = new Promise<void>((resolve, reject) => req.on("error", reject).on("response", (res) => res.resume().on("end", resolve)));
    server.once("request", (incoming) => incoming.once("data", () => req.end(bytes.subarray(cut))));
    req.write(bytes.subarray(0, cut));
    await done;
    const newest = readdirSync(dir).sort().at(-1)!;
    expect(JSON.parse(readFileSync(join(dir, newest), "utf8")).messages[0].content).toBe("é");
  });

  it("does not overwrite an earlier run's requests", async () => {
    const before = readFileSync(join(dir, "req-001.json"), "utf8");
    const again = createStub(dir) as Server;
    await new Promise<void>((done) => again.listen(0, "127.0.0.1", done));
    const count = readdirSync(dir).length;
    await fetch(`http://127.0.0.1:${(again.address() as AddressInfo).port}/v1/messages`, { method: "POST", body: JSON.stringify({ model: "m", messages: [user("second run")] }) });
    again.closeAllConnections();
    await new Promise<void>((done) => again.close(() => done()));
    expect(readFileSync(join(dir, "req-001.json"), "utf8")).toBe(before);
    expect(readdirSync(dir)).toHaveLength(count + 1);
  });

  it("explains itself", () => {
    const script = join(import.meta.dirname, "stub-model.mjs");
    expect(execFileSync(process.execPath, [script, "--help"], { encoding: "utf8" })).toContain("SHELL<<command>>");
    expect(spawnSync(process.execPath, [script]).status).toBe(2);
  });
});

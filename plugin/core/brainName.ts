// Which tool calls are the brain's (#1401, SPEC 13.7). One test, in a file of its own so the feed, the failure record and the recording can ask it
// without reading the tools themselves. Claude Code names an MCP tool `mcp__podium-reporter__podium_brain_get`, OpenCode `podium_brain_get`.

/** Whether a tool call is one of `podium_brain_*`, under any host's prefix (`mcp__podium-reporter__`, or none). Their inputs and results stay out of the activity feed, the failure record, stored activity and recordings. */
export function isBrainTool(tool: unknown): boolean {
  return typeof tool === 'string' && /(?:^|[^a-z0-9])podium_brain_[a-z_]+$/.test(tool);
}

/** The tool a harness gives a model to run code that calls other tools (OpenCode's `execute`: `return await tools.podium_brain_search({ ... })`). Claude Code has no such tool. */
const CODE_RUN_TOOLS = new Set(['execute']);

/** Whether a text, a code-run tool's input, names a `podium_brain_*` tool anywhere (case-sensitive). */
export function mentionsBrainTool(text: unknown): boolean {
  return typeof text === 'string' && text.includes('podium_brain_');
}

/** Whether a call is the brain's: a `podium_brain_*` tool itself, or a code-run tool whose input text names one. Such a call and its result are left out everywhere a call is kept. */
export function isBrainCall(tool: unknown, inputText: unknown): boolean {
  return isBrainTool(tool) || (typeof tool === 'string' && CODE_RUN_TOOLS.has(tool) && mentionsBrainTool(inputText));
}

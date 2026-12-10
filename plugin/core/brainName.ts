// Which tool calls are the brain's (#1401, SPEC 13.7). One test, in a file of its own so the feed, the failure record and the recording can ask it
// without reading the tools themselves. Claude Code names an MCP tool `mcp__podium-reporter__podium_brain_get`, OpenCode `podium_brain_get`.

/** Whether a tool call is one of `podium_brain_*`, under any host's prefix (`mcp__podium-reporter__`, or none). Their inputs and results stay out of the activity feed, the failure record, stored activity and recordings. */
export function isBrainTool(tool: unknown): boolean {
  return typeof tool === 'string' && /(?:^|[^a-z0-9])podium_brain_[a-z_]+$/.test(tool);
}

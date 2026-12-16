export type Route = "history" | "admin" | "board" | "my-reporters" | "my-memories" | "my-usage" | "traffic" | "chat" | "fleet";

/**
 * `#/history` is the history view, `#/board` the kanban board, `#/me/reporters` My reporters, `#/me/memories` My memories (#1402, its own views are `#/me/memories/...`), `#/me/usage` My usage (#726), `#/chat` Chat (#1034, `#/chat?with=<id>` opens the chat with that session, #1067), `#/traffic` the
 * retired Traffic (which the page redirects to Chat) and `#/admin` the Admin section; every other hash (including the retired `#/usage`) is the fleet console.
 */
export function routeFor(hash: string): Route {
  if (hash === "#/admin" || hash.startsWith("#/admin/")) return "admin";
  if (hash === "#/board" || hash.startsWith("#/board?")) return "board";
  if (hash === "#/me/reporters") return "my-reporters";
  if (hash === "#/me/memories" || hash.startsWith("#/me/memories/")) return "my-memories";
  if (hash === "#/me/usage") return "my-usage";
  if (hash === "#/traffic") return "traffic";
  if (hash === "#/chat" || hash.startsWith("#/chat?")) return "chat";
  return hash === "#/history" || hash.startsWith("#/history?") ? "history" : "fleet";
}

/** The session whose chat `#/chat?with=<id>` opens (#1067), or null: the orchestrator page's "Chat with Agent" button builds that address. */
export function chatWith(hash: string): string | null {
  if (routeFor(hash) !== "chat") return null;
  const q = hash.indexOf("?");
  return q < 0 ? null : new URLSearchParams(hash.slice(q + 1)).get("with") || null;
}

/** The address of the chat with one session (#1067). */
export function chatHash(id: string): string {
  return `#/chat?${new URLSearchParams({ with: id }).toString()}`;
}

/**
 * The conversation `#/chat?thread=<thread>&at=<ms>&name=<place>` opens (#1515), as the address's query, or null when it names none: a memory's "Open the message" builds it. A string, so the memoized
 * Chat page is handed the same value until the address changes; `chatThreadOf` reads it.
 */
export function chatThreadIn(hash: string): string | null {
  if (routeFor(hash) !== "chat") return null;
  const q = hash.indexOf("?");
  return q < 0 || !new URLSearchParams(hash.slice(q + 1)).get("thread") ? null : hash.slice(q + 1);
}

/** The thread, time and place name of `chatThreadIn`'s query; Chat opens the conversation at its newest messages, as a search result does. */
export function chatThreadOf(query: string | null | undefined): { thread: string; at: number; name: string } | null {
  if (!query) return null;
  const p = new URLSearchParams(query);
  const thread = p.get("thread");
  const at = Number(p.get("at"));
  return thread ? { thread, at: Number.isFinite(at) ? at : 0, name: p.get("name") || "the conversation" } : null;
}

/** The address of a conversation in Chat, with the time of the message to scroll up to and the place's name for the words (#1515). Ids, a time and a name, never any text. */
export function chatThreadHash(thread: string, at: number, name: string): string {
  return `#/chat?${new URLSearchParams({ thread, at: String(at), name }).toString()}`;
}

/** The orchestrator open on the fleet console, which the address keeps as `#/?open=<id>` the way History does. */
export function openIn(hash: string): string | null {
  if (routeFor(hash) !== "fleet") return null;
  const q = hash.indexOf("?");
  return q < 0 ? null : new URLSearchParams(hash.slice(q + 1)).get("open") || null;
}

/** The session whose recording is open as a replay (`#/?open=<id>&replay`, #353), or null: built on the open orchestrator's address. */
export function replayIn(hash: string): string | null {
  const id = openIn(hash);
  if (id === null) return null;
  return new URLSearchParams(hash.slice(hash.indexOf("?") + 1)).has("replay") ? id : null;
}

/** The address of a session's replay. It survives a reload, and a viewer who may not open it sees the refusal at the same address. */
export function replayHash(id: string): string {
  return `#/?${new URLSearchParams({ open: id }).toString()}&replay`;
}

/** The fleet console's address with an orchestrator open, or the wall's when none is. */
export function fleetHash(open: string | null): string {
  return open ? `#/?${new URLSearchParams({ open }).toString()}` : "#/";
}

/** Where a retired address goes: Traffic (#417) was replaced by Chat (#1034), so `#/traffic` opens `#/chat`. Null for every other address. */
export function redirectFor(hash: string): string | null {
  return hash === "#/traffic" ? "#/chat" : null;
}

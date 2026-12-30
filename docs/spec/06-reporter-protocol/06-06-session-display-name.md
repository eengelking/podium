---
title: "6.6 Session display name"
description: "How a session's display name is chosen, in priority order."
group: "Reference"
section: "6.6"
order: 6
---

# 6.6 Session display name

The first of these that applies, in priority order:

1. A name set with `/podium name <text>` (kept in `$.store` by session id).
2. The name Claude Code gives the session, such as one set with `/rename` (#322). This is the `session_title`
   that the `classic.SessionStart` and `classic.UserPromptSubmit` hooks carry, trimmed and clipped to 80
   characters, kept per session id and dropped when the id changes. A hook without a title leaves the last one
   in place.
3. The name Claude Code lists for the session (#595), such as the title the Claude desktop app shows, read from the
   `name` of the entry in `claude agents --json` whose `sessionId` is the session's id, trimmed and clipped to 80
   characters. It is read on the first git poll and about every 30 seconds after. It names the session while no hook has
   carried a `session_title` for that id, so a Team or Enterprise login (which has Claude Code's guard skip the
   `classic.*` hooks) still gets a name. No hook fires for a rename, so a name that changes in this list replaces the
   title a hook carried, and a rename shows within about 30 seconds with no prompt (#1503). A later hook's title
   replaces it in turn. A missing `claude`, a failed command or a session the list does not hold changes nothing.
4. The `sessionName` option.
5. For a worktree, the last segment of the branch (`refactor/invoice-v2` gives `invoice-v2`) or of the
   worktree directory.
6. The repository directory's name.
7. `session-<first 6 of id>`.

**OpenCode.** The OpenCode reporter names a session from the first of these that applies, clipped to 80 characters: a name set with `/podium name`, the title OpenCode gives the session, the `sessionName` option, then the session id. The slug OpenCode generates for a new session (such as `clever-falcon`) is not a title and is never shown as a name, so a session OpenCode has not titled yet takes the option or the id (#1503). It does not use a worktree branch, the repository directory or the `session-<6>` form. OpenCode sends no title event when a session is resumed (`opencode -s <id>`), so the reporter keeps the title it was given in OpenCode's plugin storage and reports it again after a resume; a title OpenCode sends since wins over the kept one. The id is an identifier, not free text: it is cut to 80 characters and never redacted, so it cannot read `[redacted]` (#1352).

A `/clear` starts a new session under a new id, and none of the names above that are kept per id carries over to it: a name given with `/podium name` is lost (#1014). Claude Code may keep its own name across a `/clear` (2.1.358 keeps one set with `/rename`), and the new session then shows it by items 2 and 3.

<!-- nav:start -->
---

Previous: [6.5 Models, windows, prices](06-05-models-windows-prices.md) · Up: [6. The reporter protocol](README.md) · Next: [6.7 Reporting cadence](06-07-reporting-cadence.md)
<!-- nav:end -->

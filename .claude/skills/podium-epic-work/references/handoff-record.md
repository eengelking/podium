# The hand-off record

What an agent writes into its own issue after its PR merges, as a `## Hand-off` section at the end of the issue's body (a body, not
a comment, because a comment is missed). The epic's row for the issue stays one short sentence on one line, and holds none of
this. The reader is the next agent, who has none of your context and will build on this issue without opening your PR. Write what
they would otherwise have to dig out of the diff, and keep it to the section: the PR holds the rest.

## Fields

Use the ones that apply, in this order. Leave out a field that has nothing to say, rather than writing "none".

1. **`(done, PR #M)`** first, so the section reads as finished at a glance (the epic's row ends with the same words).
2. **Built:** what now exists, named as things a reader can grep for: the tables and steps, the routes, the files and
   components, the tools. Not a list of commits.
3. **Schema steps:** the migration number per adapter, because the next `db` issue needs the highest ones (`SQLite 87,
   PostgreSQL 62, MariaDB 62`). If no schema changed, say so, because the reader may assume it did.
4. **Left out:** what the issue named and you did not build, each with where it went (`#1586`, or "no issue yet"). This is the
   field that stops work being dropped. An item with no issue is told to the maintainer, not buried. A part of an accepted mockup names the maintainer's yes (`PROJECT.md`, "UI Standards").
5. **Differs from the spec or the issue:** where the code and a spec page, the issue or a mockup disagree, and which one you
   followed. Never resolve it on your own (`CLAUDE.md`, Do Not): flag it and ask the maintainer before you build, then record here which they chose.
6. **Now free or now blocked:** a slot released (`the db slot is free`), a file the next issue can now touch, a gate that has
   passed.
7. **A decision made on the way:** only one the maintainer made, with the date.

## Examples (from epic #1032, written before hand-offs moved out of the epic)

These were What cells; today the same text is a `## Hand-off` section, and the cell is one line, such as `Weight, votes and flags (schema) (done, PR #1560)`.

A hand-off that built a schema and left things out:

> `Weight, votes and flags (schema) (done, PR #1560). The notice to maintainers of a flag on a project memory is not built: it is
> part of #1404 (a comment there has the details). Nothing calls BrainWeights.opened() until podium_brain_get (#1398) does`

A hand-off with no schema change that says so, and names what it is not:

> `Derived references (done, PR #1594). The brain_version_refs table, its write and the reference search filter already existed,
> so no schema changed. It adds the extractor (server/src/storage/brainReferences.ts ...). Left out: a path in { } or _italics_,
> a reference right after a colon, IPv6 addresses`

A hand-off that records an exclusion as a result:

> `Sync with OpenCode's files (done as a recorded exclusion, PR #1641, decided 2026-12-15). OpenCode 2.2.5 has no built-in memory
> files, so there is nothing to sync ... a later OpenCode version with memory files would reopen it under a new issue. No schema
> change`

## Keep it true

- Facts only, as of the merge. Do not write "will" for something another issue owns; name the issue.
- If your hand-off grows past a short list, keep the essentials in the section and link the PR for the rest.
- Fix the rows downstream if your merge made their text wrong, and keep each one a single line. A stale "waits for the db slot" costs the next agent a stop.

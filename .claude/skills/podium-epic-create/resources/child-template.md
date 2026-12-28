<!-- A child issue of an epic. It is /eengelking:github-issue-filing's template plus the lines an orchestrator reads. Replace every <...>. -->
# <Title: what it delivers, with the epic's prefix if it has one, for example "Brain: ...">

**Type:** <bug | enhancement | documentation | tooling | other>
**Reference:** <spec pages, DECISIONS entries, the accepted mockup file>
**Part of:** #<epic>

**Depends on:** <#a (what it needs from it), #b> <or: none>

## Context

<Where this came from and why it is a separate issue. Name what the issues it depends on have already built, so a reader does not
redo it, and what this issue deliberately leaves to a later one.>

## Decided <YYYY-MM-DD> (maintainer)

<Decisions already made that bind this issue. Delete this section if there are none. An open point is not written here: it goes
under "Decide before code" below.>

## Decide before code

<Questions the maintainer must answer before an agent starts. An orchestrator stops on this section and reports. Delete it if
there are none.>

## Requirements

-

## Files and shared resources

- **Likely touches (a guess):** <paths or areas, for example `server/src/storage/`, `plugin/core/`, `frontend/src/fleet/X.tsx`>
- **Schema:** <none | every adapter, `contract.ts`: takes the `db` slot (label `db`)>
- **Harness contract:** <not touched | touched: runs `podium-live-test` for each affected harness>
- **UI:** <none | needs the accepted mockup `mockup/<file>`>

## Definition of Done

-
- The tests under Validation are added and pass.
- A `documentation-sync` pass has run against every commit in this issue's branch (stale, invalid, or missing doc coverage), see
  the `documentation-sync` skill.

## Out of Scope

-

## Validation

- <The exact commands. `npm run test:db` for a schema or storage change; the focused spec for UI; `npm run test:all` when `/podium-db-test-loop` step 3 applies.>

## Checklist

- [ ] <one box per Requirement and Definition of Done item>
- [ ] `documentation-sync` pass completed (Definition of Done)

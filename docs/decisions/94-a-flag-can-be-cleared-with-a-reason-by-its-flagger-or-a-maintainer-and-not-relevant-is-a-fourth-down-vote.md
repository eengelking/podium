---
title: "94. A flag can be cleared with a reason by its flagger or a maintainer, and \"Not relevant\" is a fourth down vote"
description: "A flagger or a maintainer clears a flag with a reason that is never kept; an unsafe vote and its flag go together; Not relevant is a fourth down vote."
group: "Project internals"
number: 94
date: "2026-12-18"
status: "accepted"
order: 94
---

# 94. A flag can be cleared with a reason by its flagger or a maintainer, and "Not relevant" is a fourth down vote

*Decided with the maintainer on 2026-12-18 on #1675, from the board of My memories (`mockup/podium-align-my-memories.html`). It amends [13.3](../spec/13-the-brain/13-03-who-can-read-and-write.md) and [13.4](../spec/13-the-brain/13-04-search-and-weight.md).*

*Amended by [95](95-the-reason-a-flag-was-cleared-with-is-kept-in-the-memory-log-and-shown-in-my-log-and-a-memorys-log.md) (#1680): the reason is kept in the memory log. The text below records what was true when this was decided.*

## Context

Spec 13.3 let only a maintainer clear a flag, and all of a memory's flags at once. A person who flagged a memory by mistake could not take it back, and withdrawing an unsafe vote left the flag it had made, so a memory stayed "1 Flagged" after its only flagger had changed their mind. The board also draws a fourth reason in Vote down, "Not relevant: fine, but not useful here, and it counts for less", which the spec did not have.

## Decision

1. **The flagger clears their own flag, with a reason.** "Clear my flag" removes only that person's flag. The memory is active again when no one else flags it, and a project memory that the flags had hidden is read again once fewer people flag it than the limit.
2. **A maintainer clears every flag, with a reason.** The owner of a personal memory (Global included) is its maintainer, so the owner clears too; on a project memory a maintainer clears (an Admin who is a member acts as one). The reason is 10 to 500 characters. It is read by the person doing the clearing only: it is never stored, never in the memory log, a notice or a log line (13.3 keeps the rule that no reason of a flag is logged).
3. **The clearing is in the memory's log** as its own act, `unflag`, with who, when and which memory, and the maintainers are told as they are told of a flag (a notice with no word of why). The weight a flag took is given back: an unsafe vote is its person's flag and its vote at once, so clearing the flag takes the vote back (taking back only what is left of it, as any withdrawal does), and a maintainer's clearing of every flag does the same for each flagger's unsafe vote. A flag a person made with words of their own is not an unsafe vote's and has no weight to give back.
4. **An unsafe vote and the flag it made are one act.** Withdrawing the vote, or changing it to another reason, withdraws that flag. A flag the person made separately, with words of their own, stays.
5. **"Not relevant" is a fourth down-vote reason.** It counts as the Admin's "not relevant" amount (default -1, the setting that already exists), which is less than Wrong, Outdated and Unsafe (-4). It does not flag. It is the console's vote only: an agent's "not relevant" stays what it was, a count of a use that found the memory not relevant.
6. **A memory's page counts the votes that stand,** not the events: a vote that was changed counts once and a withdrawn one not at all.

## Why

Both rulings came from the maintainer. A flag is a person's act, so the person can take it back, and a flag that has no one behind it should not keep a memory hidden. A reason asks for a moment of thought before something that other people were told about is undone; keeping no copy of it follows 13.3's rule that a flag's words are never in a log. Giving the weight back keeps a memory from carrying a penalty for a vote nobody holds any more. "Not relevant" reuses the Admin's existing amount, so no setting, table or column is added.

## Alternatives

- Store the clearing reason with the log line. Rejected: 13.3 and 13.13 say a flag's words are in no log, and the log holds who, when and which, never text.
- Let only a maintainer clear. Rejected by the maintainer.
- A new Admin setting for the amount of a "not relevant" vote. Rejected: the existing "not relevant" amount already says how much it counts for.
- Leave the flag when an unsafe vote is withdrawn. Rejected: it left a flag with no one behind it, found by the audit of #1675.

## Cost

A maintainer cannot read afterwards why a flag was cleared, because the reason is not kept. The flag a person makes after the unsafe vote has the same standing as before: it counts once for the person. No schema changes in any adapter: the flag and vote rows are as they were, and `reason` is already free text.

<!-- nav:start -->
---

Previous: [93. The whole e2e suite runs on SQLite for each PR and on every database in the nightly and on a PR into main](93-the-whole-e2e-suite-runs-on-sqlite-for-each-pr-and-on-every-database-in-the-nightly-and-for-a-pr-into-main.md) · Up: [Decisions](README.md) · Next: [95. The reason a flag was cleared with is kept in the memory log and shown in My log and a memory's Log](95-the-reason-a-flag-was-cleared-with-is-kept-in-the-memory-log-and-shown-in-my-log-and-a-memorys-log.md)
<!-- nav:end -->

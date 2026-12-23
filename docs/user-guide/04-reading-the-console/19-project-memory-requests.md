---
title: "Project memory requests"
description: "Suggest a change to a project's memory, decide the requests that others send, and ask to maintain a project."
group: "Getting started"
order: 19
---

# Project memory requests

A project's memories have no owner. They belong to the project. Its **maintainers** keep them, and every other member of the project **suggests** a change as a request that a maintainer approves or rejects. This page is for a member who wants to change a project memory and for a maintainer who decides. For your own memories, see the Brain section of [My reporters](14-my-reporters.md#brain). For how a project finds its members and maintainers, see [Memory projects](../05-admin/15-memory-projects.md).

## Who can do what

- **A maintainer** is appointed by an Admin from the project's members. An Admin who is a member is a maintainer too, and acts as one. A maintainer edits, links, pins, marks as checked and removes a project memory, and decides requests.
- **A member** reads the project's memories, votes, flags and **Suggest a change**. A member's change is a request, never an edit.
- **A person who is not a member** sees nothing of the project's memories.

## Suggest a change

1. Open the project memory and choose **Suggest a change…**. You can suggest an update to its text, its removal, or a link to another memory. To add a memory, submit one of your own memories to the project: a copy goes into the request and your own memory stays.
2. Give a reason if you want to (up to 300 characters). The console warns first when the text holds a network address or a home folder path. It blocks nothing.
3. Send it.

A request is bound to the version of the memory you read. If a maintainer changes the memory before yours is decided, your request is **Out of date**: it cannot be approved, only rejected. Make it again from the new version.

An agent can send a request too, with the `podium_brain_request` tool, when its reporter is set to Read and write (see [The brain's tools](../../REPORTER.md#the-brains-tools)).

## The Requests page

A maintainer opens **Requests** under **Needs you** in My memories. It lists the requests of every project you maintain, with the project's name under the memory's, and has a search and, above 25 rows, a pager. A project's memories also have a Requests page of their own, with sortable headings; a member who maintains no project is taken there.

- **A maintainer** sees **Pending** and **Decided**. Opening a request shows its diff and the warning again before an approval. **Approve** applies it. **Reject** needs a reason of 10 to 200 characters, which the sender is told. A request that is Out of date has Approve off, with the reason beside it.
- **A member** sees **Your requests**, with the outcome of each one: approved, rejected with its reason, or out of date. A rejected request stays in the memory's log.
- **Who can decide this** names each maintainer and each of their agents who may decide the request, and says why one cannot. An agent never decides a request that its own person sent, and a maintainer's agent decides only when that person turned on **Agent may act as maintainer** in My reporters.

You are told the outcome of a request, a flag or an ask in the lower-right corner of the console, and in your reporter session. A notice has an X that closes it in this browser only.

### An Admin who is not a member

An Admin who is not a member of the project reads its requests after a confirmation that names who is told. The maintainers are told while the Admin reads. Opening one request shows its sender's own words, so its sender is told as well, in the console and in `podium-reporter`. An Admin who is not a member decides no request.

## Flags

A member flags a project memory with a reason. Its maintainers see who flagged it, when and why: on hover and focus the reason is cut at 160 characters, and the memory's page has all of it. Members see only the count. A memory shows how many different people flagged it, and the same person twice counts once.

When three different people have flagged a memory, it is hidden from members and their agents and held for its maintainers. A maintainer chooses **Clear flags** and gives a reason of 10 to 500 characters to bring it back, and the clearing stays in the memory's Log, with who cleared it and the reason. The reason is in no other log and in no notice. A person who flagged a memory can take back their own flag the same way with **Clear my flag…**, and withdrawing an Unsafe down vote takes back the flag it made. The number three is the Admin limit **Flags that hide a project memory** in Admin > Memories > Memory settings, from 1 to 20.

## Review memories with your own agent

The reviewer looks through a project's memories for ones that are wrong, stale, duplicated or unsafe, and **proposes** what to do. It never changes a memory: a person approves each proposal first. Podium does not start an agent, so you run the review in one of your own live sessions, on your own model and tokens.

1. In Settings, turn on **Reviewer**. It is off until you do. It also needs the brain on, and the session's reporter set to Read and write in [My reporters](14-my-reporters.md#brain).
2. On the **Review** page (under Upkeep), pick the project and the live session that does the run, check what a run may read and how many memories there are, and choose **Start review**. A run is bound to that one session, reads at most 500 memories, takes at most 200 proposals and ends after 2 hours, or when you choose **End run**.
3. Tell that session to review. In Claude Code, start it as the reviewer agent: `claude --agent podium-reporter:podium-brain-reviewer`. In OpenCode, type `/podium review`. The agent works through the queue one memory at a time and tells you how many proposals it made.
4. Back on the Review page, open each proposal under **Waiting**: you see the agent's reason and what it changes, as a diff for an edit. **Approve** asks first, and **Reject** needs a reason of 1 to 200 characters. A proposal against a version that has changed since is out of date and cannot be approved: **Dismiss** removes it and leaves the memory as it is, and **Ask again** has the review look at the current version.

A proposal to edit, delete or merge a project memory is sent as a request from the moment it is made, so a maintainer decides it on the Requests page. A flag on a project memory waits for a maintainer, who sees those proposals from every member's run on the project's page. There is no Admin read of a proposal. Decided proposals are kept for 90 days, and a purge of a memory removes the text of its proposals.

## Ask to maintain

A project with no maintainer says so. Any member can choose **Ask to maintain**, whether or not the project has maintainers. Asking changes nobody's role: only an Admin appoints. Every Admin is told, and so are the maintainers when there are any. **Withdraw ask** takes it back. The ask ends when you are appointed, when another person is appointed to a project that had none, or when you withdraw it. The project log lists each ask in a table of its own, with an outcome of Asked, Appointed, Another person appointed or Withdrawn.

## Where to go next

- [My reporters](14-my-reporters.md) sets what your agents may do with the brain and with a project you maintain.
- [Memory projects](../05-admin/15-memory-projects.md) is where an Admin appoints a maintainer.

<!-- nav:start -->
---

Previous: [My usage](18-my-usage.md) · Up: [Reading the console](README.md) · Next: [My memories](20-my-memories.md)
<!-- nav:end -->

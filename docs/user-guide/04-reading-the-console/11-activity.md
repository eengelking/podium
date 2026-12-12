---
title: "Activity"
description: "Read the Activity panel, which lists what just happened, and jump to the session it is about."
group: "Getting started"
order: 11
---

# Activity

The right panel lists what just happened, newest first, 12 at a time. Click a row to jump to the session and agent it is
about. Rows for sessions that have ended are greyed out.

| Row | When |
|---|---|
| Yellow, "Waiting for your approval." or "Waiting for your input." | A session is waiting on you (a permission prompt or a question). A chip under it names the tool, such as `Bash` or `AskUserQuestion`. Once the session moves on, the row turns plain and reads "Waited for your approval." |
| Blue, for example "Waiting for 1 background shell to finish." | A session is idle on background work. A chip names the kind of work (`shell`, `agent`, `wake-up`) |
| Red, with the failure's class | A failure. Click it to show the root cause |
| A blowout row | A context window overflowed. Click it to show the context history |
| Plain sentence, such as "Session ended (cleared)." | A turn that ended after a failing call, a session ending or starting, or an agent seen only by settings hooks |

## The Memory tab

With the brain on, the expanded Activity window of a session you own has a **Memory** tab beside Output and Background. It lists the memory searches the session made for you, newest first under the day, 25, 50 or 100 to a page: what was searched, when, and which memories came back (each is a link to it in My memories; a memory you can no longer read is only counted). It updates on the window's refresh interval, with no need to reload.

Only you can read it. Another person, and an Admin too, is told that only you can, and nothing of it is sent to their browser. Searches are kept for 30 days and then removed, and they are removed with you if you are deleted. No server log holds what was searched.

<!-- nav:start -->
---

Previous: [One session](10-one-session.md) · Up: [Reading the console](README.md) · Next: [Answering a session from Podium](12-answering-a-session-from-podium.md)
<!-- nav:end -->
